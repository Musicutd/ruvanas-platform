import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { createShopperPaymentAccess } from "../lib/retail-rewards/shopper-payment-access.mjs";
import { hashShopperSessionToken } from "../lib/retail-rewards/shopper-access.mjs";
import { createShopperPaymentLedgerService } from "../lib/retail-rewards/shopper-payment-ledger-service.mjs";
import { createShopperStripeReconciliationService } from "../lib/retail-rewards/shopper-stripe-reconciliation-service.mjs";
import { historyFixture, HISTORY_ON, NOW } from "./fixtures/rewards-stripe-history-fixture.mjs";
import { openStripeDatabase } from "./fixtures/rewards-stripe-database-target.mjs";

const requested = process.env.RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST !== undefined || process.env.RUVANAS_REWARDS_CI_TEST !== undefined;
const HISTORY = "2026-01-01T00:00:00.000Z", THROUGH = "2026-11-29T11:30:00.000Z";
const BEFORE = new Date("2026-11-29T11:00:00.000Z"), END = new Date("2026-11-29T13:00:00.000Z");
async function fixture(db, verify, providerOptions) {
  const suffix = randomUUID().replaceAll("-", ""), provider = historyFixture(providerOptions);
  const env = { ...HISTORY_ON, SESSION_SECRET: "synthetic-local-reconciliation-secret-never-hosted" };
  const operatorToken = randomBytes(32).toString("hex"), shopperToken = randomBytes(32).toString("hex");
  const user = await db.user.create({ data: { email: `reconciliation-${suffix}@example.invalid`, passwordHash: "synthetic-no-login", role: "SUPER_ADMIN" } });
  const operatorSession = await db.session.create({ data: { userId: user.id,
    tokenHash: createHmac("sha256", env.SESSION_SECRET).update(operatorToken).digest("hex"),
    authMethod: "PASSWORD", createdAt: BEFORE, lastSeenAt: BEFORE, expiresAt: END } });
  const shopper = await db.rewardShopper.create({ data: { status: "ACTIVE", createdAt: new Date(HISTORY) } });
  const membership = await db.rewardShopperMembership.create({ data: { shopperId: shopper.id, status: "ACTIVE", startsAt: BEFORE, expiresAt: END } });
  const shopperSession = await db.rewardShopperSession.create({ data: { shopperId: shopper.id,
    tokenHash: hashShopperSessionToken(shopperToken, env.SESSION_SECRET), authVersion: 1, createdAt: BEFORE, expiresAt: END } });
  const access = createShopperPaymentAccess({ db, env, operatorToken, shopperToken, clock: () => provider.state.now });
  const ledger = createShopperPaymentLedgerService({ db, env, ...access, clock: () => provider.state.now });
  const customerId = `cus_${suffix}`;
  provider.values.customer.id = customerId; provider.values.subscription.customer = customerId;
  for (const key of ["invoices", "intents", "charges"]) for (const value of provider.values[key]) value.customer = customerId;
  provider.request.binding = { ...provider.request.binding, shopperId: shopper.id, customerId };
  provider.request.through = THROUGH;
  const binding = { shopperId: shopper.id, source: "STRIPE_TEST", externalAccountRef: `acct_One:${customerId}`, historyStartsAt: HISTORY };
  const bound = await ledger.bind(binding); assert.equal(bound.ok, true, JSON.stringify(bound));
  const f = { env, user, operatorSession, shopper, membership, shopperSession, access, ledger, provider, binding, bindingId: bound.bindingId };
  const service = overrides => createShopperStripeReconciliationService({ db, env, ...access,
    loadLocalFixture: verify, historyAdapter: provider.create(env),
    bindings: [{ bindingId: f.bindingId, stripe: provider.request.binding }], clock: () => provider.state.now, ...overrides });
  return { ...f, service, request: { bindingId: f.bindingId, through: THROUGH } };
}

