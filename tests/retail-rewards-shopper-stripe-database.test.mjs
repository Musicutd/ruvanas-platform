import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { createShopperPaymentAccess } from "../lib/retail-rewards/shopper-payment-access.mjs";
import { hashShopperSessionToken } from "../lib/retail-rewards/shopper-access.mjs";
import { createShopperPaymentLedgerService } from "../lib/retail-rewards/shopper-payment-ledger-service.mjs";
import { createShopperPaymentSavingsService } from "../lib/retail-rewards/shopper-payment-savings-service.mjs";
import { createShopperStripeTestAdapter } from "../lib/retail-rewards/shopper-stripe-test-adapter.mjs";
import { createShopperStripeImportService } from "../lib/retail-rewards/shopper-stripe-import-service.mjs";
import { paymentHistoryDigest } from "../lib/retail-rewards/shopper-payment-ledger-contracts.mjs";
import { fixture as stripeFixture, BINDING } from "./fixtures/rewards-stripe-test-fixture.mjs";
import { openStripeDatabase } from "./fixtures/rewards-stripe-database-target.mjs";

const requested = process.env.RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST !== undefined || process.env.RUVANAS_REWARDS_CI_TEST !== undefined;
const NOW = new Date("2026-11-29T12:00:00.000Z"), HISTORY = "2026-01-01T00:00:00.000Z";
const BEFORE = new Date("2026-11-29T11:00:00.000Z"), END = new Date("2026-11-29T13:00:00.000Z");
const THROUGH = "2026-11-29T11:30:00.000Z";
const ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED: "true",
  SESSION_SECRET: "synthetic-local-fixture-secret-never-a-hosted-secret" };
async function fixture(db) {
  const suffix = randomUUID().replaceAll("-", ""), env = { ...ON };
  const operatorToken = randomBytes(32).toString("hex"), shopperToken = randomBytes(32).toString("hex");
  const user = await db.user.create({ data: { email: `stripe-${suffix}@example.invalid`, passwordHash: "synthetic-no-login", role: "SUPER_ADMIN" } });
  const operatorSession = await db.session.create({ data: { userId: user.id,
    tokenHash: createHmac("sha256", env.SESSION_SECRET).update(operatorToken).digest("hex"),
    authMethod: "PASSWORD", createdAt: BEFORE, lastSeenAt: BEFORE, expiresAt: END } });
  const shopper = await db.rewardShopper.create({ data: { status: "ACTIVE", createdAt: new Date(HISTORY) } });
  const membership = await db.rewardShopperMembership.create({ data: { shopperId: shopper.id, status: "ACTIVE", startsAt: BEFORE, expiresAt: END } });
  const shopperSession = await db.rewardShopperSession.create({ data: { shopperId: shopper.id,
    tokenHash: hashShopperSessionToken(shopperToken, env.SESSION_SECRET), authVersion: 1, createdAt: BEFORE, expiresAt: END } });
  const access = createShopperPaymentAccess({ db, env, operatorToken, shopperToken, clock: () => NOW });
  const ledger = createShopperPaymentLedgerService({ db, env, ...access, clock: () => NOW });
  const binding = { shopperId: shopper.id, source: "STRIPE_TEST", externalAccountRef: `acct_local:cus_${suffix}`, historyStartsAt: HISTORY };
  const bound = await ledger.bind(binding); assert.equal(bound.ok, true, JSON.stringify(bound));
  return { env, user, operatorSession, shopper, membership, shopperSession, access, ledger, binding, bindingId: bound.bindingId,
    operatorToken, shopperToken, suffix };
}
const payment = () => ({ externalEventId: `payment:${randomUUID()}`, paymentRef: `charge:${randomUUID()}`, kind: "PAYMENT", currency: "EUR",
  amountMinor: 1500, settledAt: "2026-11-29T11:10:00.000Z", originalPaymentEventId: null });
