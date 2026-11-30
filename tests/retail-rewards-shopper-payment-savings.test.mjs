import test from "node:test";
import assert from "node:assert/strict";
import { createShopperPaymentSavingsService } from "../lib/retail-rewards/shopper-payment-savings-service.mjs";
import { paymentEventDigest, paymentHistoryDigest } from "../lib/retail-rewards/shopper-payment-ledger-contracts.mjs";

const HISTORY = "2026-01-01T00:00:00.000Z", PAID = "2026-11-01T10:00:00.000Z";
const THROUGH = "2026-11-29T17:00:00.000Z", NOW = "2026-11-29T18:00:00.000Z";
const ACCESS = { ok: true, shopperId: "shopper-one", sessionId: "session-one", membershipId: "membership-one" };
const ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true" };
function event(patch = {}) {
  const value = { externalEventId: "stripe-payment-one", paymentRef: "payment-one", kind: "PAYMENT", currency: "EUR",
    amountMinor: 1500, settledAt: PAID, originalPaymentEventId: null, ...patch };
  return { ...value, id: value.externalEventId, bindingId: "binding-one", shopperId: ACCESS.shopperId,
    settledAt: new Date(value.settledAt), payloadDigest: paymentEventDigest(value), createdAt: new Date(THROUGH), recordedByUserId: "operator-one" };
}
const eventInput = row => ({ externalEventId: row.externalEventId, paymentRef: row.paymentRef, kind: row.kind,
  currency: row.currency, amountMinor: row.amountMinor, settledAt: row.settledAt.toISOString(), originalPaymentEventId: row.originalPaymentEventId });
function receipt(patch = {}) {
  return { id: "receipt-one", organisationId: "merchant-one", offerId: "offer-one", shopperId: ACCESS.shopperId,
    locationId: "location-one", claimId: "claim-one", currency: "EUR", discountMinor: 2500, occurredAt: new Date(PAID), reversal: null,
    claim: { id: "claim-one", organisationId: "merchant-one", offerId: "offer-one", shopperId: ACCESS.shopperId, locationId: "location-one" }, ...patch };
}
function fixture(options = {}) {
  const env = { ...ON, ...options.env }, calls = [], events = options.events || [event()];
  const binding = { id: "binding-one", shopperId: ACCESS.shopperId, source: "STRIPE_TEST", externalAccountRef: "cus_test_one",
    historyStartsAt: new Date(HISTORY), ledgerVersion: events.length };
  const marker = { id: "reconciliation-one", bindingId: binding.id, shopperId: ACCESS.shopperId, ledgerVersion: binding.ledgerVersion,
    through: new Date(THROUGH), sourceEventCount: events.filter(row => row.settledAt <= new Date(THROUGH)).length,
    sourceDigest: paymentHistoryDigest(events.filter(row => row.settledAt <= new Date(THROUGH)).map(eventInput)), createdAt: new Date(THROUGH) };
  const state = { binding, marker, events, receipts: options.receipts || [receipt(), receipt({ id: "receipt-late", discountMinor: 9900, occurredAt: new Date("2026-11-29T17:30:00.000Z") })] };
  let authCalls = 0, transactions = 0, proofCalls = 0;
  const tx = {
    $queryRaw: async (sql, shopperId) => { calls.push(["binding-lock", sql.join("?"), shopperId]); return state.binding ? [{ id: state.binding.id }] : []; },
    rewardShopperBillingBinding: { findUnique: async query => { calls.push(["binding", query]); return state.binding && { ...state.binding }; } },
    rewardShopperPaymentReconciliation: { findFirst: async query => {
      calls.push(["marker", query]);
      if (!state.marker || state.marker.ledgerVersion !== query.where.ledgerVersion) return null;
      return { ...state.marker };
    } },
    rewardShopper: { findUnique: async query => { calls.push(["shopper", query]); return { createdAt: new Date(HISTORY) }; } },
    rewardShopperPaymentEvent: { findMany: async query => { calls.push(["events", query]); return state.events.map(row => ({ ...row })); } },
    rewardRedemption: { findMany: async query => { calls.push(["receipts", query]);
      if (options.onReceipts) options.onReceipts(state, env);
      return state.receipts.filter(row => row.occurredAt <= query.where.occurredAt.lte);
    } }
  };
  const db = { $transaction: async (operation, transactionOptions) => {
    assert.deepEqual(transactionOptions, { isolationLevel: "Serializable" }); transactions++;
    if (options.onTransaction) await options.onTransaction(state, env);
    return operation(tx);
  } };
  const service = createShopperPaymentSavingsService({ db, env, clock: options.clock || (() => new Date(NOW)),
    loadShopper: async client => {
      assert.ok(client === db || client === tx); authCalls++;
      calls.push(["auth", client === tx ? "transaction" : "root"]);
      return options.access ? options.access({ state, env, authCalls, client, db, tx }) : ACCESS;
    },
    loadVerifiedCoverage: options.noReader ? undefined : async (client, selected) => {
      assert.equal(client, tx); assert.equal(Object.isFrozen(selected), true); assert.equal(Object.hasOwn(selected, "complete"), false);
      proofCalls++; calls.push(["proof", selected]);
      return options.proof ? options.proof({ state, env, selected, proofCalls }) : { ...selected, complete: true };
    }
  });
  return { service, state, env, calls, counts: () => ({ authCalls, transactions, proofCalls }) };
}

