import test from "node:test";
import assert from "node:assert/strict";
import { createShopperStripeMembershipProvider, readVerifiedShopperStripeMembership, SHOPPER_STRIPE_MEMBERSHIP_PROVIDER_LIMITS } from "../lib/retail-rewards/shopper-stripe-membership-provider.mjs";
import { annualMembershipFixture, stripeMembershipProviderFixture } from "./fixtures/stripe-membership-provider.mjs";

const unavailable = promise => assert.rejects(promise, error => error.message === "Stripe membership evidence is unavailable.");
function fixture(options = {}) {
  const f = stripeMembershipProviderFixture(options), provider = createShopperStripeMembershipProvider(f);
  return { ...f, provider, inspect: () => provider.inspectSubscription({ customerId: f.customerId, subscriptionId: f.subscriptionId }),
    read: proof => readVerifiedShopperStripeMembership(proof, f) };
}

test("membership provider stays closed under every missing, false or malformed gate", async () => {
  for (const key of Object.keys(stripeMembershipProviderFixture().env)) for (const value of [undefined, "false", "TRUE"]) {
    const f = fixture({ env: { [key]: value } }); await unavailable(f.inspect()); assert.equal(f.calls.length, 0);
  }
});

test("exact current paid subscription produces private, bounded proof with no write request", async () => {
  const f = fixture(), proof = await f.inspect(), snapshot = f.read(proof);
  assert.deepEqual(proof, {}); assert.equal(Object.isFrozen(proof), true);
  assert.equal(snapshot.status, "active"); assert.equal(snapshot.paidInvoice.id, f.invoice.id);
  assert.equal(snapshot.restrictionOnly, false);
  assert.equal(snapshot.paidInvoice.amountMinor, 1500); assert.equal(snapshot.paidInvoice.currency, "EUR");
  assert.equal(snapshot.paidInvoice.periodEnd.getTime(), f.subscription.items.data[0].current_period_end * 1000);
  assert.match(snapshot.digest, /^[a-f0-9]{64}$/); assert.equal(f.calls.length, 13);
  for (const c of f.calls) { assert.equal(c.init.method, "GET"); assert.equal(c.init.redirect, "manual"); assert.equal(c.init.credentials, "omit");
    assert.equal(c.init.headers["Stripe-Version"], "2026-11-18.endive"); assert.equal(new URL(c.url).origin, "https://api.stripe.com"); }
  assert.ok(f.calls.length <= SHOPPER_STRIPE_MEMBERSHIP_PROVIDER_LIMITS.requests);
  assert.doesNotMatch(JSON.stringify(snapshot), /sk_test|Authorization|email|address|metadata|payment_method|card/);
  assert.equal(readVerifiedShopperStripeMembership({ ...proof }, f), null);
  snapshot.periodEnd.setTime(0); snapshot.paidInvoice.paidAt.setTime(0);
  assert.ok(f.read(proof).periodEnd.getTime() > 0); assert.ok(f.read(proof).paidInvoice.paidAt.getTime() > 0);
});

test("renewal uses the current item period and exact paid current invoice", async () => {
  const f = fixture(); f.renew(); const value = f.read(await f.inspect());
  assert.equal(value.periodStart.getTime(), f.invoice.lines.data[0].period.start * 1000);
  assert.deepEqual(value.periodStart, value.paidInvoice.periodStart); assert.deepEqual(value.periodEnd, value.paidInvoice.periodEnd);
});