async function reconcile(f, events) {
  const result = await f.ledger.reconcile({ bindingId: f.bindingId, manifest: { source: f.binding.source,
    externalAccountRef: f.binding.externalAccountRef, historyStartsAt: HISTORY, through: THROUGH,
    sourceEventCount: events.length, sourceDigest: paymentHistoryDigest(events) } });
  assert.equal(result.ok, true, JSON.stringify(result));
}
async function receipt(db, f, at = "2026-11-29T11:20:00.000Z", discount = 2500) {
  const org = await db.organisation.create({ data: { name: "Synthetic Stripe test shop", slug: `stripe-${randomUUID()}` } });
  const location = await db.location.create({ data: { organisationId: org.id, name: "Synthetic location", slug: "fixture", status: "ACTIVE" } });
  const program = await db.rewardProgram.create({ data: { organisationId: org.id, status: "DISABLED" } });
  const terms = { schemaVersion: 1, title: "Synthetic payment savings coupon", description: "Owned local integration only",
    category: "HOME", type: "PERCENT_OFF", percentBps: 2500, amountMinor: null, buyQuantity: null, getQuantity: null,
    currency: "EUR", minimumSpendMinor: 0, exclusions: "None", legalTerms: "Synthetic; no voucher value", combinable: false,
    startsAt: BEFORE.toISOString(), endsAt: END.toISOString(), timezone: "Europe/Malta", locationIds: [location.id],
    usage: "REUSABLE", totalLimit: 20, perShopperLimit: 2, perShopperDailyLimit: 2, pausedClaimsPolicy: "HONOUR_ISSUED" };
  const offer = await db.rewardOffer.create({ data: { organisationId: org.id, programId: program.id, draft: terms, createdByUserId: f.user.id, updatedByUserId: f.user.id } });
  await db.rewardOfferRevision.create({ data: { organisationId: org.id, offerId: offer.id, revision: 1, terms, actorUserId: f.user.id } });
  await db.rewardOfferUsagePolicy.create({ data: { offerId: offer.id, organisationId: org.id, timezone: "Europe/Malta" } });
  const claim = await db.rewardClaim.create({ data: { organisationId: org.id, offerId: offer.id, revision: 1, shopperId: f.shopper.id,
    shopperAuthVersion: 1, locationId: location.id, publicShopName: "Synthetic", publicShopSlug: "synthetic", createdAt: BEFORE, expiresAt: END } });
  return db.rewardRedemption.create({ data: { organisationId: org.id, offerId: offer.id, shopperId: f.shopper.id,
    locationId: location.id, claimId: claim.id, actorUserId: f.user.id, actorOrganisationMemberId: "synthetic-actor",
    idempotencyKeyHash: randomBytes(32).toString("hex"), requestHash: randomBytes(32).toString("hex"),
    eligibleSpendMinor: 10000, currency: "EUR", discountMinor: discount, occurredAt: new Date(at) } });
}
const bridge = (db, f, coverage) => createShopperPaymentSavingsService({ db, env: f.env,
  loadShopper: f.access.loadShopper, loadVerifiedCoverage: coverage, clock: () => NOW });
// Explicit synthetic full-history authority for the isolated fixture ONLY.
const syntheticCoverage = async (_tx, selected) => ({ ...selected, complete: true });
const latch = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function waitForLock(db, table) {
  for (let n = 0; n < 100; n++) {
    const [row] = await db.$queryRaw`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
      WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE ${`%FROM "${table}"%`}) AS blocked`;
    if (row.blocked) return;
    await new Promise(done => setTimeout(done, 10));
  }
  throw new Error("Expected owned transaction did not wait for its authority lock.");
}