async function receipt(db, f, at = "2026-11-29T11:20:00.000Z", discount = 3500) {
  const org = await db.organisation.create({ data: { name: "Synthetic reconciliation shop", slug: `reconciliation-${randomUUID()}` } });
  const location = await db.location.create({ data: { organisationId: org.id, name: "Synthetic location", slug: "fixture", status: "ACTIVE" } });
  const program = await db.rewardProgram.create({ data: { organisationId: org.id, status: "DISABLED" } });
  const terms = { schemaVersion: 1, title: "Synthetic reconciliation coupon", description: "Owned local integration only",
    category: "HOME", type: "PERCENT_OFF", percentBps: 3500, amountMinor: null, buyQuantity: null, getQuantity: null,
    currency: "EUR", minimumSpendMinor: 0, exclusions: "None", legalTerms: "Synthetic; no voucher value", combinable: false,
    startsAt: BEFORE.toISOString(), endsAt: END.toISOString(), timezone: "Europe/Malta", locationIds: [location.id],
    usage: "REUSABLE", totalLimit: 20, perShopperLimit: 2, perShopperDailyLimit: 2, pausedClaimsPolicy: "HONOUR_ISSUED" };
  const offer = await db.rewardOffer.create({ data: { organisationId: org.id, programId: program.id, draft: terms,
    createdByUserId: f.user.id, updatedByUserId: f.user.id } });
  await db.rewardOfferRevision.create({ data: { organisationId: org.id, offerId: offer.id, revision: 1, terms, actorUserId: f.user.id } });
  await db.rewardOfferUsagePolicy.create({ data: { offerId: offer.id, organisationId: org.id, timezone: "Europe/Malta" } });
  const claim = await db.rewardClaim.create({ data: { organisationId: org.id, offerId: offer.id, revision: 1, shopperId: f.shopper.id,
    shopperAuthVersion: 1, locationId: location.id, publicShopName: "Synthetic", publicShopSlug: "synthetic", createdAt: BEFORE, expiresAt: END } });
  return db.rewardRedemption.create({ data: { organisationId: org.id, offerId: offer.id, shopperId: f.shopper.id,
    locationId: location.id, claimId: claim.id, actorUserId: f.user.id, actorOrganisationMemberId: "synthetic-actor",
    idempotencyKeyHash: randomBytes(32).toString("hex"), requestHash: randomBytes(32).toString("hex"),
    eligibleSpendMinor: 10000, currency: "EUR", discountMinor: discount, occurredAt: new Date(at) } });
}

const latch = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function waitForSessionLock(db) {
  for (let n = 0; n < 150; n++) {
    const [row] = await db.$queryRaw`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
      WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE ${'%FROM "Session"%'}) AS blocked`;
    if (row.blocked) return; await new Promise(done => setTimeout(done, 10));
  }
  throw new Error("Expected reconciliation authority to wait for its session lock.");
}
const eventsFor = (db, f) => db.rewardShopperPaymentEvent.findMany({ where: { bindingId: f.bindingId }, orderBy: { externalEventId: "asc" } });
const markerCount = (db, f) => db.rewardShopperPaymentReconciliation.count({ where: { bindingId: f.bindingId } });
async function assertEmpty(db, f) {
  assert.equal((await eventsFor(db, f)).length, 0); assert.equal(await markerCount(db, f), 0);
  assert.equal((await db.rewardShopperBillingBinding.findUnique({ where: { id: f.bindingId } })).ledgerVersion, 0);
}

