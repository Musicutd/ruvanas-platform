import test from "node:test";
import assert from "node:assert/strict";
import { createShopperStripeImportService } from "../lib/retail-rewards/shopper-stripe-import-service.mjs";
import { SHOPPER_STRIPE_API_VERSION } from "../lib/retail-rewards/shopper-stripe-test-adapter.mjs";

const NOW = new Date("2026-11-29T12:00:00.000Z");
const ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED: "true" };
const ACTOR = { ok: true, userId: "synthetic-admin", sessionId: "synthetic-session", role: "SUPER_ADMIN" };
const STRIPE = { shopperId: "shopper-one", stripeAccountId: "acct_Test", customerId: "cus_One",
  subscriptionId: "sub_One", priceId: "price_One", productId: "prod_One", historyStartsAt: "2026-01-01T00:00:00.000Z" };
const REQUEST = { bindingId: "binding-one", eventId: "evt_One" };
function payment() { return { externalEventId: "payment:ch_One", paymentRef: "ch_One", kind: "PAYMENT", currency: "EUR",
  amountMinor: 1500, settledAt: "2026-11-20T12:00:00.000Z", originalPaymentExternalEventId: null }; }
function proof(refund = false) {
  const events = [payment()];
  if (refund) events.push({ externalEventId: "refund:re_One", paymentRef: "ch_One", kind: "REFUND", currency: "EUR",
    amountMinor: 500, settledAt: "2026-11-25T12:00:00.000Z", originalPaymentExternalEventId: events[0].externalEventId });
  return { ok: true, source: "STRIPE_TEST", externalAccountRef: "acct_Test:cus_One", coverage: "PARTIAL_EVENT_ONLY",
    shopperId: STRIPE.shopperId, historyStartsAt: STRIPE.historyStartsAt, apiVersion: SHOPPER_STRIPE_API_VERSION,
    eventId: REQUEST.eventId, requestCount: refund ? 12 : 10, events };
}
function harness(options = {}) {
  const env = { ...ON, ...options.env }, calls = [];
  let state = { binding: { id: REQUEST.bindingId, shopperId: STRIPE.shopperId, source: "STRIPE_TEST",
    externalAccountRef: "acct_Test:cus_One", historyStartsAt: new Date(STRIPE.historyStartsAt), ledgerVersion: 0,
    createdAt: new Date(STRIPE.historyStartsAt), recordedByUserId: ACTOR.userId }, events: [] };
  let actor = { ...ACTOR }, now = new Date(NOW), authReads = 0, txAuthReads = 0, commits = 0, rollbacks = 0;
  const h = { env, calls, get state() { return state; }, get actor() { return actor; }, set actor(v) { actor = v; },
    get now() { return now; }, set now(v) { now = v; }, get commits() { return commits; }, get rollbacks() { return rollbacks; } };
  function client(transaction) {
    return { rewardShopperBillingBinding: { findUnique: async args => {
      calls.push({ type: "binding", transaction, args }); options.onBinding?.(h, transaction);
      return args.where.id === state.binding.id ? structuredClone(state.binding) : null;
    } },
    rewardShopperPaymentEvent: {
      findMany: async args => { calls.push({ type: "history", transaction, args }); return structuredClone(state.events); },
      create: async args => {
        calls.push({ type: "append", transaction, args }); options.onAppend?.(h, args.data);
        const row = { id: `payment-row-${state.events.length + 1}`, ...structuredClone(args.data) };
        state.events.push(row); state.binding.ledgerVersion++;
        return { id: row.id };
      }
    },
    $queryRaw: async (parts, ...values) => {
      calls.push({ type: "lock", transaction, sql: parts.join("?"), values });
      assert.match(parts.join("?"), /"RewardShopperBillingBinding".*FOR UPDATE/);
      return values[0] === state.binding.id ? [{ id: state.binding.id }] : [];
    } };
  }
  const db = { ...client(false), $transaction: async (operation, settings) => {
    calls.push({ type: "transaction", settings }); assert.equal(settings.isolationLevel, "Serializable");
    const before = structuredClone(state), tx = client(true);
    try { const result = await operation(tx); commits++; options.onCommit?.(h); return result; }
    catch (error) { state = before; rollbacks++; throw error; }
  } };
  const adapter = { inspectEvent: async input => {
    calls.push({ type: "provider", input }); options.onProvider?.(h, input);
    return options.proof ? options.proof(h) : proof(options.refund);
  } };
  const loadOperator = async client => {
    const transaction = client !== db; calls.push({ type: "authority", transaction });
    options.onAuthority?.(h, { transaction, count: ++authReads, txCount: transaction ? ++txAuthReads : txAuthReads });
    return structuredClone(actor);
  };
  h.service = createShopperStripeImportService({ db, env, adapter, loadOperator,
    bindings: options.bindings || [{ bindingId: REQUEST.bindingId, stripe: { ...STRIPE } }], clock: () => now });
  return h;
}

