import test from "node:test";
import assert from "node:assert/strict";
import { createShopperStripeTestAdapter, createShopperStripeTestReadClient, readShopperStripeTestPolicy,
  SHOPPER_STRIPE_API_VERSION, SHOPPER_STRIPE_MAX_REQUESTS } from "../lib/retail-rewards/shopper-stripe-test-adapter.mjs";

import { NOW, ON, BINDING, list, fixture } from './fixtures/rewards-stripe-test-fixture.mjs';
const PAID = Date.parse('2026-11-20T12:00:00.000Z') / 1000;

test("Stripe test intake is independently default-off and malformed parent flags fail closed", async () => {
  assert.deepEqual(readShopperStripeTestPolicy({}), { valid: true, enabled: false });
  assert.deepEqual(readShopperStripeTestPolicy(ON), { valid: true, enabled: true });
  for (const key of Object.keys(ON)) {
    assert.equal(readShopperStripeTestPolicy({ ...ON, [key]: "false" }).enabled, false);
    assert.equal(readShopperStripeTestPolicy({ ...ON, [key]: "TRUE" }).enabled, false);
  }
  const f = fixture(); assert.equal((await f.inspect({})).code, "FEATURE_DISABLED"); assert.equal(f.calls.length, 0);
});

test("authenticated test invoice creates only partial immutable membership-payment evidence", async () => {
  const f = fixture(), result = await f.inspect();
  assert.equal(result.ok, true); assert.equal(result.coverage, "PARTIAL_EVENT_ONLY");
  assert.equal(result.source, "STRIPE_TEST"); assert.equal(result.externalAccountRef, "acct_One:cus_One");
  assert.deepEqual(result.events, [{ externalEventId: "payment:ch_One", paymentRef: "ch_One", kind: "PAYMENT", currency: "EUR",
    amountMinor: 1500, settledAt: "2026-11-20T12:00:00.000Z", originalPaymentExternalEventId: null }]);
  assert.equal(result.requestCount, f.calls.length); assert.ok(f.calls.length <= SHOPPER_STRIPE_MAX_REQUESTS);
  assert.doesNotMatch(JSON.stringify(result), /client_secret|must-not-return|4242|VERIFIED_COMPLETE|sourceDigest|sourceEventCount/);
});

test("payment event replays use the charge identity, not delivery event IDs", async () => {
  const f = fixture(), first = await f.inspect();
  f.values.event.id = "evt_Two"; f.request.eventId = "evt_Two"; f.values.event.type = "invoice.paid";
  const second = await f.inspect(); assert.equal(second.ok, true); assert.deepEqual(second.events, first.events);
});

test("refund-first delivery includes its original payment; partial/full refund identities are stable", async () => {
  for (const full of [false, true]) {
    const f = fixture({ refund: true, full }), result = await f.inspect(); assert.equal(result.ok, true);
    assert.equal(result.events[0].kind, "PAYMENT");
    assert.deepEqual(result.events[1], { externalEventId: "refund:re_One", paymentRef: "ch_One", kind: "REFUND", currency: "EUR",
      amountMinor: full ? 1500 : 500, settledAt: "2026-11-21T12:00:00.000Z", originalPaymentExternalEventId: "payment:ch_One" });
    f.values.event.id = "evt_Two"; f.request.eventId = "evt_Two"; f.values.event.created += 5;
    assert.deepEqual((await f.inspect()).events, result.events);
  }
});

test("live objects, changed API version, Connect events and cross-account/customer objects are refused", async () => {
  const changes = [
    f => f.client.mode = "live", f => f.client.apiVersion = "2024-01-01",
    f => f.values.event.api_version = "2024-01-01", f => f.values.event.account = "acct_Other", f => f.values.event.context = "ctx_other",
    f => f.values.account.id = "acct_Other", f => f.values.invoice.customer = "cus_Other", f => f.values.subscription.customer = "cus_Other",
    f => f.values.intent.customer = "cus_Other", f => f.values.charge.customer = "cus_Other",
    ...["event", "invoice", "subscription", "price", "intent", "charge"].map(key => f => f.values[key].livemode = true),
    f => f.values.payments.data[0].livemode = true, f => f.values.invoice.lines.data[0].livemode = true,
    f => f.values.charge.application = "ca_Other", f => f.values.charge.application_fee = "fee_Other"
  ];
  for (const change of changes) { const f = fixture(); change(f); assert.equal((await f.inspect()).code, "UNAVAILABLE", String(change)); }
});

