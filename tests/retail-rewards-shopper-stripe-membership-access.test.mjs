import test from "node:test";
import assert from "node:assert/strict";
import { readCurrentShopperMembership } from "../lib/retail-rewards/shopper-membership-access.mjs";
import { hashShopperSessionToken, requireRewardShopperAccess } from "../lib/retail-rewards/shopper-access.mjs";
import { STRIPE_MEMBER_ENV, stripeMemberRecords } from "./fixtures/rewards-stripe-membership-access.mjs";
import { pilotPreviewEnvironment } from "./fixtures/rewards-pilot-preview.mjs";

const NOW = new Date("2026-12-02T18:00:00Z"), TOKEN = "db".repeat(32), SECRET = "synthetic-membership-access-secret-long";
function fixture() {
  const member = { id: "member-one", shopperId: "shopper-one", status: "ACTIVE", source: "STRIPE_TEST",
    startsAt: new Date("2026-12-01T00:00:00Z"), expiresAt: new Date("2027-01-01T00:00:00Z"), revokedAt: null, version: 1 };
  const f = { member, ...stripeMemberRecords(member, NOW), env: { ...STRIPE_MEMBER_ENV, SESSION_SECRET: SECRET }, now: NOW, calls: [], afterRead: null };
  const delegate = key => ({ async findUnique({ where }) { f.calls.push(key); const row = f[key];
    await f.afterRead?.(key); return row && (where.id === row.id || where.membershipId === row.membershipId) ? structuredClone(row) : null; } });
  const session = { id: "session-one", shopperId: member.shopperId, tokenHash: hashShopperSessionToken(TOKEN, SECRET),
    authVersion: 1, createdAt: new Date(NOW.getTime() - 3_600_000), expiresAt: new Date(NOW.getTime() + 3_600_000), revokedAt: null };
  f.session = session;
  f.db = { rewardShopperStripeMembership: delegate("state"), rewardShopperStripeCustomerBinding: delegate("binding"),
    rewardShopperStripeCheckoutAttempt: delegate("attempt"), rewardShopperSession: { async findUnique() {
      return structuredClone({ ...f.session, shopper: { id: member.shopperId, status: "ACTIVE", authVersion: 1, membership: f.member } });
    } }, async $queryRaw(parts, ...values) { f.calls.push("lock"); assert.match(parts.join("?"), /RewardShopperStripeMembership[\s\S]*FOR SHARE/);
      return f.state && values[0] === member.id && values[1] === member.shopperId ? [{ id: f.state.id }] : []; } };
  f.read = extra => readCurrentShopperMembership({ db: f.db, env: f.env, membership: f.member, shopperId: member.shopperId, now: f.now, clock: () => f.now, ...extra });
  f.access = () => requireRewardShopperAccess({ db: f.db, env: f.env, token: TOKEN, clock: () => f.now });
  return f;
}

