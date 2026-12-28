import test from "node:test";
import assert from "node:assert/strict";
import { readCheckoutPolicy } from "../lib/retail-rewards/checkout-contracts.mjs";
import { readReversalPolicy } from "../lib/retail-rewards/reversal-contracts.mjs";
import { createRewardReversalService } from "../lib/retail-rewards/reversal-service.mjs";
import { createCheckoutHttp } from "../lib/retail-rewards/checkout-http.mjs";
import { checkoutRequest } from "../lib/retail-rewards/checkout-ui.mjs";
import { requireRetailRewardsAccess } from "../lib/retail-rewards/access.mjs";
import { createRewardsDatabaseAdapter } from "../lib/retail-rewards/database-adapter.mjs";
import { fixture, NOW, CODE, ACCESS } from "./fixtures/rewards-checkout.mjs";
import { freeMerchantParticipation } from "./fixtures/rewards-free-merchant.mjs";
import { pilotPreviewEnvironment, pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";

const flag = "RUVANAS_RETAIL_REWARDS_CHECKOUT_REVIEW_ONLY_ENABLED";
const qr = "RUVANAS_RETAIL_REWARDS_QR_TEST_ONLY_ENABLED";
const marker = { "X-Ruvanas-Review-Only": "1" };
const scan = token => ({ locationId: "shop-one", token });

function setup(t) {
  const f = fixture();
  t.mock.method(Date, "now", () => +f.now);
  Object.assign(f.env, pilotPreviewEnvironment(), { [flag]: "true", RUVANAS_RETAIL_REWARDS_REVERSALS_ENABLED: "true" });
  f.context.user.role = f.context.membership.role = f.context.memberships[0].role = "VIEWER";
  f.data.participations = [freeMerchantParticipation(f.data.grants[0])];
  f.data.grants = [];
  f.data.organisations[0].subscription = f.context.membership.organisation.subscription = null;
  Object.assign(f.data.snapshots[0].terms, { usage: "SINGLE_USE", totalLimit: 1, perShopperLimit: 1, perShopperDailyLimit: 1 });
  const origin = f.env.RUVANAS_PUBLIC_URL;
  const calls = [];
  const handlers = createCheckoutHttp({
    env: f.env,
    rateLimit: async () => { calls.push("limit"); return { allowed: true }; },
    authorizeShopper: async () => ACCESS,
    authorizeStaff: locationId => locationId ? requireRetailRewardsAccess({ action: "REDEEM", locationId }, {
      env: f.env, clock: () => f.now, loadContext: async () => structuredClone(f.context),
      ...createRewardsDatabaseAdapter(f.db)
    }) : { ok: true, organisationId: "org-one", userId: "user-one" },
    loadService: async () => { calls.push("load"); return f.service; }
  });
  const post = (body, headers = marker) => new Request(origin + "/test", { method: "POST",
    headers: { origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const transport = (operation, options) => {
    const request = new Request(origin + "/test", { ...options, headers: { origin, ...options.headers } });
    return handlers[operation](request, "claim-one");
  };
  const read = operation => checkoutRequest(transport, operation, { reviewOnly: true });
  const send = (operation, body) => checkoutRequest(transport, operation, { method: "POST", body, reviewOnly: true });
  return { f, handlers, calls, post, read, send };
}

test("review-only requires one private shop, a current rehearsal, registration closed and billing off", t => {
  const { f } = setup(t);
  const policy = overrides => readCheckoutPolicy({ ...f.env, ...overrides });
  assert.deepEqual(policy(), { valid: true, enabled: true, reviewOnly: true });
  assert.equal(readReversalPolicy(f.env).enabled, false);
  assert.deepEqual(policy({ [flag]: undefined }), { valid: true, enabled: true });
  assert.deepEqual(policy({ [flag]: "false", [qr]: "true" }), { valid: true, enabled: true, qrTestOnly: true });
  for (const patch of [
    { [flag]: "TRUE" }, { [flag]: true }, { [flag]: "1" }, { [qr]: "true" },
    { RUVANAS_RETAIL_REWARDS_ENABLED: "false" }, { RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "false" },
    { RUVANAS_RETAIL_REWARDS_CHECKOUT_ENABLED: "false" }, { RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "true" },
    { RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED: "false" }, { RUVANAS_PRIVATE_PREVIEW_ENABLED: "0" },
    { RUVANAS_PUBLIC_REGISTRATION_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true" },
    { RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "yes" },
    pilotPreviewEnvironment(["org-one", "org-two"]), pilotWindowFixture(+NOW, 7200001), pilotWindowFixture(+NOW + 1)
  ]) assert.deepEqual(policy(patch), { valid: false, enabled: false });
  f.now = new Date(+NOW + 7200000);
  assert.equal(policy().enabled, false);
});

test("even a valid sale request cannot redeem through HTTP or the service in review-only mode", async t => {
  const { f, handlers, calls, post } = setup(t);
  for (const headers of [{}, marker, { "X-Ruvanas-QR-Test": "2" }]) {
    const response = await handlers.redeem(post(f.input, headers));
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "FEATURE_DISABLED");
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal((await f.service.redeem(f.input)).code, "FEATURE_DISABLED");
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(f.calls, []);
  assert.equal(f.data.receipts.length, 0);
});

test("stale tabs, ambiguous protocols and extra purchase fields cannot start or confirm a review", async t => {
  const { f, handlers, calls, post } = setup(t);
  for (const headers of [{}, { ...marker, "X-Ruvanas-QR-Test": "2" }, { "X-Ruvanas-Review-Only": "1, 1" }]) {
    assert.equal((await handlers.validate(post(scan(CODE), headers))).status, 403);
    assert.equal((await handlers.credential(post({}, headers), "claim-one")).status, 403);
    assert.equal((await handlers.claim(post({}, headers))).status, 403);
  }
  f.env[flag] = "false";
  assert.equal((await handlers.validate(post(scan(CODE)))).status, 403);
  assert.equal((await handlers.redeem(post(f.input))).status, 403);
  assert.deepEqual(calls, []);
  f.env[flag] = "true";
  assert.equal((await handlers.validate(post(f.input))).status, 400);
  assert.equal((await handlers.credential(post({ replaceVersion: "invalid" }), "claim-one")).status, 400);
  assert.deepEqual(f.calls, []);
});

test("issued test code can be reviewed twice, then the same unexpired code is denied after grant revocation", async t => {
  const { f, handlers, post, read, send } = setup(t);
  assert.equal((await read("staffLocations")).locations[0].id, "shop-one");
  const before = await read("wallet");
  const { token, tokenExpiresAt } = await send("credential", {});
  const payload = scan(token);
  const review = await send("validate", payload);
  assert.equal(review.review.tokenExpiresAt, tokenExpiresAt);
  assert.equal(review.reviewOnly, true);
  assert.ok(!JSON.stringify(review).includes(token));
  assert.equal((await handlers.validate(post({ token, locationId: "other-shop" }))).ok, false);
  assert.equal((await handlers.redeem(post({ ...f.input, token }))).status, 403);
  assert.equal((await f.service.redeem({ ...f.input, token })).code, "FEATURE_DISABLED");
  f.now = new Date(+NOW + 15000);
  assert.deepEqual(await send("validate", payload), review);
  f.data.staff[0].revokedAt = f.now;
  await assert.rejects(send("validate", payload), { code: "FORBIDDEN" });
  assert.equal((await f.service.validate(payload)).code, "FORBIDDEN");
  assert.ok(Date.parse(tokenExpiresAt) > +f.now);
  const after = await read("wallet");
  assert.equal(after.claims[0].usage.remaining, 1);
  assert.equal(before.claims[0].usage.asOf, NOW.toISOString());
  assert.equal(after.claims[0].usage.asOf, f.now.toISOString());
  // The snapshot clock advances, but no voucher or usage data can change.
  const [claim] = before.claims;
  assert.deepEqual(after, { ...before, claims: [{ ...claim, usage: { ...claim.usage, asOf: f.now.toISOString() } }] });
  assert.equal(f.data.receipts.length + f.data.reversals.length, 0);
  assert.deepEqual(f.calls.filter(row => row[1] === "write"), [["tokens", "write"]]);
});

test("a review credential is isolated from purchases, QR replacement tests and later rehearsals", async t => {
  const { f, send } = setup(t);
  assert.equal((await f.service.validate(scan(CODE))).code, "CLAIM_UNAVAILABLE");
  const { token } = await send("credential", {});
  assert.equal((await f.service.validate(scan(token))).ok, true);
  f.env[flag] = "false";
  assert.equal((await f.service.redeem({ ...f.input, token })).code, "CLAIM_UNAVAILABLE");
  assert.equal((await f.service.validate(scan(token))).code, "CLAIM_UNAVAILABLE");
  f.env[qr] = "true";
  assert.equal((await f.service.validate(scan(token))).code, "CLAIM_UNAVAILABLE");
  Object.assign(f.env, { [flag]: "true", [qr]: "false" }, pilotWindowFixture(+NOW - 1000));
  assert.equal((await f.service.validate(scan(token))).code, "CLAIM_UNAVAILABLE");
  assert.equal(f.data.receipts.length, 0);
});

test("removing only the selected location denies a recheck even with an active grant at another shop", async t => {
  const { f, handlers, post, read, send } = setup(t);
  f.data.staff.push({ ...f.data.staff[0], id: "another-grant", locationId: "shop-two" });
  const { token } = await send("credential", {});
  const payload = scan(token);
  assert.equal((await handlers.validate(post(payload))).status, 200);
  f.data.staff[0].revokedAt = f.now;
  const response = await handlers.validate(post(payload));
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, "LOCATION_UNAVAILABLE");
  assert.deepEqual((await read("staffLocations")).locations.map(row => row.id), ["shop-two"]);
  assert.equal(f.data.receipts.length, 0);
});

test("a switch to review-only during a sale rolls back the transaction even after a pending write", async t => {
  const { f } = setup(t);
  f.env[flag] = "false";
  f.afterWrite = key => { if (key === "receipts") f.env[flag] = "true"; };
  assert.equal((await f.service.redeem(f.input)).code, "FEATURE_DISABLED");
  assert.ok(f.calls.some(([model, op]) => model === "receipts" && op === "write"));
  assert.equal(f.data.receipts.length, 0);
});

test("review-only blocks an owner's sale, retry and correction while preserving a prior receipt", async t => {
  const { f, handlers, post } = setup(t);
  f.context.user.role = f.context.membership.role = f.context.memberships[0].role = "OWNER";
  f.env[flag] = "false";
  const sale = await f.service.redeem(f.input);
  assert.ok(sale.ok);
  const before = structuredClone(f.data.receipts);
  const corrections = createRewardReversalService({ db: f.db, env: f.env, clock: () => f.now,
    loadContext: async () => structuredClone(f.context) });
  f.env[flag] = "true";
  f.calls.length = 0;
  assert.equal((await handlers.redeem(post(f.input))).status, 403);
  assert.equal((await f.service.redeem(f.input)).code, "FEATURE_DISABLED");
  assert.equal((await corrections.reverse({ redemptionId: sale.receipt.id, locationId: f.input.locationId,
    idempotencyKey: f.input.idempotencyKey, reason: "WRONG_COUPON", correctionConfirmed: true })).code, "FEATURE_DISABLED");
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.data.receipts, before);
  assert.equal(f.data.reversals.length, 0);
});

test("the last staff check catches revocation during a review, even after the code was found", async t => {
  const { f, send } = setup(t);
  const { token } = await send("credential", {});
  const lookup = f.db.rewardClaimToken.findFirst;
  let lookups = 0;
  f.db.rewardClaimToken.findFirst = async query => {
    const row = await lookup(query);
    if (++lookups === 3) f.data.staff[0].revokedAt = f.now;
    return row;
  };
  await assert.rejects(send("validate", scan(token)), { code: "FORBIDDEN" });
  assert.equal(lookups, 3);
  assert.equal(f.data.receipts.length, 0);
});

test("review-only rejects an outstanding code when the final lookup crosses into an excluded day", async t => {
  const { f, send } = setup(t), midnight = new Date("2026-11-14T23:00:00Z");
  f.now = new Date(+midnight - 1000);
  Object.assign(f.env, pilotWindowFixture(+f.now));
  f.data.claims[0].expiresAt = new Date(+midnight + 3600_000);
  f.data.snapshots[0].terms.eligibleWeekdays = [6];
  const { token, tokenExpiresAt } = await send("credential", {});
  assert.equal(tokenExpiresAt, midnight.toISOString());
  // Simulate an uncapped credential so the final weekday check stands on its own.
  f.data.tokens[0].expiresAt = new Date(+midnight + 60_000);
  const lookup = f.db.rewardClaimToken.findFirst;
  let lookups = 0;
  f.db.rewardClaimToken.findFirst = async query => {
    const row = await lookup(query);
    if (++lookups === 3) f.now = midnight;
    return row;
  };
  await assert.rejects(send("validate", scan(token)), { code: "CLAIM_UNAVAILABLE" });
  assert.equal(f.now, midnight);
  assert.equal(f.data.receipts.length, 0);
});

test("expired codes and expired sessions cannot be mistaken for successful reviews", async t => {
  const { f, handlers, post, send } = setup(t);
  const { token, tokenExpiresAt } = await send("credential", {});
  const payload = scan(token);
  assert.equal((await handlers.validate(post(payload))).status, 200);
  f.now = new Date(tokenExpiresAt);
  assert.equal((await (await handlers.validate(post(payload))).json()).code, "CLAIM_EXPIRED");
  f.context.session.expiresAt = f.now;
  assert.equal((await handlers.validate(post(payload))).status, 401);
  assert.equal(f.data.receipts.length, 0);
});

test("closing the private window during a review suppresses the successful response", async t => {
  const { f, handlers, post, send } = setup(t);
  const { token } = await send("credential", {});
  const service = f.service;
  f.service = { validate: async payload => {
    const result = await service.validate(payload);
    assert.ok(result.ok);
    f.now = new Date(f.env.RUVANAS_RETAIL_REWARDS_PILOT_EXPIRES_AT);
    return result;
  } };
  const response = await handlers.validate(post(scan(token)));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "FEATURE_DISABLED");
  assert.equal(f.data.receipts.length, 0);
});

test("a mode change during issuance rolls back and never returns a usable code", async t => {
  const { f } = setup(t);
  const previous = f.data.tokens[0].tokenHash;
  f.afterWrite = key => { if (key === "tokens") f.env[flag] = "false"; };
  assert.equal((await f.service.credential("claim-one")).ok, false);
  assert.ok(f.data.tokens[0].tokenHash === previous);
});

test("review-only client cannot silently accept ordinary or conflicting responses, or vice versa", async () => {
  for (const [reviewOnly, json] of [[true, {}], [true, { reviewOnly: true, qrTestOnly: true }], [false, { reviewOnly: true }]]) {
    await assert.rejects(checkoutRequest(async () => Response.json({ ok: true, ...json }), "/test", { reviewOnly }), { code: "FORBIDDEN" });
  }
});
