import test from "node:test";
import assert from "node:assert/strict";
import { planShopperStripeMembership as plan } from "../lib/retail-rewards/shopper-stripe-membership-service.mjs";
import { readShopperStripeMembershipPolicy } from "../lib/retail-rewards/shopper-stripe-membership-contracts.mjs";

const at = value => new Date(value), start = at("2026-12-01T00:00:00Z"), end = at("2027-01-01T00:00:00Z"), now = at("2026-12-02T00:00:00Z");
const env = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED: "true" };
function fixture() {
  const membership = { id: "member-one", shopperId: "shopper-one", source: "STRIPE_TEST", startsAt: start, expiresAt: end, status: "ACTIVE", revokedAt: null };
  const current = { membershipId: membership.id, shopperId: membership.shopperId, status: "active", paidFrom: start, paidThrough: end };
  const snapshot = { status: "active", observedAt: now, periodStart: start, periodEnd: end,
    cancelAtPeriodEnd: false, cancelAt: null, canceledAt: null, endedAt: null,
    paidInvoice: { id: "in_First", periodStart: start, periodEnd: end, paidAt: start } };
  return { membership, current, snapshot, now };
}
test("membership gate is default-off and requires every parent gate", () => {
  assert.equal(readShopperStripeMembershipPolicy({}).enabled, false);
  assert.equal(readShopperStripeMembershipPolicy(env).enabled, true);
  for (const key of Object.keys(env)) for (const value of [undefined, "false", "1", true]) {
    assert.equal(readShopperStripeMembershipPolicy({ ...env, [key]: value }).enabled, false, `${key}=${value}`);
  }
});
test("first paid period creates bounded access; subscription status or Checkout alone cannot", () => {
  const f = fixture(); f.current = null; f.membership = null;
  assert.equal(plan(f).effect, "ACTIVATED"); assert.deepEqual(plan(f).expiresAt, end);
  f.snapshot.paidInvoice = null; assert.equal(plan(f), null);
  f.snapshot.status = "trialing"; assert.equal(plan(f), null);
});
test("manual membership can never be adopted", () => {
  const f = fixture(); f.current = null; f.membership.source = "MANUAL_INTERNAL";
  assert.throws(() => plan(f));
});
test("renewal uses exact paid period, with no arbitrary month addition", () => {
  const f = fixture(); f.now = at("2027-01-02T00:00:00Z"); f.snapshot.observedAt = f.now;
  f.snapshot.periodStart = end; f.snapshot.periodEnd = at("2027-02-01T00:00:00Z");
  f.snapshot.paidInvoice = { ...f.snapshot.paidInvoice, periodStart: end, periodEnd: f.snapshot.periodEnd };
  assert.equal(plan(f).effect, "RENEWED"); assert.deepEqual(plan(f).expiresAt, f.snapshot.periodEnd);
  f.snapshot.paidInvoice = null; assert.deepEqual(plan(f).expiresAt, end); assert.equal(plan(f).status, "DISABLED");
});
test("payment failure preserves only prior paid time and expires without a webhook at boundary", () => {
  const f = fixture(); f.snapshot.status = "past_due"; f.snapshot.paidInvoice = null;
  assert.deepEqual(plan(f).expiresAt, end); assert.equal(plan(f).status, "ACTIVE");
  f.now = end; f.snapshot.observedAt = end; assert.equal(plan(f).status, "DISABLED");
});
test("scheduled cancellation caps expiry but canceled_at request time does not stop access early", () => {
  const f = fixture(); f.snapshot.cancelAtPeriodEnd = true; f.snapshot.cancelAt = end; f.snapshot.canceledAt = now;
  assert.equal(plan(f).effect, "CANCEL_SCHEDULED"); assert.equal(plan(f).status, "ACTIVE");
  assert.deepEqual(plan(f).expiresAt, end); assert.equal(plan(f).revokedAt, null);
});
test("custom cancellation never grants beyond paid-through time", () => {
  const f = fixture(); f.snapshot.cancelAt = at("2026-12-15T00:00:00Z");
  assert.deepEqual(plan(f).expiresAt, f.snapshot.cancelAt);
  f.snapshot.cancelAt = at("2027-02-01T00:00:00Z"); assert.deepEqual(plan(f).expiresAt, end);
});
test("immediate cancellation disables and late paid evidence cannot resurrect terminal access", () => {
  const f = fixture(); f.snapshot.status = "canceled"; f.snapshot.endedAt = now;
  const stopped = plan(f); assert.equal(stopped.status, "DISABLED"); assert.deepEqual(stopped.expiresAt, now);
  f.current.status = "canceled"; f.membership = { ...f.membership, ...stopped };
  f.snapshot.status = "active"; assert.equal(plan(f).effect, "TERMINAL_IGNORED"); assert.equal(plan(f).status, "DISABLED");
});
test("first-instant cancellation retains a valid interval while refusing access", () => {
  const f = fixture(); f.now = start; f.snapshot.observedAt = start; f.snapshot.status = "canceled"; f.snapshot.endedAt = start;
  const result = plan(f); assert.equal(result.status, "DISABLED"); assert.ok(result.expiresAt > result.startsAt); assert.deepEqual(result.revokedAt, start);
});
test("operator revocation cannot be overwritten by a provider payment", () => {
  const f = fixture(); f.membership.revokedAt = now; assert.throws(() => plan(f));
});

