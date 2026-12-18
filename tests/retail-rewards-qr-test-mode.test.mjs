import test from "node:test";
import assert from "node:assert/strict";
import { readCheckoutPolicy } from "../lib/retail-rewards/checkout-contracts.mjs";
import { createCheckoutHttp } from "../lib/retail-rewards/checkout-http.mjs";
import { safeCheckoutResult } from "../lib/retail-rewards/checkout-dtos.mjs";
import { readReversalPolicy } from "../lib/retail-rewards/reversal-contracts.mjs";
import { checkTestQr } from "../lib/retail-rewards/qr-test-ui.mjs";
import { checkoutQrPayload } from "../lib/retail-rewards/checkout-qr.mjs";
import { fixture, NOW, CODE } from "./fixtures/rewards-checkout.mjs";
import { pilotPreviewEnvironment, pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";

const flag = "RUVANAS_RETAIL_REWARDS_QR_TEST_ONLY_ENABLED";
const locationId = "shop-one";
const scan = token => ({ locationId, token });
function setup(t) {
  const f = fixture();
  t.mock.method(Date, "now", () => +f.now);
  Object.assign(f.env, pilotPreviewEnvironment(), { [flag]: "true", RUVANAS_RETAIL_REWARDS_REVERSALS_ENABLED: "true" });
  f.context.membership.role = f.context.memberships[0].role = "VIEWER";
  const origin = f.env.RUVANAS_PUBLIC_URL;
  const calls = [];
  const handlers = createCheckoutHttp({
    env: f.env,
    rateLimit: async () => { calls.push("limit"); return { allowed: true }; },
    authorizeShopper: async () => ({ ok: true, shopperId: "shopper-one" }),
    authorizeStaff: async () => { calls.push("staff"); return { ok: true, organisationId: "org-one", userId: "user-one" }; },
    loadService: async () => { calls.push("load"); return f.service; }
  });
  const post = (data, headers = {}) => new Request(origin + "/test", { method: "POST", headers: {
    origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(data) });
  const transport = async (path, options) => {
    assert.equal(path, "/api/retail-rewards/checkout/validate");
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers["X-Ruvanas-QR-Test"], "1");
    return handlers.validate(post(JSON.parse(options.body), options.headers));
  };
  const issue = async () => {
    const response = await handlers.credential(post({}), "claim-one");
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.qrTestOnly, true);
    return data.token;
  };
  return { f, handlers, calls, post, transport, issue,
    check: (previous, input) => checkTestQr({ previous, input, locationId, transport }) };
}

test("test mode requires an active single-organisation private pilot and every parent gate", t => {
  const { f } = setup(t);
  const policy = env => readCheckoutPolicy({ ...f.env, ...env });
  assert.equal(policy().qrTestOnly, true);
  assert.equal(readReversalPolicy(f.env).enabled, false);
  for (const [k,v] of [[flag, ""], [flag, "TRUE"], [flag, true], [flag, "1"],
    ["RUVANAS_RETAIL_REWARDS_ENABLED", "false"], ["RUVANAS_RETAIL_REWARDS_CHECKOUT_ENABLED", "false"],
    ["RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED", "false"], ["RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED", "true"],
    ["RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS", '["org-one","org-two"]'],
    ["RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED", "false"], ["RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED", "false"],
    ["RUVANAS_PRIVATE_PREVIEW_ENABLED", "0"], ["RUVANAS_RETAIL_REWARDS_PILOT_EXPIRES_AT", undefined]]) {
    assert.equal(policy({ [k]: v }).enabled, false, k);
  }
  assert.equal(policy(pilotWindowFixture(+NOW, 7_200_001)).enabled, false);
  for (const v of ["false", undefined]) {
    const normal = policy({ [flag]: v }); assert.ok(normal.enabled && !normal.qrTestOnly);
  }
  f.now = new Date(+NOW + 7_200_000);
  assert.equal(policy().enabled, false);
});

