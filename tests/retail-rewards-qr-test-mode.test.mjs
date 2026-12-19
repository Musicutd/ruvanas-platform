import test from "node:test";
import assert from "node:assert/strict";
import { readCheckoutPolicy } from "../lib/retail-rewards/checkout-contracts.mjs";
import { createCheckoutHttp } from "../lib/retail-rewards/checkout-http.mjs";
import { safeCheckoutResult } from "../lib/retail-rewards/checkout-dtos.mjs";
import { checkoutRequest } from "../lib/retail-rewards/checkout-ui.mjs";
import { readReversalPolicy } from "../lib/retail-rewards/reversal-contracts.mjs";
import { checkTestQr } from "../lib/retail-rewards/qr-test-ui.mjs";
import { checkoutQrPayload } from "../lib/retail-rewards/checkout-qr.mjs";
import { fixture, NOW, CODE, ACCESS } from "./fixtures/rewards-checkout.mjs";
import { freeMerchantParticipation } from "./fixtures/rewards-free-merchant.mjs";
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
    assert.equal(options.headers["X-Ruvanas-QR-Test"], "2");
    return handlers.validate(post(JSON.parse(options.body), options.headers));
  };
  const credential = (body, id = "claim-one") => handlers.credential(post(body, { "X-Ruvanas-QR-Test": "2" }), id);
  const getQr = async (body = {}, id) => {
    const response = await credential(body, id);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const data = await response.json();
    assert.equal(data.qrTestOnly, true);
    assert.ok(/^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(data.qrVersion));
    assert.ok(data.qrVersion !== data.token);
    return data;
  };
  return { f, handlers, calls, post, transport, credential, getQr, issue: async () => (await getQr()).token,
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
  assert.equal((await handlers.validate(post({ ...scan(CODE), qrTestOnly: false }, { "X-Ruvanas-QR-Test": "2" }))).status, 400);
  assert.equal(f.data.receipts.length, 0);
});

test("private test blocks stale checkout and legacy three-step clients before lookup or mutation", async t => {
  const { f, handlers, calls, post } = setup(t);
  for (const headers of [{}, { "X-Ruvanas-QR-Test": "1" }, { "X-Ruvanas-QR-Test": "2, 1" }]) {
    for (const operation of ["claim", "credential", "validate"]) {
      const request = post(operation === "validate" ? scan(CODE) : {}, headers);
      const response = await handlers[operation](request, "claim-one");
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, "FEATURE_DISABLED");
    }
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(f.calls, []);
  assert.equal(f.data.receipts.length, 0);
});

for (const sameDeadline of [false, true]) test(`restarting the shopper cannot pass as a replacement with ${sameDeadline ? "the same" : "a later"} expiry`, async t => {
  const { f, getQr, check } = setup(t);
  if (sameDeadline) f.data.claims[0].expiresAt = new Date(+NOW + 240_000);
  const original = await getQr();
  const first = await check(null, original.token);
  f.now = new Date(+NOW + 11_000);
  const restarted = await getQr();
  assert.equal(original.tokenExpiresAt === restarted.tokenExpiresAt, sameDeadline);
  const missing = await check(first);
  await assert.rejects(check(missing, restarted.token), { code: "OUT_OF_SEQUENCE" });
  const unrelated = await getQr({ replaceVersion: restarted.qrVersion });
  await assert.rejects(check(missing, unrelated.token), { code: "OUT_OF_SEQUENCE" });
  assert.equal(f.data.receipts.length, 0);
});

