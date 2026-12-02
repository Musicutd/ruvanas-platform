import test from "node:test";
import assert from "node:assert/strict";
import { createShopperCheckoutAccess, readShopperCheckoutAdmissionPolicy, readPreparedShopperCheckoutAdmission, hasNoCommittedShopperMembership } from "../lib/retail-rewards/shopper-checkout-admission.mjs";
import { requireRewardShopperAccess, hashShopperSessionToken } from "../lib/retail-rewards/shopper-access.mjs";
import { createShopperPaymentAccess } from "../lib/retail-rewards/shopper-payment-access.mjs";

const NOW = new Date("2026-12-02T12:00:00Z"), TOKEN = "ab".repeat(32);
const ENV = { SESSION_SECRET: "synthetic-checkout-admission-test-secret-32-characters",
  RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true", RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED: "true",
  RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: "acct_Sandbox" };
function select(row, fields) {
  if (row === null || row === undefined) return row;
  return Object.fromEntries(Object.entries(fields).map(([key, spec]) => [key, spec === true ? structuredClone(row[key]) : select(row[key], spec.select)]));
}
function fixture(hooks = {}) {
  const h = { env: { ...ENV }, now: new Date(NOW), calls: [],
    shopper: { id: "shopper-one", status: "ACTIVE", authVersion: 1, membership: null,
      stripeCustomerBinding: { id: "binding-one", shopperId: "shopper-one", accountId: "acct_Sandbox", customerId: "cus_One",
        createdByUserId: "operator-one", createdAt: new Date(+NOW - 86400000) },
      invitation: { id: "invite-one", shopperId: "shopper-one", authVersion: 1, emailCanonical: "shopper@example.invalid",
        createdAt: new Date(+NOW - 86400000), expiresAt: new Date(+NOW - 3600000), acceptedAt: new Date(+NOW - 7200000), revokedAt: null },
      credential: { shopperId: "shopper-one", emailCanonical: "shopper@example.invalid" } },
    session: { id: "session-one", shopperId: "shopper-one", authVersion: 1, tokenHash: hashShopperSessionToken(TOKEN, ENV.SESSION_SECRET),
      createdAt: new Date(+NOW - 3600000), expiresAt: new Date(+NOW + 3600000), revokedAt: null } };
  function client() { return {
    rewardShopperMembership: { findUnique: async () => { h.calls.push("committed-membership-veto"); return h.shopper.membership; } },
    rewardShopperSession: { findUnique: async ({ where, select: fields }) => {
      h.calls.push("session"); hooks.read?.(h, "session");
      return where.tokenHash === h.session.tokenHash ? select({ ...h.session, shopper: h.shopper }, fields) : null;
    } },
    rewardShopper: { findUnique: async ({ where, select: fields }) => {
      h.calls.push("preparation"); hooks.read?.(h, "preparation");
      return where.id === h.shopper.id ? select(h.shopper, fields) : null;
    } },
    rewardPilotShopperEnrollment: { findUnique: async () => ({ shopperId: h.shopper.id, organisationId: "test-shop" }) },
    $queryRaw: async (parts, ...values) => {
      const sql = parts.join("?"); h.calls.push(sql); hooks.lock?.(h, sql);
      if (hooks.missing && sql.includes(hooks.missing)) return [];
      if (sql.includes('"RewardShopperMembership"')) return h.shopper.membership ? [{ id: h.shopper.membership.id }] : [];
      if (sql.includes('"RewardShopperCredential"') || sql.includes('"RewardPilotShopperEnrollment"')) return [{ shopperId: values[0] }];
      return [{ id: values[0] }];
    }
  }; }
  h.db = { ...client(), $transaction: () => assert.fail("Access cannot start a second transaction") }; h.tx = client();
  h.access = createShopperCheckoutAccess({ db: h.db, env: h.env, shopperToken: TOKEN, clock: () => h.now });
  return h;
}
const dto = { ok: true, shopperId: "shopper-one", sessionId: "session-one", scope: "STRIPE_TEST_CHECKOUT", bindingId: "binding-one", invitationId: "invite-one" };