test("optional bridge reads the real ledger and receipts in one transaction at the same exact verified cutoff", async () => {
  const h = fixture(), value = await h.service.inspect({ shopperId: "ignored-foreign-shopper" });
  assert.equal(value.ok, true); assert.equal(value.checkedAt, THROUGH); assert.equal(value.period.through, THROUGH);
  assert.equal(value.paymentEvidence, "VERIFIED_COMPLETE");
  assert.deepEqual(value.currencies, [{ currency: "EUR", couponSavingsMinor: 2500, valuedRedemptions: 1, unvaluedRedemptions: 0,
    subscriptionPaidMinor: 1500, netBenefitMinor: 1000 }]);
  assert.equal(h.counts().transactions, 1); assert.equal(h.counts().proofCalls, 1);
  assert.equal(h.calls.filter(([kind]) => kind === "events").length, 1);
  const queries = h.calls.filter(([kind]) => kind === "receipts"); assert.equal(queries.length, 1);
  assert.deepEqual(queries[0][1].where, { shopperId: ACCESS.shopperId, occurredAt: { lte: new Date(THROUGH) } });
  assert.match(h.calls.find(([kind]) => kind === "binding-lock")[1], /FOR SHARE/);
  for (const id of [ACCESS.shopperId, ACCESS.sessionId, "binding-one", "cus_test_one", "stripe-payment-one", "merchant-one"])
    assert.equal(JSON.stringify(value).includes(id), false);
});

test("disabled parent or independent ledger policy avoids all authority, database and proof reads", async () => {
  for (const key of ["RUVANAS_RETAIL_REWARDS_ENABLED", "RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED"]) {
    const off = fixture({ env: { [key]: "false" } });
    assert.equal((await off.service.inspect()).code, "FEATURE_DISABLED");
    assert.deepEqual(off.counts(), { authCalls: 0, transactions: 0, proofCalls: 0 }); assert.deepEqual(off.calls, []);
  }
});

test("missing binding, marker, reader and incomplete proof never become zero paid or an old cutoff", async () => {
  for (const options of [
    { onTransaction: state => { state.binding = null; } }, { onTransaction: state => { state.marker = null; } },
    { noReader: true }, { proof: () => null }, { proof: ({ selected }) => ({ ...selected, complete: false }) },
    { proof: ({ selected }) => ({ ...selected, complete: true, callerSupplied: true }) },
    { proof: () => { throw new Error("provider-secret-failure"); } }
  ]) {
    const h = fixture(options), result = await h.service.inspect();
    assert.equal(result.ok, true); assert.equal(result.paymentEvidence, "UNAVAILABLE"); assert.equal(result.checkedAt, NOW);
    assert.equal(result.currencies[0].subscriptionPaidMinor, null); assert.equal(result.currencies[0].netBenefitMinor, null);
    assert.equal(result.currencies[0].couponSavingsMinor, 12400);
    assert.equal(h.calls.some(([kind]) => kind === "events"), false);
  }
});

test("foreign account, shopper, source, version, cutoff and digest proof are ignored instead of trusted", async () => {
  for (const patch of [{ shopperId: "other" }, { bindingId: "other" }, { externalAccountRef: "cus_other" },
    { source: "OTHER" }, { ledgerVersion: 8 }, { through: NOW }, { historyStartsAt: PAID },
    { sourceEventCount: 0 }, { sourceDigest: "a".repeat(64) }]) {
    const h = fixture({ proof: ({ selected }) => ({ ...selected, complete: true, ...patch }) });
    const value = await h.service.inspect(); assert.equal(value.ok, true); assert.equal(value.paymentEvidence, "UNAVAILABLE");
    assert.equal(value.checkedAt, NOW); assert.equal(value.currencies[0].subscriptionPaidMinor, null);
  }
});

test("ledger digest corruption, future marker and foreign binding fail closed with no financial output", async () => {
  for (const mutate of [state => { state.events[0].payloadDigest = "a".repeat(64); },
    state => { state.events[0].shopperId = "other"; }, state => { state.binding.shopperId = "other"; },
    state => { state.marker.through = new Date("2027-01-01T00:00:00.000Z"); },
    state => { state.marker.shopperId = "other"; }]) {
    const h = fixture({ onTransaction: mutate });
    const value = await h.service.inspect(); assert.equal(value.ok, false); assert.equal(value.code, "UNAVAILABLE");
    assert.equal(Object.hasOwn(value, "currencies"), false);
  }
});