test("even a stale checkout, malformed body or high amount cannot use the redemption endpoint", async t => {
  const { f, handlers, calls, post } = setup(t);
  for (const body of [f.input, {}, { ...f.input, eligibleSpendMinor: 100000 }, { ...f.input, qrTestOnly: false }]) {
    const response = await handlers.redeem(post(body));
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "FEATURE_DISABLED");
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal((await f.service.redeem(body)).code, "FEATURE_DISABLED");
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(f.calls, []);
  assert.equal((await handlers.validate(post({ ...scan(CODE), qrTestOnly: false }))).status, 400);
  assert.equal(f.data.receipts.length, 0);
});

test("guided check uses real validation through HTTP, proves same-claim replacement and leaves the voucher intact", async t => {
  const { f, handlers, issue, check } = setup(t);
  const current = async () => (await handlers.wallet(new Request(f.env.RUVANAS_PUBLIC_URL))).json();
  const wallet = await current();
  assert.ok(wallet.ok && wallet.qrTestOnly);
  const shops = await (await handlers.staffLocations(new Request(f.env.RUVANAS_PUBLIC_URL))).json();
  assert.deepEqual(shops.locations.map(s => s.id), [locationId]);
  assert.equal(shops.qrTestOnly, true);
  const one = await issue(), first = await check(null, checkoutQrPayload(one));
  assert.equal(first.step, "replace");
  await assert.rejects(check(first), { code: "STILL_VALID" });
  f.now = new Date(+NOW + 1500);
  const two = await issue();
  assert.ok(one !== two);
  const old = await check(first);
  assert.equal(old.step, "replacement");
  await assert.rejects(check(old, one), { code: "SAME_QR" });
  const final = await check(old, checkoutQrPayload(two));
  assert.deepEqual(final, { step: "passed" });
  assert.equal(f.data.receipts.length, 0);
  const after = await current();
  assert.equal(after.claims[0].receipt, null);
  assert.equal(after.claims[0].usage.remaining, wallet.claims[0].usage.remaining);
  assert.equal(f.data.tokens.length, 1);
});

test("only the correct location and signed-in cashier session can pair the exact original claim", async t => {
  const { f, issue, check } = setup(t);
  const a = await issue(), first = await check(null, a);
  const review = await f.service.validate(scan(a));
  assert.equal(safeCheckoutResult("validate", review), null);
  assert.ok(safeCheckoutResult("validate", review, true));
  assert.ok(!JSON.stringify(review).includes(a));
  assert.equal((await f.service.validate({ token: a, locationId: "shop-two" })).ok, false);
  const b = await issue(), old = await check(first);
  f.context.session.id = "different-cashier-session";
  await assert.rejects(check(old, b), { code: "WRONG_VOUCHER" });
  f.context.session.id = "staff-session";
  f.data.claims.push({ ...f.data.claims[0], id: "another-claim" });
  const c = await f.service.credential("another-claim");
  assert.ok(c.ok);
  await assert.rejects(check(old, c.token), { code: "WRONG_VOUCHER" });
  f.data.staff[0].revokedAt = NOW;
  await assert.rejects(check(old, b));
  assert.equal(f.data.receipts.length, 0);
});

test("expiry, auth failure, service failure and arbitrary 404 pages are never credited as replacement", async t => {
  const { f, check, issue } = setup(t);
  const first = await check(null, await issue());
  for (const [status, code] of [[404,"LOCATION_UNAVAILABLE"], [409,"CLAIM_EXPIRED"], [403,"FORBIDDEN"],
    [503,"CLAIM_UNAVAILABLE"], [429,"RATE_LIMITED"], [401,"UNAUTHENTICATED"], [404,undefined]]) {
    const transport = async () => Response.json({ ok: false, code }, { status });
    await assert.rejects(checkTestQr({ transport, locationId, previous: first }));
  }
  await assert.rejects(checkTestQr({ transport: async () => { throw new Error("offline"); }, locationId, previous: first }));
  f.now = new Date(+NOW + 150_000);
  const two = await issue(), old = await check(first);
  f.now = new Date(+NOW + 300_000);
  await assert.rejects(check(old, two), { code: "CLAIM_EXPIRED" });
  assert.equal(f.data.receipts.length, 0);
});