test("closed Stripe or parent flags make no database, provider, authority or clock calls", async () => {
  const fail = () => assert.fail("Disabled service accessed dependency.");
  for (const env of [{}, ...Object.keys(ON).map(key => ({ ...ON, [key]: "false" })), { ...ON, RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED: "1" }]) {
    const service = createShopperStripeImportService({ db: new Proxy({}, { get: fail }), env,
      adapter: new Proxy({}, { get: fail }), loadOperator: fail, clock: fail });
    assert.equal((await service.importEvent(REQUEST)).code, "FEATURE_DISABLED");
  }
});

test("caller cannot supply authority, binding details, payment proof or malformed provider IDs", async () => {
  for (const patch of [{ shopperId: "foreign" }, { source: "STRIPE_TEST" }, { amountMinor: 100 }, { verified: true },
    { role: "SUPER_ADMIN" }, { binding: STRIPE }, { eventId: "https://untrusted.invalid/" }, { invoiceId: "foreign" }]) {
    const h = harness(); assert.equal((await h.service.importEvent({ ...REQUEST, ...patch })).code, "INVALID_REQUEST");
    assert.equal(h.calls.length, 0);
  }
});

test("missing or non-admin operator stops before binding reads and provider calls", async () => {
  for (const identity of [null, { ok: false, code: "UNAUTHENTICATED" }, ...["OWNER", "ADMIN", "CASHIER", "VIEWER"].map(role => ({ ...ACTOR, role }))]) {
    const h = harness(); h.actor = identity;
    assert.equal((await h.service.importEvent(REQUEST)).ok, false);
    assert.deepEqual(h.calls.map(call => call.type), ["authority"]);
  }
});

test("server allowlist and saved shopper/source/account/history must agree before provider access", async () => {
  const unmapped = harness(); assert.equal((await unmapped.service.importEvent({ ...REQUEST, bindingId: "foreign-binding" })).code, "FORBIDDEN");
  assert.deepEqual(unmapped.calls.map(call => call.type), ["authority"]);
  for (const change of [h => { h.state.binding.shopperId = "other-shopper"; }, h => { h.state.binding.source = "STRIPE_LIVE"; },
    h => { h.state.binding.externalAccountRef = "acct_Other:cus_One"; }, h => { h.state.binding.historyStartsAt = new Date("2026-02-01T00:00:00.000Z"); }]) {
    const h = harness(); change(h); assert.equal((await h.service.importEvent(REQUEST)).code, "CONFLICT");
    assert.equal(h.calls.some(call => call.type === "provider" || call.type === "transaction"), false);
  }
  for (const bindings of [[{ bindingId: "binding-one", stripe: STRIPE }, { bindingId: "binding-one", stripe: STRIPE }],
    [{ bindingId: "binding-one", stripe: STRIPE }, { bindingId: "binding-two", stripe: { ...STRIPE, customerId: "cus_Two" } }],
    [{ bindingId: "binding-one", stripe: STRIPE }, { bindingId: "binding-two", stripe: { ...STRIPE, shopperId: "shopper-two" } }],
    [{ bindingId: "binding-one", stripe: { ...STRIPE, shopperId: "https://invalid.example" } }]]) {
    const h = harness({ bindings }); assert.equal((await h.service.importEvent(REQUEST)).code, "UNAVAILABLE"); assert.equal(h.calls.length, 0);
  }
});

test("malformed or cross-shopper adapter DTO is rejected without ledger writes", async () => {
  const patches = [v => { v.source = "STRIPE_LIVE"; }, v => { v.coverage = "VERIFIED_COMPLETE"; },
    v => { v.shopperId = "other-shopper"; }, v => { v.externalAccountRef = "acct_Test:cus_Other"; },
    v => { v.historyStartsAt = "2026-02-01T00:00:00.000Z"; }, v => { v.apiVersion = "unreviewed"; },
    v => { v.eventId = "evt_Other"; }, v => { v.requestCount = 13; }, v => { v.events = []; },
    v => { v.manifest = { complete: true }; }, v => { v.events[0].amountMinor = -1; },
    v => { v.events[0].originalPaymentExternalEventId = "foreign"; }, v => { v.events[0].settledAt = "2026-02-30T00:00:00.000Z"; },
    v => { v.events[1].currency = "USD"; }, v => { v.events[1].paymentRef = "ch_Other"; },
    v => { v.events[1].originalPaymentExternalEventId = "payment:ch_Other"; }, v => { v.events[1].amountMinor = 1501; },
    v => { v.events[1].settledAt = "2026-11-01T00:00:00.000Z"; },
    v => { v.events[1].externalEventId = v.events[0].externalEventId; }];
  for (const patch of patches) {
    const h = harness({ proof: () => { const value = proof(true); patch(value); return value; } });
    const result = await h.service.importEvent(REQUEST);
    assert.equal(result.ok, false); assert.equal(h.state.events.length, 0); assert.equal(h.commits, 0);
  }
});