test("new event or marker inconsistency between selection and projection cannot retain a paid total", async () => {
  for (const options of [
    { proof: ({ state, selected }) => { state.binding.ledgerVersion++; return { ...selected, complete: true }; } },
    { onReceipts: state => { state.binding.ledgerVersion++; } },
    { onReceipts: state => { state.marker.sourceDigest = "b".repeat(64); } }
  ]) {
    const value = await fixture(options).service.inspect(); assert.equal(value.ok, false); assert.equal(value.code, "UNAVAILABLE");
  }
  const prior = fixture({ onTransaction: state => { state.binding.ledgerVersion++; } });
  assert.equal((await prior.service.inspect()).paymentEvidence, "UNAVAILABLE");
});

test("partial and full refunds change paid totals; malformed refund evidence is refused", async () => {
  for (const [amount, expectedPaid, expectedNet] of [[500, 1000, 1500], [1500, 0, 2500]]) {
    const refund = event({ externalEventId: "stripe-refund-one", kind: "REFUND", originalPaymentEventId: "stripe-payment-one",
      amountMinor: amount, settledAt: "2026-11-02T10:00:00.000Z" });
    const value = await fixture({ events: [event(), refund] }).service.inspect();
    assert.equal(value.currencies[0].subscriptionPaidMinor, expectedPaid); assert.equal(value.currencies[0].netBenefitMinor, expectedNet);
  }
  const invalid = event({ externalEventId: "stripe-refund-bad", kind: "REFUND", originalPaymentEventId: "stripe-payment-one",
    amountMinor: 1501, settledAt: "2026-11-02T10:00:00.000Z" });
  assert.equal((await fixture({ events: [event(), invalid] }).service.inspect()).code, "UNAVAILABLE");
});

test("only independently complete empty history permits zero; payments alone and currencies stay distinct", async () => {
  const empty = await fixture({ events: [] }).service.inspect();
  assert.equal(empty.paymentEvidence, "VERIFIED_COMPLETE"); assert.equal(empty.currencies[0].subscriptionPaidMinor, 0);
  assert.equal(empty.currencies[0].netBenefitMinor, 2500);
  const absent = await fixture({ events: [], proof: () => null }).service.inspect();
  assert.equal(absent.currencies[0].subscriptionPaidMinor, null);
  const usd = event({ externalEventId: "usd-payment", paymentRef: "usd-payment", currency: "USD", amountMinor: 500 });
  const split = await fixture({ events: [event(), usd], receipts: [] }).service.inspect();
  assert.deepEqual(split.currencies.map(row => [row.currency, row.subscriptionPaidMinor, row.netBenefitMinor]), [["EUR", 1500, -1500], ["USD", 500, -500]]);
});

test("reversals use the common historical cutoff and unvalued redemptions keep net unknown", async () => {
  const reversed = date => receipt({ reversal: { redemptionId: "receipt-one", organisationId: "merchant-one", occurredAt: new Date(date) } });
  const after = await fixture({ receipts: [reversed(NOW)] }).service.inspect(); assert.equal(after.currencies[0].couponSavingsMinor, 2500);
  const during = await fixture({ receipts: [reversed(THROUGH)] }).service.inspect(); assert.equal(during.currencies[0].couponSavingsMinor, 0);
  const unknown = await fixture({ receipts: [receipt({ discountMinor: null })] }).service.inspect();
  assert.equal(unknown.currencies[0].subscriptionPaidMinor, 1500); assert.equal(unknown.currencies[0].netBenefitMinor, null);
});

test("session changes, denied access and closed flags during awaits hide the result", async () => {
  for (const field of ["shopperId", "sessionId", "membershipId"]) {
    const value = await fixture({ access: ({ authCalls }) => authCalls < 3 ? ACCESS : { ...ACCESS, [field]: "other" } }).service.inspect();
    assert.equal(value.code, "UNAUTHENTICATED");
  }
  const denied = fixture({ access: () => ({ ok: false, code: "FORBIDDEN" }) });
  assert.equal((await denied.service.inspect()).code, "FORBIDDEN"); assert.equal(denied.counts().transactions, 0);
  for (const flag of ["RUVANAS_RETAIL_REWARDS_ENABLED", "RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED"]) {
    const h = fixture({ proof: ({ selected, env }) => { env[flag] = "false"; return { ...selected, complete: true }; } });
    assert.equal((await h.service.inspect()).code, "FEATURE_DISABLED");
  }
});

test("receipt scope errors, clock rollback and slow collection fail closed without leaking errors", async () => {
  const foreign = await fixture({ receipts: [receipt({ shopperId: "other" })] }).service.inspect(); assert.equal(foreign.code, "UNAVAILABLE");
  for (const difference of [-1, 21000]) {
    let calls = 0;
    const value = await fixture({ clock: () => new Date(Date.parse(NOW) + calls++ * difference) }).service.inspect();
    assert.equal(value.code, "UNAVAILABLE"); assert.equal(Object.hasOwn(value, "currencies"), false);
  }
});
