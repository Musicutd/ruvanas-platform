import test from "node:test";
import assert from "node:assert/strict";
import { createShopperStripeReconciliationService } from "../lib/retail-rewards/shopper-stripe-reconciliation-service.mjs";
import { createShopperPaymentLedgerService } from "../lib/retail-rewards/shopper-payment-ledger-service.mjs";
import { paymentHistoryDigest } from "../lib/retail-rewards/shopper-payment-ledger-contracts.mjs";
import { safeShopperSavingsSnapshot } from "../lib/retail-rewards/shopper-savings-contracts.mjs";
import { historyFixture } from "./fixtures/rewards-stripe-history-fixture.mjs";

const NOW = new Date("2026-11-29T12:00:00.000Z");
const THROUGH = "2026-11-29T11:59:00.000Z";
const ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED: "true" };
const ACTOR = { ok: true, userId: "admin-one", sessionId: "admin-session", role: "SUPER_ADMIN" };
const SHOPPER = { ok: true, shopperId: "shopper-one", sessionId: "shopper-session", membershipId: "membership-one" };
const STRIPE = { shopperId: SHOPPER.shopperId, stripeAccountId: "acct_Test", customerId: "cus_One",
  subscriptionId: "sub_One", priceId: "price_One", productId: "prod_One", historyStartsAt: "2026-01-01T00:00:00.000Z" };
const LOCAL = { scope: "LOCAL_ISOLATED_TEST_DATABASE", fixtureId: "fixture-one", databaseIdentity: "loopback-pg16-owned-one" };
const REQUEST = { bindingId: "binding-one", through: THROUGH };
const events = () => [
  { externalEventId: "payment:ch_One", paymentRef: "ch_One", kind: "PAYMENT", currency: "EUR", amountMinor: 1500,
    settledAt: "2026-11-20T12:00:00.000Z", originalPaymentExternalEventId: null },
  { externalEventId: "payment:ch_Two", paymentRef: "ch_Two", kind: "PAYMENT", currency: "EUR", amountMinor: 1000,
    settledAt: "2026-11-21T12:00:00.000Z", originalPaymentExternalEventId: null },
  { externalEventId: "refund:re_One", paymentRef: "ch_One", kind: "REFUND", currency: "EUR", amountMinor: 500,
    settledAt: "2026-11-25T12:00:00.000Z", originalPaymentExternalEventId: "payment:ch_One" }
];
function snapshot(input = events()) {
  return { scope: "LOCAL_TEST_REHEARSAL", events: input, manifest: { source: "STRIPE_TEST", externalAccountRef: "acct_Test:cus_One",
    historyStartsAt: STRIPE.historyStartsAt, through: THROUGH, sourceEventCount: input.length,
    sourceDigest: paymentHistoryDigest(input.map(({ originalPaymentExternalEventId, ...row }) => ({ ...row,
      originalPaymentEventId: originalPaymentExternalEventId === null ? null : "original-payment" }))) } };
}
function database(options = {}) {
  let state = { binding: { id: REQUEST.bindingId, shopperId: SHOPPER.shopperId, source: "STRIPE_TEST",
    externalAccountRef: "acct_Test:cus_One", historyStartsAt: new Date(STRIPE.historyStartsAt), ledgerVersion: 0,
    createdAt: new Date(STRIPE.historyStartsAt), recordedByUserId: ACTOR.userId }, events: [], markers: [] };
  const calls = [], env = { ...ON };
  let commits = 0, rollbacks = 0;
  const h = { calls, env, get state() { return state; }, get commits() { return commits; }, get rollbacks() { return rollbacks; } };
  function client(transaction) { return {
    $queryRaw: async (parts, value) => { calls.push({ type: "lock", transaction, sql: parts.join("?") });
      return value === state.binding.id || value === state.binding.shopperId ? [{ id: state.binding.id }] : []; },
    rewardShopperBillingBinding: { findUnique: async query => {
      calls.push({ type: "binding", transaction }); options.onBinding?.(h, query, transaction);
      return query.where.id === state.binding.id || query.where.shopperId === state.binding.shopperId ? structuredClone(state.binding) : null;
    } },
    rewardShopper: { findUnique: async () => ({ createdAt: new Date(STRIPE.historyStartsAt) }) },
    rewardShopperPaymentEvent: {
      findMany: async () => { calls.push({ type: "events", transaction }); return structuredClone(state.events); },
      create: async ({ data }) => {
        calls.push({ type: "append", transaction }); options.onAppend?.(h, data);
        const row = { id: `event-${state.events.length + 1}`, ...structuredClone(data) };
        state.events.push(row); state.binding.ledgerVersion++;
        return { id: row.id };
      }
    },
    rewardShopperPaymentReconciliation: {
      findFirst: async ({ where }) => {
        calls.push({ type: "marker", transaction });
        const cutoff = where.through?.lte || where.through;
        const rows = state.markers.filter(row => row.bindingId === where.bindingId && row.ledgerVersion === where.ledgerVersion &&
          (where.through?.lte ? row.through <= cutoff : +row.through === +cutoff));
        return structuredClone(rows.sort((a,b) => +b.through - +a.through)[0] || null);
      },
      create: async ({ data }) => {
        calls.push({ type: "reconcile", transaction }); options.onReconcile?.(h, data);
        const row = { id: `marker-${state.markers.length + 1}`, ...structuredClone(data) }; state.markers.push(row); return { id: row.id };
      }
    },
    rewardRedemption: { findMany: async ({ where }) => {
      calls.push({ type: "receipts", transaction, where }); options.onReceipts?.(h);
      return [{ id: "receipt-one", organisationId: "shop-one", offerId: "offer-one", shopperId: SHOPPER.shopperId,
        locationId: "location-one", claimId: "claim-one", currency: "EUR", discountMinor: 3000,
        occurredAt: new Date("2026-11-26T10:00:00.000Z"), reversal: null,
        claim: { id: "claim-one", organisationId: "shop-one", offerId: "offer-one", shopperId: SHOPPER.shopperId, locationId: "location-one" } }]
        .filter(row => row.shopperId === where.shopperId && row.occurredAt <= where.occurredAt.lte);
    } }
  }; }
  const db = { ...client(false), $transaction: async (operation, configuration) => {
    assert.deepEqual(configuration, { isolationLevel: "Serializable" });
    const before = structuredClone(state); calls.push({ type: "transaction" });
    try { const result = await operation(client(true)); commits++; return result; }
    catch (error) { state = before; rollbacks++; throw error; }
  } };
  return { ...h, db, get state() { return state; }, get commits() { return commits; }, get rollbacks() { return rollbacks; } };
}