test("membership mapping rejects unrelated products, subscriptions, prices, manual invoices and ambiguous lines", async () => {
  const changes = [
    f => f.values.invoice.parent.subscription_details.subscription = "sub_Other",
    f => f.values.invoice.lines.data[0].pricing.price_details.price = "price_Other",
    f => f.values.invoice.lines.data[0].pricing.price_details.product = "prod_Other",
    f => f.values.price.product = "prod_Other", f => f.values.price.type = "one_time",
    f => f.values.invoice.billing_reason = "manual", f => f.values.invoice.billing_reason = "subscription_update",
    f => f.values.invoice.lines.has_more = true, f => f.values.invoice.lines.data.push(structuredClone(f.values.invoice.lines.data[0])),
    f => f.values.invoice.lines.data[0].parent.type = "invoice_item_details",
    f => f.values.invoice.lines.data[0].parent.subscription_item_details.proration = true,
    f => f.values.invoice.lines.data[0].invoice = "in_Other",
    f => f.values.invoice.lines.data[0].parent.subscription_item_details.subscription = "sub_Other",
    f => f.values.invoice.lines.data[0].quantity_decimal = "1.0001",
    f => f.values.invoice.lines.data[0].quantity_decimal = "0.999999999999",
    f => f.values.invoice.lines.data[0].quantity_decimal = 1,
    f => f.values.payments.has_more = true, f => f.values.payments.data.push(structuredClone(f.values.payments.data[0])),
    f => f.values.payments.data[0].payment.type = "payment_record", f => f.values.payments.data[0].invoice = "in_Other"
  ];
  for (const change of changes) { const f = fixture(); change(f); assert.equal((await f.inspect()).code, "UNAVAILABLE", String(change)); }
});

test("expanded line ownership and exact decimal one agree with the trusted membership mapping", async () => {
  for (const quantity of ["1", "1.0", "1.000000000000"]) {
    const f = fixture(), line = f.values.invoice.lines.data[0];
    line.invoice = "in_One"; line.parent.subscription_item_details.subscription = "sub_One"; line.quantity_decimal = quantity;
    assert.equal((await f.inspect()).ok, true);
  }
  for (const quantity of ["01", "1e0", "+1", "1.0000000000000", "1.0001", "NaN", null]) {
    const f = fixture(); f.values.invoice.lines.data[0].quantity_decimal = quantity;
    assert.equal((await f.inspect()).code, "UNAVAILABLE");
  }
});

test("credits, tax, discounts, partial captures, unsettled/non-card payments and disputes stay unavailable", async () => {
  const changes = [
    f => f.values.invoice.starting_balance = -100, f => f.values.invoice.amount_overpaid = 1,
    f => f.values.invoice.post_payment_credit_notes_amount = 100, f => f.values.invoice.pre_payment_credit_notes_amount = 100,
    f => f.values.invoice.amount_paid_off_stripe = 1500, f => f.values.invoice.total_taxes = [{ amount: 100 }],
    f => f.values.invoice.total_discount_amounts = [{ amount: 100 }], f => f.values.charge.amount_captured = 1000,
    f => f.values.charge.disputed = true, f => f.values.charge.captured = false, f => f.values.charge.paid = false,
    f => f.values.intent.status = "processing", f => f.values.intent.capture_method = "manual",
    f => f.values.charge.payment_method_details.type = "sepa_debit", f => f.values.intent.amount_received = 1400,
    f => f.values.invoice.status = "open", f => f.values.payments.data[0].status = "open",
    f => f.values.charge.currency = "usd", f => f.values.price.currency = "usd", f => f.values.charge.amount_refunded = 1501
  ];
  for (const change of changes) { const f = fixture(); change(f); assert.equal((await f.inspect()).code, "UNAVAILABLE", String(change)); }
});

test("pending-at-creation and delayed-success refunds never acquire an invented settlement time", async () => {
  const f = fixture({ refund: true });
  f.values.event.data.object.status = "pending";
  assert.equal((await f.inspect()).code, "UNAVAILABLE");
  f.values.event.type = "refund.updated"; f.values.event.data.object.status = "succeeded";
  assert.equal((await f.inspect()).code, "UNAVAILABLE");
});

test("refunds require an exact fresh successful charge/invoice/currency link and immutable snapshot", async () => {
  const changes = [
    f => delete f.request.invoiceId, f => f.request.invoiceId = "in_Other",
    f => f.values.refund.status = "pending", f => f.values.refund.status = "failed",
    f => f.values.refund.charge = "ch_Other", f => f.values.refund.payment_intent = "pi_Other",
    f => f.values.refund.currency = "usd", f => f.values.refund.amount = 1501,
    f => f.values.refund.created = PAID - 1, f => f.values.refund.failure_balance_transaction = "txn_Failed",
    f => f.values.refund.transfer_reversal = "trr_One", f => f.values.charge.amount_refunded = 0,
    f => f.values.event.data.object.amount = 501
  ];
  for (const change of changes) { const f = fixture({ refund: true }); change(f); assert.equal((await f.inspect()).ok, false, String(change)); }
});