test("Stripe-test member authority needs enabled policy and exact recorded Checkout provenance", async () => {
  const f = fixture(); assert.deepEqual(await f.read({ lock: true }), f.member); assert.equal(f.calls[0], "lock");
  assert.deepEqual(await f.access(), { ok: true, shopperId: "shopper-one", sessionId: "session-one", membershipId: "member-one" });
  for (const change of [f => { f.state = null; }, f => { f.binding = null; }, f => { f.attempt = null; },
    f => { delete f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false"; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "1"; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED = "false"; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED = "false"; }]) {
    const g = fixture(); change(g); assert.equal(await g.read(), null); assert.equal((await g.access()).ok, false);
  }
});

test("legacy zero-padded monthly amounts preserve paid membership and still reject zero", async () => {
  const f = fixture();
  f.env.RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR = "00" + f.env.RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR;
  assert.equal((await f.access()).ok, true);
  f.env.RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR = "0000";
  assert.equal(await f.read(), null);
});

test("annual paid membership demands its exact configured price, while existing monthly members still qualify", async () => {
  const f = fixture();
  Object.assign(f.env,{RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID:"price_Annual",
    RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR:"15000"});
  assert.equal((await f.access()).ok,true);
  Object.assign(f.attempt,{priceId:"price_Annual",unitAmountMinor:15000});
  f.state.paidThrough = f.member.expiresAt = new Date("2027-12-01T00:00:00Z");
  assert.deepEqual(await f.read({lock:true}),f.member);
  assert.equal((await f.access()).ok,true);
  f.attempt.unitAmountMinor=1500;
  assert.equal(await f.read(),null);
  f.attempt.unitAmountMinor=15000;
  f.afterRead=key=>{ if(key==="attempt") f.env.RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID="price_Changed"; };
  assert.equal(await f.read(),null);
  delete f.env.RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID;
  delete f.env.RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR;
  assert.equal(await f.read(),null);
});

test("Stripe policy shutdown never blocks an otherwise valid manual pilot member", async () => {
  const f = fixture(); f.member.source = "MANUAL_INTERNAL"; f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "invalid";
  f.db.rewardShopperStripeMembership.findUnique = () => { throw new Error("Manual members must not read Stripe state."); };
  assert.deepEqual(await f.read(), f.member); assert.equal((await f.access()).ok, true); assert.deepEqual(f.calls, []);
});

test("foreign bindings, subscriptions, attempts, account or plan cannot authorize a member", async () => {
  for (const [object, field, value] of [
    ["state", "shopperId", "foreign-shopper"], ["state", "membershipId", "foreign-member"], ["state", "accountId", "acct_Other"],
    ["state", "subscriptionId", "sub_Other"], ["binding", "shopperId", "foreign-shopper"], ["binding", "customerId", "cus_Other"],
    ["binding", "accountId", "acct_Other"], ["attempt", "shopperId", "foreign-shopper"], ["attempt", "bindingId", "foreign-binding"],
    ["attempt", "priceId", "price_Other"], ["attempt", "productId", "prod_Other"], ["attempt", "currency", "USD"],
    ["attempt", "unitAmountMinor", 1], ["attempt", "status", "OPEN"], ["attempt", "providerSessionId", "cs_live_Other"]
  ]) { const f = fixture(); f[object][field] = value; assert.equal(await f.read(), null, `${object}.${field}`); }
});

test("expiry, revocation and unverified periods cannot be bypassed by a Stripe source label", async () => {
  for (const change of [f => { f.member.revokedAt = NOW; }, f => { f.member.expiresAt = NOW; },
    f => { f.member.startsAt = new Date(NOW.getTime() + 1000); }, f => { f.member.status = "DISABLED"; },
    f => { f.member.source = "STRIPE_LIVE"; }, f => { f.state.paidThrough = new Date(f.member.expiresAt.getTime() - 1); },
    f => { f.state.paidFrom = new Date(f.member.startsAt.getTime() + 1); }, f => { f.state.endedAt = NOW; },
    f => { f.state.providerObservedAt = new Date(NOW.getTime() + 1); }, f => { f.state.version = -1; }]) {
    const f = fixture(); change(f); assert.equal(await f.read(), null);
  }
});

test("failed renewal never extends paid access, while scheduled cancellation keeps only the paid window", async () => {
  const f = fixture(); f.state.status = "past_due"; assert.deepEqual(await f.read(), f.member);
  f.now = new Date(f.member.expiresAt); assert.equal(await f.read(), null);
  const g = fixture(); g.state.cancelAtPeriodEnd = true; g.state.cancelAt = new Date(g.member.expiresAt); g.state.canceledAt = new Date(NOW);
  assert.deepEqual(await g.read(), g.member);
  g.state.cancelAt = new Date(g.member.expiresAt.getTime() - 1000); assert.equal(await g.read(), null);
  for (const status of ["canceled", "unpaid", "paused", "incomplete", "incomplete_expired", "trialing"]) {
    const ended = fixture(); ended.state.status = status; assert.equal(await ended.read(), null, status);
  }
});

test("existing sessions gain only proven membership and lose access when that membership ends", async () => {
  const f = fixture(), member = f.member; f.member = null;
  assert.equal((await f.access()).code, "FORBIDDEN");
  f.member = member; assert.equal((await f.access()).ok, true);
  f.state.status = "canceled"; f.state.endedAt = NOW; assert.equal((await f.access()).code, "FORBIDDEN");
  f.state.status = "active"; f.state.endedAt = null; f.session.revokedAt = NOW;
  assert.equal((await f.access()).code, "UNAUTHENTICATED");
});

test("policy, configuration and time are rechecked after asynchronous provenance reads", async () => {
  for (const change of [f => { f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false"; },
    f => { f.env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID = "acct_Changed"; },
    f => { f.env.RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID = "price_Changed"; },
    f => { f.now = new Date(f.member.expiresAt); }]) {
    const f = fixture(); f.afterRead = key => { if (key === "attempt") change(f); }; assert.equal(await f.read(), null);
  }
  const f = fixture(); f.db.rewardShopperStripeMembership.findUnique = async () => { throw new Error("secret storage detail"); };
  assert.equal(await f.read(), null); assert.ok(!JSON.stringify(await f.access()).includes("secret"));
});

test("session access rejects policy, pilot, secret and expiry changes during its final paid-authority read", async () => {
  for (const [label, change, code] of [
    ["membership gate", f => { f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false"; }, "FORBIDDEN"],
    ["paid plan", f => { f.env.RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID = "price_Changed"; }, "FORBIDDEN"],
    ["pilot scope", f => { f.env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = '[]'; }, "FORBIDDEN"],
    ["session secret", f => { f.env.SESSION_SECRET = "synthetic-rotated-shopper-session-secret"; }, "UNAUTHENTICATED"],
    ["session expiry", f => { f.now = new Date(f.session.expiresAt); }, "UNAUTHENTICATED"]
  ]) {
    const f = fixture(); Object.assign(f.env, pilotPreviewEnvironment());
    f.db.rewardPilotShopperEnrollment = { async findUnique() { return { shopperId: "shopper-one", organisationId: "org-one" }; } };
    let attemptReads = 0;
    f.afterRead = key => { if (key === "attempt" && ++attemptReads === 2) change(f); };
    assert.equal((await f.access()).code, code, label); assert.equal(attemptReads, 2, label);
  }
});