test("guided check uses real validation through HTTP, proves same-claim replacement and leaves the voucher intact", async t => {
  const { f, handlers, getQr, check } = setup(t);
  const current = async () => (await handlers.wallet(new Request(f.env.RUVANAS_PUBLIC_URL))).json();
  const wallet = await current();
  assert.ok(wallet.ok && wallet.qrTestOnly);
  const shops = await (await handlers.staffLocations(new Request(f.env.RUVANAS_PUBLIC_URL))).json();
  assert.deepEqual(shops.locations.map(s => s.id), [locationId]);
  assert.equal(shops.qrTestOnly, true);
  const { token: one, qrVersion } = await getQr(), first = await check(null, checkoutQrPayload(one));
  assert.equal(first.step, "replace");
  await assert.rejects(check(first), { code: "STILL_VALID" });
  f.now = new Date(+NOW + 1500);
  const { token: two } = await getQr({ replaceVersion: qrVersion });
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

for (const lostReply of [false, true]) {
  test(`free shop recovers a replacement after ${lostReply ? "a lost reply following commit" : "an interrupted request before delivery"}`, async t => {
    const { f, handlers, post, getQr, check } = setup(t);
    f.data.participations = [freeMerchantParticipation(f.data.grants[0])];
    f.data.grants = [];
    f.context.membership.organisation.subscription = null;
    f.data.organisations[0].subscription = null;
    Object.assign(f.data.snapshots[0].terms, { percentBps: 100, usage: "SINGLE_USE", totalLimit: 1, perShopperLimit: 1, perShopperDailyLimit: 1 });
    const original = await getQr(), first = await check(null, checkoutQrPayload(original.token));
    const request = Object.freeze({ replaceVersion: original.qrVersion });
    const writes = () => f.calls.filter(([model, op]) => model === "tokens" && op === "write").length;
    f.now = new Date(+NOW + 20_000);
    let committed, attempts = 0;
    const send = async (path, options) => {
      assert.equal(path, "/api/rewards/claims/claim-one/credential");
      assert.equal(options.body, JSON.stringify(request));
      assert.equal(options.headers["X-Ruvanas-QR-Test"], "2");
      attempts++;
      if (attempts === 1 && !lostReply) throw new TypeError("Connection lost");
      const response = await handlers.credential(post(JSON.parse(options.body), options.headers), "claim-one");
      if (attempts === 1) {
        committed = await response.json();
        throw new TypeError("Connection lost");
      }
      return response;
    };
    const replace = () => checkoutRequest(send, "/api/rewards/claims/claim-one/credential",
      { method: "POST", body: request, qrTestOnly: true });
    await assert.rejects(replace(), /Connection lost/);
    assert.equal(writes(), lostReply ? 2 : 1);
    if (!lostReply) await assert.rejects(check(first), { code: "STILL_VALID" });
    f.now = new Date(+NOW + 40_000);
    const recovered = await replace();
    assert.ok(recovered.token !== original.token && recovered.qrVersion !== original.qrVersion);
    assert.equal(recovered.tokenExpiresAt, original.tokenExpiresAt);
    if (lostReply) assert.ok(committed.token === recovered.token && committed.qrVersion === recovered.qrVersion);
    assert.equal(+f.data.tokens[0].createdAt, +NOW + (lostReply ? 20_000 : 40_000));
    assert.equal(+f.data.tokens[0].expiresAt, Date.parse(original.tokenExpiresAt));
    f.now = new Date(+NOW + 50_000);
    const rejected = await check(first);
    assert.equal(rejected.step, "replacement");
    // A retry after the rejection must still return the replacement that
    // existed at that point, otherwise the final pairing must fail.
    f.now = new Date(+NOW + 60_000);
    const repeat = await replace();
    assert.ok(repeat.token === recovered.token && repeat.qrVersion === recovered.qrVersion);
    assert.equal(repeat.tokenExpiresAt, original.tokenExpiresAt);
    assert.deepEqual(await check(rejected, checkoutQrPayload(repeat.token)), { step: "passed" });
    assert.equal(writes(), 2);
    assert.equal(repeat.claim.usage.remaining, 1);
    assert.equal(repeat.claim.receipt, null);
    assert.equal(f.data.claims.length, 1);
    assert.equal(f.data.tokens.length, 1);
    assert.equal(f.data.receipts.length, 0);
  });
}

test("a mixed, stale or incomplete version cannot rotate a QR or recover it after a lost response", async t => {
  const { f, credential, getQr, check } = setup(t);
  const first = await getQr(), second = await getQr();
  const halves = [first, second].map(q => q.qrVersion.split("."));
  const mixed = [halves[0][0] + "." + halves[1][1], halves[1][0] + "." + halves[0][1]];
  const firstScan = await check(null, second.token);
  const reject = async () => {
    for (const replaceVersion of mixed) {
      const response = await credential({ replaceVersion });
      assert.equal(response.status, 409);
      assert.equal(Object.hasOwn(await response.json(), "token"), false);
    }
    for (const replaceVersion of halves.flat()) assert.equal((await credential({ replaceVersion })).status, 400);
  };
  await reject();
  await assert.rejects(check(firstScan), { code: "STILL_VALID" });
  const fresh = await getQr({ replaceVersion: second.qrVersion });
  await reject();
  const review = await f.service.validate(scan(fresh.token));
  assert.ok(review.review.qrTest.scanId === firstScan.nextScanId);
  const projection = JSON.stringify(review);
  for (const secret of [...halves.flat(), ...fresh.qrVersion.split("."), fresh.token, second.token]) {
    assert.ok(!projection.includes(secret));
  }
  assert.equal((await check(await check(firstScan), fresh.token)).step, "passed");
  assert.equal(f.data.receipts.length, 0);
});

test("a stale replacement retry cannot rotate or disclose a newer pair", async t => {
  const { f, credential, getQr, check } = setup(t);
  const original = await getQr(), stale = { replaceVersion: original.qrVersion };
  await getQr(stale);
  f.now = new Date(+NOW + 1000);
  const next = await getQr(), first = await check(null, next.token);
  const conflict = await credential(stale);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, "CONFLICT");
  await assert.rejects(check(first), { code: "STILL_VALID" });
  f.now = new Date(+NOW + 2000);
  const replacement = await getQr({ replaceVersion: next.qrVersion });
  assert.equal((await credential(stale)).status, 409);
  assert.deepEqual(await check(await check(first), replacement.token), { step: "passed" });
  assert.equal(f.data.receipts.length, 0);
});

test("only exact test replacement requests are accepted and ordinary checkout never returns a version", async t => {
  const { f, handlers, post, credential, getQr } = setup(t);
  const original = await getQr(), request = { replaceVersion: original.qrVersion };
  const before = f.calls.length;
  for (const body of [null, [], { version: original.qrVersion }, { ...request, token: original.token },
    ...[null, 1, {}, ["a".repeat(64)], "A".repeat(64), "a".repeat(63), "a".repeat(64), "a".repeat(65),
      original.qrVersion + ".", original.qrVersion.slice(1)].map(replaceVersion => ({ replaceVersion }))]) {
    assert.equal((await credential(body)).status, 400);
  }
  assert.equal((await handlers.credential(post(request), "claim-one")).status, 403);
  assert.equal((await handlers.credential(post(request, { "X-Ruvanas-QR-Test": "0" }), "claim-one")).status, 403);
  f.env[flag] = "false";
  assert.equal((await credential(request)).status, 403);
  assert.equal((await handlers.credential(post(request), "claim-one")).status, 400);
  assert.equal((await f.service.credential("claim-one", original.qrVersion)).code, "INVALID_REQUEST");
  assert.equal(f.calls.length, before);
  const normal = await (await handlers.credential(post({}), "claim-one")).json();
  assert.ok(normal.ok && !("qrVersion" in normal) && !("qrTestOnly" in normal));
  assert.equal(safeCheckoutResult("credential", normal, true), null);
  assert.equal(safeCheckoutResult("credential", { ...normal, qrVersion: original.qrVersion }), null);
  assert.equal(f.data.receipts.length, 0);
});

test("replacement and replay require the issuing shopper, session, claim and private rehearsal", async t => {
  const { f, credential, getQr } = setup(t);
  const original = await getQr(), request = { replaceVersion: original.qrVersion };
  f.data.claims.push({ ...f.data.claims[0], id: "another-claim" });
  await getQr({}, "another-claim");
  const denyOthers = async () => {
    f.afterAuth = () => ({ ...ACCESS, shopperId: "another-shopper" });
    assert.equal((await credential(request)).status, 404);
    f.afterAuth = () => ({ ...ACCESS, sessionId: "another-session" });
    assert.equal((await credential(request)).status, 409);
    f.afterAuth = null;
    assert.equal((await credential(request, "another-claim")).status, 409);
    Object.assign(f.env, pilotWindowFixture(+NOW - 1000));
    assert.equal((await credential(request)).status, 409);
    Object.assign(f.env, pilotWindowFixture(+NOW));
  };
  await denyOthers();
  const replacement = await getQr(request);
  await denyOthers();
  assert.ok((await getQr(request)).token === replacement.token);
  f.data.shoppers[0].status = "DISABLED";
  assert.equal((await credential(request)).status, 404);
  assert.equal(f.data.receipts.length, 0);
});

test("replacement and replay both stop at the original expiry", async t => {
  const { f, credential, getQr } = setup(t);
  const first = await getQr();
  f.now = new Date(Date.parse(first.tokenExpiresAt));
  assert.equal((await (await credential({ replaceVersion: first.qrVersion })).json()).code, "CLAIM_EXPIRED");
  const next = await getQr(), request = { replaceVersion: next.qrVersion };
  f.now = new Date(Date.parse(next.tokenExpiresAt) - 1000);
  assert.equal((await getQr(request)).tokenExpiresAt, next.tokenExpiresAt);
  f.now = new Date(Date.parse(next.tokenExpiresAt));
  assert.equal((await (await credential(request)).json()).code, "CLAIM_EXPIRED");
  assert.equal(f.data.receipts.length, 0);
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
  const { f, getQr, check } = setup(t);
  const one = await getQr(), first = await check(null, one.token);
  f.data.shoppers[0].status = "DISABLED";
  await assert.rejects(check(first), { code: "CLAIM_UNAVAILABLE", status: 404 });
  f.data.shoppers[0].status = "ACTIVE";
  await assert.rejects(check(first), { code: "STILL_VALID" });
  const fresh = await getQr({ replaceVersion: one.qrVersion });
  assert.equal((await check(await check(first), fresh.token)).step, "passed");
  assert.equal(f.data.receipts.length, 0);
});

test("rotation during the final eligibility read cannot validate the original QR", async t => {
  const { f, getQr, check } = setup(t);
  const one = await getQr(), first = await check(null, one.token);
  const read = f.db.rewardOffer.findFirst.bind(f.db.rewardOffer);
  let count = 0, replacement;
  f.db.rewardOffer.findFirst = async query => {
    const result = await read(query);
    if (++count === 2) replacement = await getQr({ replaceVersion: one.qrVersion });
    return result;
  };
  await assert.rejects(check(first), { code: "CLAIM_UNAVAILABLE" });
  assert.ok(replacement);
  assert.equal((await check(await check(first), replacement.token)).step, "passed");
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
  for (const version of ["1", "2"]) {
    for (const operation of ["claim", "credential", "validate", "redeem"]) {
      const stale = post({}, { "X-Ruvanas-QR-Test": version });
      assert.equal((await handlers[operation](stale, "claim-one")).status, 403);
    }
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