test("restriction-only evidence cannot activate, renew, resume or extend an earlier expiry", () => {
  const f = fixture(); f.snapshot.restrictionOnly = true; f.snapshot.paidInvoice = null;
  f.snapshot.cancelAt = at("2026-12-20T00:00:00Z");
  f.membership.expiresAt = at("2026-12-10T00:00:00Z");
  const capped = plan(f); assert.deepEqual(capped.expiresAt, f.membership.expiresAt);
  assert.deepEqual(capped.paidThrough, end); assert.equal(capped.effect, "CANCEL_SCHEDULED");
  f.snapshot.cancelAt = at("2026-12-05T00:00:00Z"); assert.deepEqual(plan(f).expiresAt, f.snapshot.cancelAt);
  f.membership.status = "DISABLED"; f.current.status = "paused";
  assert.equal(plan(f).status, "DISABLED"); assert.equal(plan(f).providerStatus, "paused");
  f.current = null; f.membership = null; assert.equal(plan(f), null);
});

test("restriction-only cancellation stops existing access without a price or invoice period", () => {
  const f = fixture(); Object.assign(f.snapshot, { restrictionOnly: true, paidInvoice: null,
    status: "canceled", endedAt: now, periodStart: null, periodEnd: null });
  const stopped = plan(f); assert.equal(stopped.status, "DISABLED");
  assert.deepEqual(stopped.expiresAt, now); assert.deepEqual(stopped.revokedAt, now);
  assert.deepEqual(stopped.paidThrough, end);
});

test("restriction-only evidence must carry a real stop or cap and never carry a payment grant", () => {
  const f = fixture(); f.snapshot.restrictionOnly = true;
  assert.throws(() => plan(f)); f.snapshot.paidInvoice = null; assert.throws(() => plan(f));
});
test("future paid periods do not activate or prematurely extend access", () => {
  const f = fixture(); f.snapshot.paidInvoice.periodStart = end; f.snapshot.paidInvoice.periodEnd = at("2027-02-01T00:00:00Z");
  assert.deepEqual(plan(f).expiresAt, end); f.current = null; f.membership = null; assert.equal(plan(f), null);
});
test("renewal after an unpaid gap starts at the new verified paid period", () => {
  const f = fixture(); f.now = at("2027-03-02T00:00:00Z"); f.snapshot.observedAt = f.now;
  const paidStart = at("2027-03-01T00:00:00Z"), paidEnd = at("2027-04-01T00:00:00Z");
  f.snapshot.paidInvoice = { id: "in_Return", periodStart: paidStart, periodEnd: paidEnd };
  const result = plan(f); assert.deepEqual(result.startsAt, paidStart); assert.deepEqual(result.paidFrom, start); assert.deepEqual(result.expiresAt, paidEnd);
});

for (const stoppedStatus of ["unpaid", "paused"]) {
  test(`${stoppedStatus} membership cannot resume from status alone, but current paid proof restores the same paid period`, () => {
    const f = fixture(), stoppedAt = at("2026-12-01T12:00:00Z");
    f.current.status = stoppedStatus;
    Object.assign(f.membership, { status: "DISABLED", expiresAt: stoppedAt });
    const paidInvoice = f.snapshot.paidInvoice;
    f.snapshot.paidInvoice = null;
    for (const status of ["active", "past_due"]) {
      f.snapshot.status = status;
      const pending = plan(f);
      assert.equal(pending.status, "DISABLED", `${status} without a paid invoice must not reopen access`);
      assert.deepEqual(pending.expiresAt, stoppedAt);
      assert.deepEqual(pending.paidThrough, end);
      assert.equal(pending.providerStatus, stoppedStatus, "The stopped projection must survive until a paid resumption is proven");
      assert.equal(pending.revokedAt, null, "A resumable payment stop must not become permanent revocation");
    }
    f.snapshot.status = "active"; f.snapshot.paidInvoice = paidInvoice;
    const resumed = plan(f);
    assert.equal(resumed.status, "ACTIVE"); assert.equal(resumed.providerStatus, "active");
    assert.deepEqual(resumed.startsAt, start); assert.deepEqual(resumed.expiresAt, end);
    assert.deepEqual(resumed.paidFrom, start); assert.deepEqual(resumed.paidThrough, end);
    assert.equal(resumed.revokedAt, null);
  });
}