test("all default-off policies stop reconciliation and optional savings before any dependency", async () => {
  const fail = () => assert.fail("Disabled service touched dependency");
  for (const env of [{}, ...Object.keys(ON).map(key => ({ ...ON, [key]: "false" }))]) {
    const service = createShopperStripeReconciliationService({ db: new Proxy({}, { get: fail }), env,
      loadLocalFixture: fail, loadOperator: fail, loadShopper: fail, historyAdapter: new Proxy({}, { get: fail }), clock: fail });
    assert.equal((await service.reconcile(REQUEST)).code, "FEATURE_DISABLED");
    assert.equal((await service.inspectSavings()).code, "FEATURE_DISABLED");
  }
});

test("caller cannot submit proof, manifest, money, account or source as reconciliation authority", async () => {
  for (const patch of [{ complete: true }, { evidence: {} }, { manifest: snapshot().manifest }, { shopperId: "other" },
    { amountMinor: 0 }, { source: "STRIPE_TEST" }, { binding: STRIPE }]) {
    const service = createShopperStripeReconciliationService({ env: ON, loadLocalFixture: () => assert.fail("Invalid input reached fixture") });
    assert.equal((await service.reconcile({ ...REQUEST, ...patch })).code, "INVALID_REQUEST");
  }
});

test("owned local database guard is mandatory and a JSON-shaped completeness result cannot mint evidence", async () => {
  for (const guard of [undefined, async () => true, async () => ({ ...LOCAL, scope: "HOSTED_DATABASE" })]) {
    const service = createShopperStripeReconciliationService({ env: ON, loadLocalFixture: guard,
      loadOperator: () => assert.fail("Invalid fixture reached authority"), historyAdapter: { auditHistory: () => assert.fail("Provider reached") },
      bindings: [{ bindingId: REQUEST.bindingId, stripe: STRIPE }] });
    assert.equal((await service.reconcile(REQUEST)).code, "FORBIDDEN");
  }
  const h = database();
  const service = createShopperStripeReconciliationService({ db: h.db, env: h.env, clock: () => NOW,
    loadLocalFixture: async () => LOCAL, loadOperator: async () => ACTOR, bindings: [{ bindingId: REQUEST.bindingId, stripe: STRIPE }],
    historyAdapter: { auditHistory: async () => ({ ok: true, coverage: "TEST_REHEARSAL_COMPLETE", evidence: { complete: true, ...snapshot() } }) } });
  assert.equal((await service.reconcile(REQUEST)).code, "UNAVAILABLE");
  assert.equal(h.commits, 0); assert.equal(h.state.events.length, 0);
});