test("temporary eligibility loss does not count as a replaced QR even when the response is a 404", async t => {
  const { f, issue, check } = setup(t);
  const one = await issue(), first = await check(null, one);
  f.data.shoppers[0].status = "DISABLED";
  await assert.rejects(check(first), { code: "CLAIM_UNAVAILABLE", status: 404 });
  f.data.shoppers[0].status = "ACTIVE";
  await assert.rejects(check(first), { code: "STILL_VALID" });
  const fresh = await issue();
  assert.equal((await check(await check(first), fresh)).step, "passed");
  assert.equal(f.data.receipts.length, 0);
});

test("rotation during the final eligibility read cannot validate the original QR", async t => {
  const { f, issue, check } = setup(t);
  const one = await issue(), first = await check(null, one);
  const read = f.db.rewardOffer.findFirst.bind(f.db.rewardOffer);
  let count = 0, replacement;
  f.db.rewardOffer.findFirst = async query => {
    const result = await read(query);
    if (++count === 2) replacement = await issue();
    return result;
  };
  await assert.rejects(check(first), { code: "CLAIM_UNAVAILABLE" });
  assert.ok(replacement);
  assert.equal((await check(await check(first), replacement)).step, "passed");
  assert.equal(f.data.receipts.length, 0);
});

test("only an explicit test miss on the same scan and session can advance, and later rotations require a restart", async t => {
  const { f, check, issue } = setup(t);
  const one = await issue(), first = await check(null, one);
  f.now = new Date(+NOW + 1000);
  await issue();
  for (const body of [
    { ok: false, code: "CLAIM_UNAVAILABLE" },
    { ok: false, code: "CLAIM_UNAVAILABLE", qrTestOnly: true },
    { ok: false, code: "CLAIM_UNAVAILABLE", qrTestOnly: true, qrTest: { scanId: "0".repeat(64), missingAt: f.now.toISOString() } }
  ]) {
    await assert.rejects(checkTestQr({ previous: first, locationId, transport: async () => Response.json(body, { status: 404 }) }));
  }
  f.context.session.id = "another-session";
  await assert.rejects(check(first), { code: "CLAIM_UNAVAILABLE" });
  f.context.session.id = "staff-session";
  const rejected = await check(first);
  f.now = new Date(+NOW + 2000);
  const third = await issue();
  await assert.rejects(check(rejected, third), { code: "OUT_OF_SEQUENCE" });
  assert.equal(f.data.receipts.length, 0);
});

test("a stale test tab cannot issue, rotate or redeem after normal checkout returns", async t => {
  const { f, handlers, post, calls } = setup(t);
  f.env[flag] = "false";
  const stale = () => post({}, { "X-Ruvanas-QR-Test": "1" });
  for (const operation of ["claim", "credential", "validate", "redeem"]) {
    assert.equal((await handlers[operation](stale(), "claim-one")).status, 403);
  }
  assert.equal(calls.length, 0);
  assert.equal(f.calls.length, 0);
  assert.ok((await f.service.validate(scan(CODE))).ok);
});

test("ordinary credentials and test credentials do not cross modes in either direction", async t => {
  const { f, issue } = setup(t);
  assert.equal((await f.service.validate(scan(CODE))).code, "CLAIM_UNAVAILABLE");
  const token = await issue();
  f.env[flag] = "false";
  assert.equal((await f.service.validate(scan(token))).code, "CLAIM_UNAVAILABLE");
  assert.equal((await f.service.redeem({ ...f.input, token })).code, "CLAIM_UNAVAILABLE");
  const live = await f.service.credential("claim-one");
  assert.ok(live.ok);
  assert.ok((await f.service.validate(scan(live.token))).ok);
  f.beforeTransaction = () => { f.env[flag] = "true"; };
  assert.equal((await f.service.redeem({ ...f.input, token: live.token })).code, "FEATURE_DISABLED");
  assert.equal(f.data.receipts.length, 0);
});

test("switching to validation only during a write rolls the entire transaction back", async t => {
  const { f } = setup(t);
  f.env[flag] = "false";
  f.afterWrite = key => { if (key === "receipts") f.env[flag] = "true"; };
  assert.equal((await f.service.redeem(f.input)).code, "FEATURE_DISABLED");
  assert.equal(f.data.receipts.length, 0);
});