test("verified partial payment/refund imports immutable linked rows and exact replay writes nothing", async () => {
  const h = harness({ refund: true });
  assert.deepEqual(await h.service.importEvent({ ...REQUEST, invoiceId: "in_One" }), {
    ok: true, recordedEvents: 2, replayedEvents: 0, coverage: "PARTIAL_EVENT_ONLY", reconciliationCreated: false });
  assert.equal(h.state.events.length, 2); assert.equal(h.state.binding.ledgerVersion, 2);
  assert.equal(h.state.events[1].originalPaymentEventId, h.state.events[0].id);
  assert.ok(h.state.events.every(row => row.shopperId === STRIPE.shopperId && row.recordedByUserId === ACTOR.userId));
  assert.deepEqual(h.calls.find(call => call.type === "provider").input, { eventId: REQUEST.eventId, invoiceId: "in_One", binding: STRIPE });
  const before = structuredClone(h.state);
  assert.deepEqual(await h.service.importEvent(REQUEST), {
    ok: true, recordedEvents: 0, replayedEvents: 2, coverage: "PARTIAL_EVENT_ONLY", reconciliationCreated: false });
  assert.deepEqual(h.state, before);
});

test("actor changes after provider lookup or inside ledger authority checks stop writes", async () => {
  const afterProvider = harness({ onProvider(h) { h.actor.sessionId = "replacement"; } });
  assert.equal((await afterProvider.service.importEvent(REQUEST)).code, "UNAUTHENTICATED");
  assert.equal(afterProvider.state.events.length, 0);
  for (const txCount of [1, 2]) {
    const h = harness({ onAuthority(h, info) { if (info.transaction && info.txCount === txCount) h.actor.sessionId = "replacement"; } });
    assert.equal((await h.service.importEvent(REQUEST)).code, "UNAUTHENTICATED");
    assert.equal(h.state.events.length, 0); assert.equal(h.commits, 0); assert.equal(h.rollbacks, 1);
  }
});

test("Stripe flag closure during either transaction authority await rolls back the ledger write", async () => {
  for (const txCount of [1, 2]) {
    const h = harness({ onAuthority(h, info) {
      if (info.transaction && info.txCount === txCount) h.env.RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED = "false";
    } });
    const result = await h.service.importEvent(REQUEST);
    assert.equal(result.code, "FEATURE_DISABLED"); assert.equal(result.recordedEvents, 0);
    assert.equal(h.state.events.length, 0); assert.equal(h.commits, 0); assert.equal(h.rollbacks, 1);
  }
});

test("provider-time closure makes no append, and database/provider errors expose no secrets", async () => {
  const closed = harness({ onProvider(h) { h.env.RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED = "false"; } });
  assert.equal((await closed.service.importEvent(REQUEST)).code, "FEATURE_DISABLED");
  assert.equal(closed.state.events.length, 0); assert.equal(closed.calls.some(call => call.type === "transaction"), false);
  for (const option of ["onBinding", "onProvider", "onAppend"]) {
    const h = harness({ [option]() { throw new Error("postgresql://secret@private sk_test_private"); } });
    const result = await h.service.importEvent(REQUEST); assert.equal(result.code, "UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(result), /postgresql|secret|sk_test/); assert.equal(h.state.events.length, 0);
  }
});

test("committed payment survives a later refund failure and retry resumes idempotently", async () => {
  let denyRefund = true;
  const h = harness({ refund: true, onAppend(h, data) { if (data.kind === "REFUND" && denyRefund) throw new Error("synthetic failure"); } });
  const first = await h.service.importEvent(REQUEST);
  assert.equal(first.ok, false); assert.equal(first.recordedEvents, 1); assert.equal(first.reconciliationCreated, false);
  assert.equal(h.state.events.length, 1); assert.equal(h.state.binding.ledgerVersion, 1);
  denyRefund = false;
  assert.deepEqual(await h.service.importEvent(REQUEST), {
    ok: true, recordedEvents: 1, replayedEvents: 1, coverage: "PARTIAL_EVENT_ONLY", reconciliationCreated: false });
  assert.equal(h.state.events.length, 2); assert.equal(h.state.binding.ledgerVersion, 2);
});

test("time drift or bound changes during provider work leave payment data unchanged", async () => {
  for (const onProvider of [h => { h.now = new Date(+NOW - 1); }, h => { h.now = new Date(+NOW + 120001); },
    h => { h.state.binding.externalAccountRef = "acct_Test:cus_Other"; }]) {
    const h = harness({ onProvider }); assert.equal((await h.service.importEvent(REQUEST)).ok, false);
    assert.equal(h.state.events.length, 0); assert.equal(h.commits, 0);
  }
});