test("PostgreSQL16 Stripe integration and real session serialization", { skip: !requested && "Requires the owned local or CI Stripe fixture." }, async t => {
  const { db } = await openStripeDatabase(process.env);
  try {
    await t.test("Stripe refund arriving first imports original payment once, retries safely and stays unreconciled", async () => {
      const f = await fixture(db), stripe = stripeFixture({ refund: true });
      const customerId = `cus_${f.suffix}`;
      stripe.values.account.id = "acct_local";
      for (const name of ["invoice", "subscription", "intent", "charge"]) stripe.values[name].customer = customerId;
      const mapping = { ...BINDING, stripeAccountId: "acct_local", customerId, shopperId: f.shopper.id };
      const adapter = createShopperStripeTestAdapter({ env: f.env, readClient: stripe.client, clock: () => NOW });
      const intake = createShopperStripeImportService({ db, env: f.env, loadOperator: f.access.loadOperator,
        adapter, bindings: [{ bindingId: f.bindingId, stripe: mapping }], clock: () => NOW });
      const request = { bindingId: f.bindingId, eventId: stripe.request.eventId, invoiceId: stripe.request.invoiceId };
      const first = await intake.importEvent(request);
      assert.equal(first.ok, true, JSON.stringify(first)); assert.equal(first.recordedEvents, 2);
      assert.equal(first.coverage, "PARTIAL_EVENT_ONLY"); assert.equal(first.reconciliationCreated, false);
      const replay = await intake.importEvent(request); assert.equal(replay.ok, true); assert.equal(replay.replayedEvents, 2);
      assert.equal(replay.recordedEvents, 0);
      const rows = await db.rewardShopperPaymentEvent.findMany({ where: { bindingId: f.bindingId } });
      assert.equal(rows.length, 2); assert.equal(rows.find(row => row.kind === "REFUND").originalPaymentEventId, rows.find(row => row.kind === "PAYMENT").id);
      assert.ok(rows.every(row => row.recordedByUserId === f.user.id && row.shopperId === f.shopper.id));
      assert.equal(await db.rewardShopperPaymentReconciliation.count({ where: { bindingId: f.bindingId } }), 0);
      await receipt(db, f); const savings = await bridge(db, f, syntheticCoverage).inspect();
      assert.equal(savings.paymentEvidence, "UNAVAILABLE"); assert.equal(savings.currencies[0].subscriptionPaidMinor, null);
      assert.equal((await db.rewardShopperMembership.findUnique({ where: { id: f.membership.id } })).version, 1);
      f.env.RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED = "false";
      const calls = stripe.calls.length; assert.equal((await intake.importEvent(request)).code, "FEATURE_DISABLED");
      assert.equal(stripe.calls.length, calls);
    });
    await t.test("real shopper session plus exact reconciliation cutoff yields 15 paid, 25 saved, 10 benefit", async () => {
      const f = await fixture(db), p = payment(); await receipt(db, f); await receipt(db, f, "2026-11-29T11:40:00.000Z", 100);
      assert.equal((await f.ledger.append({ bindingId: f.bindingId, event: p })).ok, true); await reconcile(f, [p]);
      const result = await bridge(db, f, syntheticCoverage).inspect(); assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.checkedAt, THROUGH); assert.equal(result.currencies[0].couponSavingsMinor, 2500);
      assert.equal(result.currencies[0].subscriptionPaidMinor, 1500); assert.equal(result.currencies[0].netBenefitMinor, 1000);
      const incomplete = await bridge(db, f, async () => null).inspect(); assert.equal(incomplete.paymentEvidence, "UNAVAILABLE");
      assert.equal(incomplete.currencies[0].subscriptionPaidMinor, null); assert.equal(incomplete.currencies[0].couponSavingsMinor, 2600);
      const other = await fixture(db); assert.deepEqual((await bridge(db, other, syntheticCoverage).inspect()).currencies, []);
      const currentSession = await db.session.findUnique({ where: { id: f.operatorSession.id } });
      assert.equal(currentSession.lastSeenAt.toISOString(), BEFORE.toISOString());
    });
    await t.test("partial then full refunds invalidate old reconciliation and never invent zero", async () => {
      const f = await fixture(db), p = payment(); await receipt(db, f);
      const added = await f.ledger.append({ bindingId: f.bindingId, event: p }); await reconcile(f, [p]);
      const refund = { ...p, externalEventId: `refund:${randomUUID()}`, kind: "REFUND", amountMinor: 500,
        settledAt: "2026-11-29T11:25:00.000Z", originalPaymentEventId: added.eventId };
      assert.equal((await f.ledger.append({ bindingId: f.bindingId, event: refund })).ok, true);
      assert.equal((await bridge(db, f, syntheticCoverage).inspect()).paymentEvidence, "UNAVAILABLE");
      await reconcile(f, [p, refund]);
      assert.equal((await bridge(db, f, syntheticCoverage).inspect()).currencies[0].subscriptionPaidMinor, 1000);
      const rest = { ...refund, externalEventId: `refund:${randomUUID()}`, amountMinor: 1000 };
      assert.equal((await f.ledger.append({ bindingId: f.bindingId, event: rest })).ok, true); await reconcile(f, [p, refund, rest]);
      assert.equal((await bridge(db, f, syntheticCoverage).inspect()).currencies[0].subscriptionPaidMinor, 0);
    });
    await t.test("operator revocation committed while append waits denies without writing", async () => {
      const f = await fixture(db), held = latch(), release = latch();
      const revocation = db.$transaction(async tx => {
        await tx.session.update({ where: { id: f.operatorSession.id }, data: { revokedAt: NOW } }); held.resolve(); await release.promise;
      }, { timeout: 10000 });
      await held.promise;
      const append = f.ledger.append({ bindingId: f.bindingId, event: payment() });
      try { await waitForLock(db, "Session"); } finally { release.resolve(); }
      await revocation; const result = await append;
      assert.equal(result.ok, false); assert.equal(await db.rewardShopperPaymentEvent.count({ where: { bindingId: f.bindingId } }), 0);
    });
    await t.test("shopper membership revoked while a savings read waits denies private totals", async () => {
      const f = await fixture(db), held = latch(), release = latch();
      const revocation = db.$transaction(async tx => {
        await tx.rewardShopperMembership.update({ where: { id: f.membership.id }, data: { status: "SUSPENDED", revokedAt: NOW } });
        held.resolve(); await release.promise;
      }, { timeout: 10000 });
      await held.promise; const reading = bridge(db, f, syntheticCoverage).inspect();
      try { await waitForLock(db, "RewardShopperMembership"); } finally { release.resolve(); }
      await revocation; const result = await reading; assert.equal(result.ok, false); assert.equal(result.currencies, undefined);
    });
    await t.test("a refund waits behind a consistent savings read then invalidates its next read", async () => {
      const f = await fixture(db), p = payment(); await receipt(db, f);
      const added = await f.ledger.append({ bindingId: f.bindingId, event: p }); await reconcile(f, [p]);
      const held = latch(), release = latch();
      const reading = bridge(db, f, async (_tx, selected) => { held.resolve(); await release.promise; return { ...selected, complete: true }; }).inspect();
      await held.promise;
      const refund = f.ledger.append({ bindingId: f.bindingId, event: { ...p, externalEventId: `refund:${randomUUID()}`, kind: "REFUND",
        amountMinor: 500, settledAt: "2026-11-29T11:25:00.000Z", originalPaymentEventId: added.eventId } });
      try { await waitForLock(db, "RewardShopperBillingBinding"); } finally { release.resolve(); }
      const before = await reading; assert.equal(before.currencies[0].subscriptionPaidMinor, 1500);
      assert.equal((await refund).ok, true); assert.equal((await bridge(db, f, syntheticCoverage).inspect()).paymentEvidence, "UNAVAILABLE");
    });
  } finally { await db.$disconnect(); }
});