test("annual evidence binds the exact interval, including a leap-year renewal and a February 29 start", async () => {
  const f = fixture({ config: annualMembershipFixture });
  const first = await f.inspect(), initial = f.read(first).paidInvoice;
  assert.equal(initial.amountMinor, annualMembershipFixture.unitAmountMinor);
  assert.equal(initial.periodEnd - initial.periodStart, 365 * 86_400_000);
  assert.equal(readVerifiedShopperStripeMembership(first, { ...f, config: { ...f.config, interval: "month" } }), null);
  assert.ok(f.calls.some(c => new URL(c.url).pathname === "/v1/prices/price_MembershipYear"));
  f.renew();
  const renewal = f.read(await f.inspect()).paidInvoice;
  assert.notEqual(renewal.id, initial.id);
  assert.deepEqual(renewal.periodStart, initial.periodEnd);
  assert.equal(renewal.periodEnd - renewal.periodStart, 366 * 86_400_000);
  assert.equal(renewal.amountMinor, initial.amountMinor);
  const leap = fixture({ now: "2028-02-29T00:01:00Z", config: annualMembershipFixture });
  assert.equal(leap.read(await leap.inspect()).paidInvoice.periodEnd.toISOString(), "2029-02-28T00:00:00.000Z");
});

test("annual evidence rejects mixed periods, monthly prices and mismatched charge or invoice terms", async () => {
  for (const mutate of [
    f => f.price.recurring.interval = "month",
    f => f.subscription.items.data[0].price.recurring.interval = "month",
    f => f.price.recurring.interval_count = 2,
    f => f.invoice.lines.data[0].pricing.price_details.price = "price_Membership",
    f => f.invoice.amount_paid = 1500,
    f => f.charge.amount_captured = 1500,
    f => f.invoice.lines.data[0].period.end -= 86400,
    f => f.renew({ start: f.subscription.created, end: f.subscription.created + 30 * 86400 }),
    f => f.renew({ start: f.subscription.created, end: f.subscription.created + 367 * 86400 })
  ]) {
    const f = fixture({ config: annualMembershipFixture });
    mutate(f); await unavailable(f.inspect());
  }
  const f = fixture({ config: annualMembershipFixture });
  f.renew({ paid: false });
  assert.equal(f.read(await f.inspect()).paidInvoice, null);
  f.subscription.cancel_at_period_end = true; f.price.recurring.interval = "month";
  const stop = f.read(await f.inspect());
  assert.equal(stop.restrictionOnly, true);
  assert.equal(stop.paidInvoice, null);
});

test("unpaid current invoice and missing latest invoice never mint paid access", async () => {
  for (const state of ["draft", "open", "void", "uncollectible"]) {
    const f = fixture(); f.subscription.status = "past_due"; f.invoice.status = state;
    const value = f.read(await f.inspect()); assert.equal(value.paidInvoice, null);
    assert.ok(!f.calls.some(c => c.url.includes("payment_intents")));
  }
  const f = fixture(); f.subscription.latest_invoice = null;
  assert.equal(f.read(await f.inspect()).paidInvoice, null);
});

test("scheduled cancellation preserves paid period; terminal states require no paid invoice", async () => {
  const f = fixture(); f.subscription.cancel_at_period_end = true; f.subscription.cancel_at = f.subscription.items.data[0].current_period_end;
  f.subscription.canceled_at = f.clock().getTime() / 1000;
  const result = f.read(await f.inspect()); assert.equal(result.cancelAtPeriodEnd, true); assert.deepEqual(result.cancelAt, result.periodEnd); assert.ok(result.paidInvoice);
  for (const status of ["canceled", "unpaid", "paused", "incomplete_expired", "incomplete", "trialing"]) {
    const g = fixture(); g.subscription.status = status;
    if (status === "canceled") g.subscription.ended_at = g.clock().getTime() / 1000;
    const value = g.read(await g.inspect()); assert.equal(value.status, status); assert.equal(value.paidInvoice, null);
    assert.equal(value.restrictionOnly, true); assert.equal(value.periodStart, null); assert.equal(value.periodEnd, null);
    assert.equal(g.calls.length, 3);
  }
});