test("changed charge/refund during inspection prevents returning stale evidence", async () => {
  for (const change of ["charge", "refund"]) {
    const f = fixture({ refund: true }); let count = 0;
    const method = change === "charge" ? "retrieveCharge" : "retrieveRefund", original = f.client[method];
    f.client[method] = async (...args) => { const result = await original(...args); if (++count === 2) {
      if (change === "charge") result.disputed = true; else result.status = "failed";
    } return result; };
    assert.equal((await f.inspect()).code, "UNAVAILABLE");
  }
});

test("feature closure across awaited reads stops requests and redacts every exception", async () => {
  const f = fixture(), env = { ...ON }, original = f.client.retrieveEvent;
  f.client.retrieveEvent = async (...args) => { env.RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED = "false"; return original(...args); };
  assert.equal((await f.inspect(env)).code, "FEATURE_DISABLED"); assert.equal(f.calls.length, 2);
  const g = fixture(); g.client.retrieveAccount = async () => { throw Error("sk_test_secret-private-data"); };
  const failure = await g.inspect(); assert.equal(failure.code, "UNAVAILABLE"); assert.doesNotMatch(JSON.stringify(failure), /secret|private-data/);
});

test("input and temporal bounds reject arbitrary bodies, clock rollback, future history and slow operations", async () => {
  const f = fixture(); f.request.unsignedWebhook = {};
  assert.equal((await f.inspect()).code, "INVALID_REQUEST"); assert.equal(f.calls.length, 0);
  for (const change of [f => f.values.event.created = NOW.getTime() / 1000 + 1,
    f => f.request.binding.historyStartsAt = "2026-11-25T00:00:00.000Z",
    f => f.values.invoice.status_transitions.paid_at = PAID + 1]) {
    const g = fixture(); change(g); assert.equal((await g.inspect()).code, "UNAVAILABLE");
  }
  for (const offset of [-1, 21000]) {
    const g = fixture(); let calls = 0;
    const result = await createShopperStripeTestAdapter({ env: ON, readClient: g.client,
      clock: () => new Date(NOW.getTime() + (++calls > 1 ? offset : 0)) }).inspectEvent(g.request);
    assert.equal(result.code, "UNAVAILABLE"); assert.equal(g.calls.length, 0);
  }
});

const TEST_KEY = "sk_test_OnlySyntheticFixture00001";
const json = (value, extra = {}) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" }, ...extra });
test("REST transport has fixed Stripe HTTPS origin, test-only keys, exact API version, GET only and no redirect/retry", async () => {
  let calls = 0;
  for (const secretKey of [undefined, "sk_live_NotAllowed000000001", "pk_test_NotAllowed000000001", "sk_test_tooShort", "sk_test_unsafe\nHeader0000000"]) {
    assert.throws(() => createShopperStripeTestReadClient({ secretKey, fetchImpl: async () => { calls++; } }));
  }
  assert.equal(calls, 0);
  const client = createShopperStripeTestReadClient({ secretKey: TEST_KEY, fetchImpl: async (url, options) => {
    calls++; assert.equal(url, "https://api.stripe.com/v1/invoice_payments?invoice=in_One&limit=2");
    assert.equal(options.method, "GET"); assert.equal(options.redirect, "manual"); assert.equal(options.credentials, "omit");
    assert.equal(options.headers["Stripe-Version"], SHOPPER_STRIPE_API_VERSION); assert.equal(options.headers.Authorization, `Bearer ${TEST_KEY}`);
    assert.ok(options.signal instanceof AbortSignal); assert.equal(options.body, undefined); return json(list([]));
  } });
  assert.deepEqual(await client.listInvoicePayments("in_One"), list([])); assert.equal(calls, 1);
  await assert.rejects(async () => client.retrieveInvoice("https://attacker.invalid")); assert.equal(calls, 1);
});

test("REST transport refuses redirects, error bodies, malformed or oversized JSON and redacts transport failures", async () => {
  for (const reply of [
    () => new Response("private error", { status: 401 }),
    () => new Response("", { status: 302, headers: { location: "https://attacker.invalid" } }),
    () => new Response("<html>private</html>", { status: 200, headers: { "content-type": "text/html" } }),
    () => new Response("{invalid", { status: 200, headers: { "content-type": "application/json" } }),
    () => json({ value: "X".repeat(131072) }),
    () => json({}, { headers: { "content-type": "application/json", "content-length": "131073" } }),
    () => { throw Error("sk_test_private-secret postgres://private"); }
  ]) {
    let calls = 0;
    const client = createShopperStripeTestReadClient({ secretKey: TEST_KEY, fetchImpl: async () => { calls++; return reply(); } });
    await assert.rejects(() => client.retrieveAccount(), error => error.message === "Stripe test evidence is unavailable.");
    assert.equal(calls, 1);
  }
});