test("atomic rehearsal batch is unavailable without the trusted local-proof callback", async () => {
  const service = createShopperPaymentLedgerService({ env: ON, loadOperator: () => assert.fail("Missing local context reached authority") });
  assert.equal((await service.reconcileRehearsalHistory({ bindingId: REQUEST.bindingId })).code, "FORBIDDEN");
});

test("atomic history appends linked payment/refund evidence and replays without duplicate rows", async () => {
  const h = database(); let proofReads = 0;
  const service = createShopperPaymentLedgerService({ db: h.db, env: h.env, clock: () => NOW, loadOperator: async () => ACTOR,
    loadRehearsalSnapshot: async () => { proofReads++; return snapshot(); } });
  const one = await service.reconcileRehearsalHistory({ bindingId: REQUEST.bindingId });
  assert.equal(one.ok, true); assert.equal(one.recordedEvents, 3); assert.equal(one.replayedEvents, 0);
  assert.equal(h.commits, 1); assert.equal(proofReads, 2); assert.equal(h.state.markers.length, 1);
  assert.equal(h.state.events[2].originalPaymentEventId, h.state.events[0].id);
  const before = structuredClone(h.state), two = await service.reconcileRehearsalHistory({ bindingId: REQUEST.bindingId });
  assert.equal(two.ok, true); assert.equal(two.recordedEvents, 0); assert.equal(two.replayedEvents, 3); assert.equal(two.replayed, true);
  assert.deepEqual(h.state, before);
});

test("missing, duplicate, foreign refund links and mismatched manifests produce no partial writes", async () => {
  const candidates = [() => { const s = snapshot(); s.manifest.sourceDigest = "a".repeat(64); return s; },
    () => { const rows = events(); rows[2].originalPaymentExternalEventId = "foreign-payment"; return snapshot(rows); },
    () => { const rows = events(); rows[2].amountMinor = 1501; return snapshot(rows); },
    () => { const rows = events(); rows[2].paymentRef = "ch_Foreign"; return snapshot(rows); },
    () => { const s = snapshot(); s.events.push(s.events[0]); return s; },
    () => { const s = snapshot(); s.manifest.externalAccountRef = "acct_Other:cus_One"; return s; }];
  for (const candidate of candidates) {
    const h = database(), service = createShopperPaymentLedgerService({ db: h.db, env: h.env, clock: () => NOW,
      loadOperator: async () => ACTOR, loadRehearsalSnapshot: async () => candidate() });
    assert.equal((await service.reconcileRehearsalHistory({ bindingId: REQUEST.bindingId })).ok, false);
    assert.equal(h.state.events.length, 0); assert.equal(h.state.markers.length, 0); assert.equal(h.commits, 0);
  }
});

test("lease/snapshot invalidation after writes rolls back events and marker together", async () => {
  for (const alter of [() => null, () => snapshot(events().slice(0,2))]) {
    const h = database(); let calls = 0;
    const service = createShopperPaymentLedgerService({ db: h.db, env: h.env, clock: () => NOW, loadOperator: async () => ACTOR,
      loadRehearsalSnapshot: async () => ++calls === 1 ? snapshot() : alter() });
    assert.equal((await service.reconcileRehearsalHistory({ bindingId: REQUEST.bindingId })).ok, false);
    assert.equal(h.state.events.length, 0); assert.equal(h.state.markers.length, 0); assert.equal(h.rollbacks, 1);
  }
});