test("Checkout admission requires explicit test flag and every parent gate", () => {
  assert.equal(readShopperCheckoutAdmissionPolicy(ENV).enabled, true);
  for (const key of Object.keys(ENV).filter(key => key.endsWith("ENABLED"))) {
    for (const value of [undefined, "false", "1", true]) assert.equal(readShopperCheckoutAdmissionPolicy({ ...ENV, [key]: value }).enabled, false, `${key}=${value}`);
  }
});
test("invited unpaid identity gets only Checkout authority, never coupon or payment-ledger access", async () => {
  const h = fixture();
  assert.deepEqual(await h.access.loadShopper(), dto);
  assert.equal((await requireRewardShopperAccess({ db: h.db, env: h.env, token: TOKEN, clock: () => h.now })).code, "FORBIDDEN");
  assert.equal((await createShopperPaymentAccess({ db: h.db, env: h.env, shopperToken: TOKEN, clock: () => h.now }).loadShopper()).code, "FORBIDDEN");
  assert.equal(h.shopper.membership, null);
  assert.ok(!JSON.stringify(dto).includes(TOKEN));
});
test("flag off retains prior member behavior and does not consult applicant preparation", async () => {
  const h = fixture(); delete h.env.RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED;
  assert.equal((await h.access.loadShopper()).code, "FORBIDDEN"); assert.deepEqual(h.calls, ["session"]);
  h.shopper.membership = { id: "member-one", shopperId: h.shopper.id, status: "ACTIVE", source: "MANUAL_INTERNAL",
    startsAt: new Date(+NOW - 1000), expiresAt: new Date(+NOW + 1000), revokedAt: null, version: 1 };
  assert.deepEqual(await h.access.loadShopper(), { ok: true, shopperId: h.shopper.id, sessionId: h.session.id, membershipId: "member-one" });
  assert.ok(!h.calls.includes("preparation"));
});
test("all existing ineligible membership rows block unpaid fallback", async () => {
  for (const patch of [{ status: "DISABLED" }, { status: "SUSPENDED" }, { revokedAt: NOW },
    { expiresAt: NOW }, { startsAt: new Date(+NOW + 500) }, { source: "PAID" }, { version: 0 }]) {
    const h = fixture(); h.shopper.membership = { id: "existing-member", shopperId: h.shopper.id, status: "ACTIVE", source: "MANUAL_INTERNAL",
      startsAt: new Date(+NOW - 500), expiresAt: new Date(+NOW + 1000), revokedAt: null, version: 1, ...patch };
    assert.equal((await h.access.loadShopper()).ok, false);
  }
});
test("no unprepared, cross-shopper, revoked, mismatched or invalid historical invitation is admitted", async () => {
  const changes = [h => { h.shopper.stripeCustomerBinding = null; }, h => { h.shopper.stripeCustomerBinding.accountId = "acct_Other"; },
    h => { h.shopper.stripeCustomerBinding.shopperId = "other"; }, h => { h.shopper.stripeCustomerBinding.createdAt = new Date(+NOW + 1); },
    h => { h.shopper.invitation = null; }, h => { h.shopper.invitation.acceptedAt = null; }, h => { h.shopper.invitation.revokedAt = NOW; },
    h => { h.shopper.invitation.shopperId = "other"; }, h => { h.shopper.invitation.authVersion++; },
    h => { h.shopper.invitation.acceptedAt = new Date(+NOW + 1); }, h => { h.shopper.invitation.acceptedAt = h.shopper.invitation.expiresAt; },
    h => { h.shopper.invitation.acceptedAt = new Date(+h.shopper.invitation.createdAt - 1); },
    h => { h.shopper.invitation.createdAt = new Date(+NOW - 3 * 86400000); },
    h => { h.shopper.invitation.emailCanonical = "UPPER@example.invalid"; },
    h => { h.shopper.credential = null; }, h => { h.shopper.credential.emailCanonical = "other@example.invalid"; },
    h => { h.shopper.credential.shopperId = "other"; }, h => { h.shopper.membership = undefined; },
    h => { h.shopper.status = "SUSPENDED"; }, h => { h.session.revokedAt = NOW; }, h => { h.session.expiresAt = NOW; },
    h => { h.session.authVersion++; }, h => { h.shopper.authVersion++; }, h => { h.session.shopperId = "other"; },
    h => { h.session.createdAt = new Date(+NOW + 1); }, h => { h.session.expiresAt = new Date(+NOW + 86400000); }];
  for (const change of changes) { const h = fixture(); change(h); assert.equal((await h.access.loadShopper()).ok, false, change.toString()); }
});
test("transaction locks exact authority and rechecks after waiting", async () => {
  const h = fixture(); assert.deepEqual(await h.access.loadShopper(h.tx), dto);
  const locks = h.calls.filter(v => v.startsWith("SELECT"));
  assert.match(locks[0], /RewardShopper".*FOR UPDATE/); assert.equal(locks.length, 7);
  for (const missing of ["RewardShopper\"", "RewardShopperStripeCustomerBinding", "RewardShopperInvitation", "RewardShopperCredential", "RewardShopperSession"]) {
    const x = fixture({ missing }); assert.equal((await x.access.loadShopper(x.tx)).ok, false);
  }
  for (const change of [h => { h.session.revokedAt = NOW; }, h => { h.shopper.invitation.revokedAt = NOW; },
    h => { h.shopper.membership = { id: "new-member" }; }, h => { h.shopper.stripeCustomerBinding.id = "replacement"; },
    h => { h.shopper.credential.emailCanonical = "other@example.invalid"; }, h => { h.shopper.authVersion++; },
    h => { h.env.SESSION_SECRET += "rotated"; }, h => { h.env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID = "acct_Other"; },
    h => { h.env.RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED = "false"; }, h => { h.now = new Date(+NOW + 20001); }]) {
    const x = fixture({ lock(h, sql) { if (sql.includes("RewardPilotShopperEnrollment")) change(h); } });
    assert.equal((await x.access.loadShopper(x.tx)).ok, false, change.toString());
  }
});
test("helper flag closure, time drift and prepared account drift fail closed", async () => {
  for (const change of [h => { h.env.RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED = "false"; },
    h => { h.env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID = "acct_Other"; }, h => { h.now = new Date(+NOW - 1); },
    h => { h.now = new Date(+NOW + 20001); }]) {
    const h = fixture({ read(h, kind) { if (kind === "preparation") change(h); } });
    assert.equal(await readPreparedShopperCheckoutAdmission({ db: h.db, env: h.env, shopperId: h.shopper.id, authVersion: 1, clock: () => h.now }), null);
  }
});
test("fresh committed veto refuses existing, malformed, failed and stalled reads without granting authority", async () => {
  for (const result of [{ id: "existing-member" }, undefined, {}, false]) {
    assert.equal(await hasNoCommittedShopperMembership({ db: { rewardShopperMembership: { findUnique: async () => result } }, shopperId: "shopper-one" }), false);
  }
  assert.equal(await hasNoCommittedShopperMembership({ db: { rewardShopperMembership: { findUnique: async () => { throw Error("Database unavailable"); } } }, shopperId: "shopper-one" }), false);
  assert.equal(await hasNoCommittedShopperMembership({ db: { rewardShopperMembership: { findUnique: () => new Promise(() => {}) } }, shopperId: "shopper-one" }), false);
  const h = fixture();
  h.db.rewardShopperMembership.findUnique = async () => ({ id: "freshly-committed-membership" });
  assert.equal((await h.access.loadShopper(h.tx)).ok, false);
});