test("account, customer, exact subscription and unsupported plan state are rejected", async () => {
  const mutations = [f => f.values.account.id = "acct_Foreign", f => f.values.customer.id = "cus_Foreign", f => f.values.customer.livemode = true,
    f => f.values.customer.balance = -1500, f => f.values.customer.invoice_credit_balance = { eur: 1 }, f => f.values.customer.cash_balance = {},
    f => f.subscription.id = "sub_Foreign", f => f.subscription.customer = "cus_Foreign", f => f.subscription.livemode = true,
    f => f.subscription.currency = "usd", f => f.subscription.collection_method = "send_invoice", f => f.subscription.application_fee_percent = 10,
    f => f.subscription.automatic_tax.enabled = true, f => f.subscription.discounts = [{}], f => f.subscription.pending_update = {},
    f => f.subscription.schedule = "sub_sched_X", f => f.subscription.pause_collection = {}, f => f.subscription.trial_start = 1,
    f => f.subscription.items.has_more = true, f => f.subscription.items.data.push(structuredClone(f.subscription.items.data[0])),
    f => f.subscription.items.data[0].quantity = 2, f => f.subscription.items.data[0].price.product = "prod_Foreign",
    f => f.subscription.items.data[0].price.recurring.interval = "year", f => f.subscription.items.data[0].current_period_end += 70 * 86400,
    f => f.subscription.cancel_at = f.subscription.items.data[0].current_period_end + 1, f => f.subscription.canceled_at = f.clock().getTime() / 1000 + 1,
    f => f.subscription.status = "canceled", f => f.subscription.ended_at = f.clock().getTime() / 1000];
  for (const mutate of mutations) { const f = fixture(); mutate(f); await unavailable(f.inspect()); }
});

test("paid invoice must be automatic, exact, uncredited and linked to the current period", async () => {
  const mutations = [f => f.invoice.customer = "cus_Foreign", f => f.invoice.livemode = true, f => f.invoice.parent.subscription_details.subscription = "sub_Foreign",
    f => f.invoice.billing_reason = "manual", f => f.invoice.collection_method = "send_invoice", f => f.invoice.amount_paid = 1499,
    f => f.invoice.starting_balance = -1, f => f.invoice.pre_payment_credit_notes_amount = 1, f => f.invoice.post_payment_credit_notes_amount = 1,
    f => f.invoice.amount_paid_off_stripe = 1500, f => f.invoice.paid_out_of_band = true, f => f.invoice.total_taxes = [{}],
    f => f.invoice.total_discount_amounts = [{}], f => f.invoice.automatic_tax.enabled = true,
    f => f.invoice.lines.has_more = true, f => f.invoice.lines.data[0].quantity = 2, f => f.invoice.lines.data[0].pricing.price_details.price = "price_Foreign",
    f => f.invoice.lines.data[0].parent.subscription_item_details.proration = true,
    f => f.invoice.lines.data[0].parent.subscription_item_details.subscription_item = "si_Foreign",
    f => f.invoice.lines.data[0].discounts = ["di_Other"], f => f.invoice.lines.data[0].pretax_credit_amounts = [{ amount: 1 }],
    f => f.invoice.lines.data[0].period.end -= 1, f => f.invoice.status_transitions.paid_at = f.clock().getTime() / 1000 + 1];
  for (const mutate of mutations) { const f = fixture(); mutate(f); await unavailable(f.inspect()); }
});

test("independent captured payment proof rejects mismatches, credits, refunds and disputes", async () => {
  const mutations = [f => f.values.allocations.has_more = true, f => f.values.allocations.data.push(structuredClone(f.allocation)),
    f => f.allocation.invoice = "in_Foreign", f => f.allocation.amount_paid = 1499, f => f.allocation.payment.type = "payment_record", f => f.allocation.is_default = false,
    f => f.paymentIntent.customer = "cus_Foreign", f => f.paymentIntent.status = "processing", f => f.paymentIntent.amount_received = 1499,
    f => f.paymentIntent.capture_method = "manual", f => f.paymentIntent.payment_method_types = ["sepa_debit"],
    f => f.charge.payment_intent = "pi_Foreign", f => f.charge.customer = "cus_Foreign", f => f.charge.livemode = true,
    f => f.charge.captured = false, f => f.charge.disputed = true, f => f.charge.refunded = true, f => f.charge.amount_refunded = 1,
    f => f.charge.payment_method_details.type = "bank_transfer", f => f.values.refunds.data = [{ id: "re_Pending", status: "pending" }]];
  for (const mutate of mutations) { const f = fixture(); mutate(f); await unavailable(f.inspect()); }
});