test("a provider snapshot omitting an existing immutable event cannot reconcile or delete it", async () => {
  const h = database(); let rows = events();
  const service = createShopperPaymentLedgerService({ db: h.db, env: h.env, clock: () => NOW, loadOperator: async () => ACTOR,
    loadRehearsalSnapshot: async () => snapshot(rows) });
  assert.equal((await service.reconcileRehearsalHistory({ bindingId: REQUEST.bindingId })).ok, true);
  const before = structuredClone(h.state); rows = rows.slice(0,2);
  assert.equal((await service.reconcileRehearsalHistory({ bindingId: REQUEST.bindingId })).code, "CONFLICT");
  assert.deepEqual(h.state, before);
});

function connected(options = {}) {
  const provider = historyFixture(options.provider), h = database(options.database);
  h.state.binding.externalAccountRef = `${provider.request.binding.stripeAccountId}:${provider.request.binding.customerId}`;
  let local = { ...LOCAL }, actor = { ...ACTOR }, shopper = { ...SHOPPER }, operatorReads = 0;
  const adapter = provider.create(h.env);
  const api = { ...h, provider, request: { bindingId: REQUEST.bindingId, through: THROUGH },
    get local() { return local; }, set local(value) { local = value; }, get actor() { return actor; }, set actor(value) { actor = value; },
    get shopper() { return shopper; }, set shopper(value) { shopper = value; },
    get state() { return h.state; }, get commits() { return h.commits; }, get rollbacks() { return h.rollbacks; } };
  const make = () => createShopperStripeReconciliationService({ db: h.db, env: h.env, clock: () => provider.state.now,
    bindings: [{ bindingId: REQUEST.bindingId, stripe: provider.request.binding }],
    loadLocalFixture: async client => { options.onFixture?.(api, client !== h.db); return local; },
    loadOperator: async client => { options.onOperator?.(api, client !== h.db, ++operatorReads); return actor; },
    loadShopper: async client => { options.onShopper?.(api, client !== h.db); return shopper; },
    historyAdapter: { auditHistory: async input => {
      const result = await adapter.auditHistory(input); options.onAudit?.(api, result); return result;
    } } });
  api.service = make(); api.newService = make; return api;
}

test("opaque owned-fixture history reaches the ledger and same-cutoff savings as test evidence only", async () => {
  const h = connected(), first = await h.service.reconcile(h.request);
  assert.equal(first.ok, true); assert.equal(first.coverage, "TEST_REHEARSAL_COMPLETE");
  assert.equal(first.recordedEvents, 3); assert.equal(first.ledgerVersion, 3); assert.equal(first.reconciliationCreated, true);
  assert.equal(h.commits, 1); assert.equal(h.state.markers.length, 1);
  const before = structuredClone(h.state), replay = await h.service.reconcile(h.request);
  assert.equal(replay.ok, true); assert.equal(replay.recordedEvents, 0); assert.equal(replay.replayedEvents, 3);
  assert.equal(replay.reconciliationReplayed, true); assert.deepEqual(h.state, before);
  const savings = await h.service.inspectSavings();
  assert.equal(savings.ok, true); assert.equal(savings.checkedAt, THROUGH); assert.equal(savings.scope, "LOCAL_TEST_REHEARSAL");
  assert.equal(savings.paymentEvidence, "TEST_REHEARSAL_COMPLETE");
  assert.deepEqual(savings.currencies, [{ currency: "EUR", couponSavingsMinor: 3000, valuedRedemptions: 1, unvaluedRedemptions: 0,
    subscriptionPaidMinor: 2500, netBenefitMinor: 500 }]);
  assert.equal(safeShopperSavingsSnapshot(savings), null);
  assert.equal(JSON.stringify(savings).includes("VERIFIED_COMPLETE"), false);
  assert.equal(h.calls.findLast(call => call.type === "receipts").where.occurredAt.lte.toISOString(), THROUGH);
});