test("PostgreSQL16 atomic Stripe history rehearsal and exact-cutoff savings", {
  skip: !requested && "Requires the owned local or CI Stripe reconciliation fixture."
}, async t => {
  const { db, verify } = await openStripeDatabase(process.env);
  try {
    await t.test("two payments plus refund reconcile atomically, replay, and preserve membership", async () => {
      const f = await fixture(db, verify), service = f.service();
      await receipt(db, f); await receipt(db, f, "2026-11-29T11:40:00.000Z", 100);
      const beforeMembership = await db.rewardShopperMembership.findUnique({ where: { id: f.membership.id } });
      const result = await service.reconcile(f.request); assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.coverage, "TEST_REHEARSAL_COMPLETE"); assert.equal(result.recordedEvents, 3); assert.equal(result.ledgerVersion, 3);
      const rows = await eventsFor(db, f); assert.equal(rows.length, 3); assert.equal(await markerCount(db, f), 1);
      const payment = rows.find(row => row.externalEventId === "payment:ch_One"), refund = rows.find(row => row.kind === "REFUND");
      assert.equal(refund.originalPaymentEventId, payment.id);
      assert.equal(rows.filter(row => row.kind === "PAYMENT").reduce((sum, row) => sum + row.amountMinor, 0), 3000);
      assert.equal(refund.amountMinor, 500); assert.ok(rows.every(row => row.shopperId === f.shopper.id && row.recordedByUserId === f.user.id));
      const savedRows = structuredClone(rows), replay = await service.reconcile(f.request);
      assert.equal(replay.ok, true, JSON.stringify(replay)); assert.equal(replay.recordedEvents, 0); assert.equal(replay.replayedEvents, 3);
      assert.equal(replay.reconciliationReplayed, true); assert.deepEqual(await eventsFor(db, f), savedRows); assert.equal(await markerCount(db, f), 1);
      const savings = await service.inspectSavings(); assert.equal(savings.ok, true, JSON.stringify(savings));
      assert.equal(savings.paymentEvidence, "TEST_REHEARSAL_COMPLETE"); assert.equal(savings.checkedAt, THROUGH);
      assert.equal(savings.currencies[0].subscriptionPaidMinor, 2500); assert.equal(savings.currencies[0].couponSavingsMinor, 3500);
      assert.equal(savings.currencies[0].netBenefitMinor, 1000);
      assert.deepEqual(await db.rewardShopperMembership.findUnique({ where: { id: f.membership.id } }), beforeMembership);
      assert.equal((await db.session.findUnique({ where: { id: f.operatorSession.id } })).lastSeenAt.toISOString(), BEFORE.toISOString());
      const reopened = await f.service().inspectSavings(); assert.equal(reopened.paymentEvidence, "UNAVAILABLE");
      assert.equal(reopened.currencies[0].subscriptionPaidMinor, null); assert.equal(reopened.currencies[0].couponSavingsMinor, 3600);
    });
    await t.test("one 15 euro payment and 25 euro savings produce the 10 euro example", async () => {
      const f = await fixture(db, verify, { secondPayment: false, refund: false }), service = f.service();
      await receipt(db, f, undefined, 2500); assert.equal((await service.reconcile(f.request)).ok, true);
      const result = await service.inspectSavings(); assert.equal(result.paymentEvidence, "TEST_REHEARSAL_COMPLETE");
      assert.equal(result.currencies[0].subscriptionPaidMinor, 1500); assert.equal(result.currencies[0].couponSavingsMinor, 2500);
      assert.equal(result.currencies[0].netBenefitMinor, 1000);
    });
    await t.test("invalidated fixture lease removes paid and net totals without inventing zero", async () => {
      const f = await fixture(db, verify), service = f.service(); await receipt(db, f);
      assert.equal((await service.reconcile(f.request)).ok, true); f.provider.state.generation = "2";
      const result = await service.inspectSavings(); assert.equal(result.ok, true); assert.equal(result.paymentEvidence, "UNAVAILABLE");
      assert.equal(result.currencies[0].subscriptionPaidMinor, null); assert.equal(result.currencies[0].netBenefitMinor, null);
      assert.equal(await markerCount(db, f), 1);
    });
    await t.test("an additional ledger event invalidates completeness and prevents narrower reconciliation", async () => {
      const f = await fixture(db, verify), service = f.service(); await receipt(db, f);
      assert.equal((await service.reconcile(f.request)).ok, true);
      const extra = await f.ledger.append({ bindingId: f.bindingId, event: { externalEventId: "payment:ch_Unexpected", paymentRef: "ch_Unexpected",
        kind: "PAYMENT", currency: "EUR", amountMinor: 100, settledAt: "2026-11-29T11:10:00.000Z", originalPaymentEventId: null } });
      assert.equal(extra.ok, true); assert.equal((await service.inspectSavings()).paymentEvidence, "UNAVAILABLE");
      assert.equal((await service.reconcile(f.request)).ok, false); assert.equal((await eventsFor(db, f)).length, 4);
      assert.equal(await markerCount(db, f), 1);
    });
    await t.test("lease revocation after database appends rolls back events, marker and trigger version", async () => {
      const f = await fixture(db, verify); let revokedAfterWrites = false;
      const service = f.service({ loadLocalFixture: async client => {
        const identity = await verify(client);
        if (client !== db && await client.rewardShopperPaymentEvent.count({ where: { bindingId: f.bindingId } }) > 0) {
          revokedAfterWrites = true; f.provider.state.generation = "2";
        }
        return identity;
      } });
      const result = await service.reconcile(f.request); assert.equal(result.ok, false); assert.equal(revokedAfterWrites, true);
      await assertEmpty(db, f);
    });
    await t.test("authority lost at final transaction guard rolls back the complete batch", async () => {
      const f = await fixture(db, verify); let revokedAfterWrites = false;
      const service = f.service({ loadOperator: async client => {
        if (client !== db && await client.rewardShopperPaymentEvent.count({ where: { bindingId: f.bindingId } }) > 0) {
          revokedAfterWrites = true;
          await client.session.update({ where: { id: f.operatorSession.id }, data: { revokedAt: NOW } });
        }
        return f.access.loadOperator(client);
      } });
      const result = await service.reconcile(f.request); assert.equal(result.ok, false); assert.equal(revokedAfterWrites, true);
      await assertEmpty(db, f); assert.equal((await db.session.findUnique({ where: { id: f.operatorSession.id } })).revokedAt, null);
    });
    await t.test("concurrent committed operator revocation blocks the waiting rehearsal", async () => {
      const f = await fixture(db, verify), held = latch(), release = latch(); let changing;
      const service = f.service({ historyAdapter: { auditHistory: async input => {
        const result = await f.provider.create(f.env).auditHistory(input);
        changing = db.$transaction(async tx => {
          await tx.session.update({ where: { id: f.operatorSession.id }, data: { revokedAt: NOW } });
          held.resolve(); await release.promise;
        }, { timeout: 10000 });
        await held.promise; return result;
      } } });
      const checking = service.reconcile(f.request);
      try { await held.promise; await waitForSessionLock(db); } finally { release.resolve(); }
      await changing; const result = await checking; assert.equal(result.ok, false); await assertEmpty(db, f);
    });
    await t.test("conflicting second payment rolls back earlier new rows and preserves prior audit", async () => {
      const f = await fixture(db, verify), service = f.service();
      const prior = await f.ledger.append({ bindingId: f.bindingId, event: { externalEventId: "payment:ch_Two", paymentRef: "ch_Two",
        kind: "PAYMENT", currency: "EUR", amountMinor: 1499, settledAt: "2026-11-25T12:00:00.000Z", originalPaymentEventId: null } });
      assert.equal(prior.ok, true); const before = await eventsFor(db, f);
      assert.equal((await service.reconcile(f.request)).ok, false); assert.deepEqual(await eventsFor(db, f), before);
      assert.equal(await markerCount(db, f), 0);
      assert.equal((await db.rewardShopperBillingBinding.findUnique({ where: { id: f.bindingId } })).ledgerVersion, 1);
    });
  } finally { await db.$disconnect(); }
});