test("material state changes during observation and authority revocation discard proof", async () => {
  for (const key of ["subscription", "invoice", "charge", "allocations"]) {
    let reads = 0;
    const f = fixture({ beforeRead(k, { values }) { if (k === key && ++reads === 2) {
      if (key === "subscription") values.subscription.cancel_at_period_end = true;
      if (key === "invoice") values.invoice.status = "open";
      if (key === "charge") values.charge.amount_refunded = 1;
      if (key === "allocations") values.allocations.data[0].amount_paid = 1499;
    } } });
    await unavailable(f.inspect());
  }
  const f = fixture({ beforeRead(key, { env }) { if (key === "price") env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false"; } });
  await unavailable(f.inspect()); assert.equal(f.calls.length, 4);
});

test("verified stops ignore customer credit, deleted customer and changed grant eligibility", async () => {
  for (const status of ["canceled", "unpaid", "paused"]) {
    const f = fixture(); f.subscription.status = status;
    if (status === "canceled") f.subscription.ended_at = f.clock().getTime() / 1000;
    f.values.customer.balance = -100; f.values.customer.deleted = true;
    f.subscription.automatic_tax.enabled = true; f.subscription.discounts = [{ id: "di_Changed" }];
    f.subscription.items.data[0].price.id = "price_Changed"; f.subscription.items.data[0].price.recurring.interval = "year";
    const result = f.read(await f.inspect());
    assert.equal(result.status, status); assert.equal(result.restrictionOnly, true); assert.equal(result.paidInvoice, null);
    assert.ok(!f.calls.some(c => /customers|prices|invoices|charges|payment_intents/.test(c.url)));
  }
});

test("scheduled cancellation falls back only to a non-paying restriction when grant eligibility changes", async () => {
  const mutations = [f => f.values.customer.balance = -100, f => f.values.customer.invoice_credit_balance = { eur: 1 },
    f => f.subscription.automatic_tax.enabled = true, f => f.subscription.discounts = [{ id: "di_Changed" }],
    f => f.subscription.items.data[0].price.id = "price_Changed", f => f.subscription.items.data[0].quantity = 2,
    f => f.invoice.total_taxes = [{ amount: 1 }], f => f.charge.refunded = true,
    f => f.allocation.payment = { type: "payment_record", payment_record: "pyr_Unsupported" },
    f => { f.invoice.status = "open"; f.invoice.amount_paid = 0; }, f => f.subscription.latest_invoice = null];
  for (const mutate of mutations) {
    const f = fixture(); f.subscription.cancel_at_period_end = true;
    f.subscription.cancel_at = f.clock().getTime() / 1000 + 600; mutate(f);
    const proof = await f.inspect(), result = f.read(proof);
    assert.equal(result.restrictionOnly, true); assert.equal(result.paidInvoice, null);
    assert.equal(result.cancelAt.getTime(), f.subscription.cancel_at * 1000);
    assert.equal(f.read({ ...proof }), null);
  }
  const f = fixture(); f.subscription.cancel_at_period_end = true; f.subscription.cancel_at = f.subscription.items.data[0].current_period_end;
  f.renew(); f.subscription.cancel_at = f.subscription.items.data[0].current_period_end;
  const paid = f.read(await f.inspect()); assert.equal(paid.restrictionOnly, false); assert.ok(paid.paidInvoice);
});

test("scheduled restrictions require explicit or unambiguous cancellation timing", async () => {
  const f = fixture(); f.subscription.cancel_at_period_end = true;
  f.subscription.items.data.push(structuredClone(f.subscription.items.data[0]));
  await unavailable(f.inspect());
  f.subscription.cancel_at = f.clock().getTime() / 1000 + 600;
  const result = f.read(await f.inspect());
  assert.equal(result.restrictionOnly, true); assert.equal(result.paidInvoice, null);
  assert.equal(result.periodStart, null); assert.equal(result.periodEnd, null); assert.ok(result.cancelAt);
});

test("restriction proof never bypasses foreign identities, malformed dates, transport or policy failures", async () => {
  const mutations = [f => f.values.account.id = "acct_Foreign", f => f.subscription.customer = "cus_Foreign",
    f => f.subscription.id = "sub_Foreign", f => f.subscription.livemode = true,
    f => f.subscription.cancel_at = "tomorrow", f => f.subscription.canceled_at = f.clock().getTime() / 1000 + 1,
    f => f.values.customer.id = "cus_Foreign", f => f.invoice.customer = "cus_Foreign",
    f => f.charge.customer = "cus_Foreign"];
  for (const mutate of mutations) {
    const f = fixture(); f.subscription.cancel_at_period_end = true;
    f.subscription.cancel_at = f.subscription.items.data[0].current_period_end; mutate(f); await unavailable(f.inspect());
  }
  const network = fixture({ beforeRead(key) { if (key === "customer") throw new Error("Synthetic outage"); } });
  network.subscription.cancel_at_period_end = true; await unavailable(network.inspect());
  let subscriptionReads = 0;
  const changed = fixture({ beforeRead(key, { values }) { if (key === "subscription" && ++subscriptionReads === 2) values.subscription.cancel_at_period_end = false; } });
  changed.subscription.cancel_at_period_end = true; changed.values.customer.balance = -100; await unavailable(changed.inspect());
  const closed = fixture({ beforeRead(key, { env }) { if (key === "customer") env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false"; } });
  closed.subscription.cancel_at_period_end = true; closed.values.customer.balance = -100; await unavailable(closed.inspect());
});

test("proof expires and exact configuration or policy revocation invalidates it", async () => {
  for (const mutate of [f => f.setTime(new Date(f.clock().getTime() + 15001)), f => f.setTime(new Date(f.clock().getTime() - 1)),
    f => f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false", f => f.config.priceId = "price_Other"]) {
    const f = fixture(), proof = await f.inspect(); mutate(f); assert.equal(f.read(proof), null);
  }
  const f = fixture(), proof = await f.inspect();
  assert.equal(readVerifiedShopperStripeMembership(proof, { ...f, customerId: "cus_Other" }), null);
  assert.equal(readVerifiedShopperStripeMembership(proof, { ...f, subscriptionId: "sub_Other" }), null);
  assert.equal(readVerifiedShopperStripeMembership(proof, { ...f, config: { ...f.config, unitAmountMinor: 1 } }), null);
});

test("unsafe credentials and inputs cannot reach the provider", async () => {
  const f = stripeMembershipProviderFixture();
  assert.throws(() => createShopperStripeMembershipProvider({ ...f, apiKey: `sk_live_${"a".repeat(32)}` }), /unavailable/);
  for (const input of [{ customerId: "cus_X/other", subscriptionId: f.subscriptionId }, { customerId: f.customerId, subscriptionId: "sub_X?other" }]) {
    await unavailable(createShopperStripeMembershipProvider(f).inspectSubscription(input)); assert.equal(f.calls.length, 0);
  }
});

test("bounded transport rejects redirects, oversized or nonJSON replies without exposing secrets", async () => {
  for (const response of [() => new Response("secret", { status: 401 }), () => new Response("{}", { status: 302, headers: { location: "https://evil.example" } }),
    () => new Response("secret", { headers: { "content-type": "text/plain" } }),
    () => new Response("{}", { headers: { "content-type": "application/json", "content-length": "131073" } }),
    () => new Response('"' + "x".repeat(131072) + '"', { headers: { "content-type": "application/json" } }),
    () => { throw new Error("private-provider-secret"); }]) {
    const f = fixture({ response }); await unavailable(f.inspect()); assert.equal(f.calls.length, 1);
  }
});