test("general audits cannot reconcile and durable ledger markers alone cannot recover coverage", async () => {
  const general = connected({ provider: { rehearsal: false } });
  assert.equal((await general.service.reconcile(general.request)).ok, false);
  assert.equal(general.state.events.length, 0); assert.equal(general.commits, 0);
  const h = connected(); assert.equal((await h.service.reconcile(h.request)).ok, true);
  const savings = await h.newService().inspectSavings();
  assert.equal(savings.paymentEvidence, "UNAVAILABLE"); assert.equal(savings.checkedAt, NOW.toISOString());
  assert.equal(savings.currencies[0].subscriptionPaidMinor, null); assert.equal(savings.currencies[0].netBenefitMinor, null);
});

test("foreign database fixture identity, changed authority and revoked history flag abort before commit", async () => {
  const cases = [h => { h.local = { ...LOCAL, fixtureId: "foreign-fixture" }; },
    h => { h.actor = { ...ACTOR, sessionId: "replacement" }; },
    h => { h.env.RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED = "false"; },
    h => { h.provider.state.writesStopped = false; }, h => { h.provider.state.generation = "2"; }];
  for (const change of cases) {
    const h = connected({ onAudit: change }), result = await h.service.reconcile(h.request);
    assert.equal(result.ok, false); assert.equal(h.state.events.length, 0); assert.equal(h.state.markers.length, 0);
  }
});

test("capability revocation, fixture changes and authority changes during transaction roll back all writes", async () => {
  for (const change of [h => { h.provider.state.generation = "2"; },
    h => { h.env.RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED = "false"; },
    h => { h.local = { ...LOCAL, databaseIdentity: "another-database" }; },
    h => { h.actor = { ...ACTOR, sessionId: "replacement" }; }]) {
    let connectedFixture;
    const h = connected({ database: { onReconcile() { change(connectedFixture); } } }); connectedFixture = h;
    const result = await h.service.reconcile(h.request);
    assert.equal(result.ok, false); assert.equal(h.state.events.length, 0); assert.equal(h.state.markers.length, 0);
    assert.equal(h.rollbacks, 1);
  }
});

test("expired or reopened fixture proof gives current coupon-only totals rather than a misleading zero", async () => {
  for (const change of [h => { h.provider.state.generation = "2"; }, h => { h.provider.state.writesStopped = false; },
    h => { h.provider.state.now = new Date(+NOW + 30001); }]) {
    const h = connected(); assert.equal((await h.service.reconcile(h.request)).ok, true); change(h);
    const result = await h.service.inspectSavings();
    assert.equal(result.ok, true); assert.equal(result.paymentEvidence, "UNAVAILABLE");
    assert.equal(result.checkedAt, h.provider.state.now.toISOString());
    assert.equal(result.currencies[0].subscriptionPaidMinor, null); assert.equal(result.currencies[0].netBenefitMinor, null);
  }
});

test("lease revocation during the final operator authority await rolls back reconciliation", async () => {
  let transactionReads = 0;
  const h = connected({ onOperator(api, transaction) {
    if (transaction && ++transactionReads === 2) api.provider.state.generation = "2";
  } });
  const result = await h.service.reconcile(h.request);
  assert.equal(result.ok, false); assert.equal(h.state.events.length, 0); assert.equal(h.state.markers.length, 0);
  assert.equal(h.rollbacks, 1);
});

test("lease or history-policy revocation after receipts cannot leak a paid/net projection", async () => {
  for (const change of [h => { h.provider.state.generation = "2"; },
    h => { h.env.RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED = "false"; }]) {
    let linked;
    const h = connected({ database: { onReceipts() { change(linked); } } }); linked = h;
    assert.equal((await h.service.reconcile(h.request)).ok, true);
    const result = await h.service.inspectSavings(); assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result, "currencies"), false);
  }
});

test("another shopper's session cannot reuse the bound fixture payment history", async () => {
  const h = connected(); assert.equal((await h.service.reconcile(h.request)).ok, true);
  h.shopper = { ...SHOPPER, shopperId: "foreign-shopper" };
  const result = await h.service.inspectSavings(); assert.equal(result.ok, true);
  assert.equal(result.paymentEvidence, "UNAVAILABLE"); assert.deepEqual(result.currencies, []);
});
