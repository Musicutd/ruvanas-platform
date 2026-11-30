import test from "node:test";
import assert from "node:assert/strict";
import { createShopperStripeHistoryAdapter, readShopperStripeHistoryTestPolicy, verifyShopperStripeHistoryEvidence,
  revalidateShopperStripeHistoryEvidence, SHOPPER_STRIPE_REFUND_WITNESS_VERSIONS } from "../lib/retail-rewards/shopper-stripe-history-adapter.mjs";
import { createShopperStripeTestReadClient } from "../lib/retail-rewards/shopper-stripe-test-adapter.mjs";
import { historyFixture, HISTORY_ON, NOW } from "./fixtures/rewards-stripe-history-fixture.mjs";

test("history is separately default-off; no provider read occurs with any disabled/invalid parent", async () => {
  assert.deepEqual(readShopperStripeHistoryTestPolicy({}), { valid: true, enabled: false });
  for (const key of Object.keys(HISTORY_ON)) for (const value of ["false", "TRUE", 1]) {
    const f = historyFixture(); assert.equal((await f.audit({ ...HISTORY_ON, [key]: value })).code, "FEATURE_DISABLED"); assert.equal(f.calls.length, 0);
  }
});

test("two settled periods and immediate partial refund become a narrow isolated test capability", async () => {
  const f = historyFixture(), result = await f.audit(); assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.coverage, "TEST_REHEARSAL_COMPLETE"); assert.equal(result.scope, "ISOLATED_DECLARED_TEST_SUBSCRIPTION");
  assert.deepEqual(result.resourceCounts, { subscriptions: 1, invoices: 2, charges: 2, refunds: 1 });
  assert.equal(result.events.length, 3); assert.equal(result.events.filter(value => value.kind === "PAYMENT").reduce((sum, value) => sum + value.amountMinor, 0), 3000);
  assert.equal(result.events.find(value => value.kind === "REFUND").amountMinor, 500);
  assert.equal(result.events.find(value => value.kind === "REFUND").originalPaymentExternalEventId, "payment:ch_One");
  const proof = verifyShopperStripeHistoryEvidence(result.evidence); assert.equal(proof.coverage, "TEST_REHEARSAL_COMPLETE");
  assert.ok(Object.isFrozen(proof.events[0])); assert.equal((await revalidateShopperStripeHistoryEvidence(result.evidence)).through, NOW.toISOString());
  assert.doesNotMatch(JSON.stringify(result), /client_secret|must-not-return|4242|VERIFIED_COMPLETE|sourceDigest/);
});

test("every customer resource page is consumed; no created cutoff or recent event list is used", async () => {
  const f = historyFixture({ pageSize: 1 }), result = await f.audit(); assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(f.calls.some(([method, args]) => method === "list:invoices" && args.startingAfter === "in_Two"));
  assert.ok(f.calls.some(([method, args]) => method === "list:charges" && args.startingAfter === "ch_Two"));
  assert.ok(f.calls.filter(([method]) => method === "list:invoices").length >= 4);
  for (const [method, args] of f.calls.filter(([method]) => method.startsWith("list:"))) {
    assert.ok(!Object.hasOwn(args, "created"), method); assert.ok(!Object.hasOwn(args, "status"), method);
  }
});

test("only an owned-clock fixture uses explicitly simulated invoice time when provider clock domains differ", async () => {
  const f = historyFixture();
  for (const allocation of f.values.allocations) allocation.status_transitions.paid_at = f.values.clock.frozen_time;
  for (const charge of f.values.charges) charge.created = Math.floor(NOW.getTime() / 1000) - 30;
  f.values.refunds[0].created = Math.floor(NOW.getTime() / 1000) - 20;
  f.values.events[0].created = f.values.refunds[0].created; f.values.events[0].data.object.created = f.values.refunds[0].created;
  const result = await f.audit(); assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.coverage, "TEST_REHEARSAL_COMPLETE"); assert.ok(result.limitations.includes("TEST_CLOCK_PAYMENT_TIMESTAMPS_ARE_SIMULATED"));
  assert.ok(result.limitations.includes("MIXED_TEST_CLOCK_AND_PROVIDER_TIME"));
  for (const invoice of f.values.invoices) assert.ok(result.events.some(event => event.kind === "PAYMENT" && event.settledAt === new Date(invoice.status_transitions.paid_at * 1000).toISOString()));
  assert.ok(result.timingEvidence.every(value => value.basis === "SIMULATED_INVOICE_PAID_AT" && value.chargeCreatedAt > value.invoicePaidAt));
  const ordinary = createShopperStripeHistoryAdapter({ env: HISTORY_ON, readClient: f.client, clock: () => NOW });
  assert.equal((await ordinary.auditHistory(f.request)).ok, false);
});

test("simulated timing still rejects foreign clocks, reversed chronology, future charges and early refunds", async () => {
  const changes = [f => f.values.invoices[0].test_clock = "clock_Other", f => delete f.values.invoices[0].test_clock,
    f => f.values.allocations[0].status_transitions.paid_at = f.values.invoices[0].status_transitions.paid_at - 1,
    f => f.values.allocations[0].status_transitions.paid_at = f.values.clock.frozen_time + 1,
    f => f.values.invoices[0].created = f.values.invoices[0].status_transitions.paid_at + 1,
    f => f.values.charges[0].created = Math.floor(NOW.getTime() / 1000) + 1,
    f => f.values.charges.find(value => value.id === "ch_One").created = f.values.refunds[0].created + 1];
  for (const change of changes) { const f = historyFixture(); change(f); assert.equal((await f.audit()).ok, false, String(change)); }
});

test("general paginated histories never mint complete evidence or invent refund settlement", async () => {
  const f = historyFixture({ rehearsal: false }), result = await f.audit(); assert.equal(result.ok, true);
  assert.equal(result.coverage, "AUDITED_UNRECONCILED"); assert.equal(result.evidence, undefined);
  assert.equal(result.events.length, 2); assert.ok(result.limitations.includes("REFUND_SETTLEMENT_UNPROVEN"));
  assert.equal(verifyShopperStripeHistoryEvidence({ ...result, complete: true }), null);
});

test("JSON cloning/complete assertions cannot forge proof; flags, lease and freshness revoke it", async () => {
  for (const alter of [f => f.state.writesStopped = false, f => f.state.generation = "2",
    f => f.state.now = new Date(NOW.getTime() + 30001), f => f.state.now = new Date(NOW.getTime() - 1)]) {
    const f = historyFixture(), result = await f.audit(); assert.equal(result.ok, true);
    assert.equal(verifyShopperStripeHistoryEvidence(JSON.parse(JSON.stringify(result.evidence))), null);
    alter(f); assert.equal(verifyShopperStripeHistoryEvidence(result.evidence), null); assert.equal(await revalidateShopperStripeHistoryEvidence(result.evidence), null);
  }
  const f = historyFixture(), env = { ...HISTORY_ON }, result = await f.audit(env);
  env.RUVANAS_RETAIL_REWARDS_ENABLED = "false"; assert.equal(verifyShopperStripeHistoryEvidence(result.evidence), null);
});

test("lease lost after an awaited provider read never mints a capability", async () => {
  const f = historyFixture(); f.state.hook = async key => { if (key === "invoices") f.state.generation = "2"; };
  const result = await f.audit(); assert.equal(result.ok, false); assert.equal(result.reason, "REHEARSAL_LEASE_INVALID");
});

test("history flag closes across awaits, elapsed bounds hold, and revoked proof never revives", async () => {
  const f = historyFixture(), env = { ...HISTORY_ON };
  f.state.hook = async key => { if (key === "invoices") env.RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED = "false"; };
  assert.equal((await f.audit(env)).code, "FEATURE_DISABLED");
  const g = historyFixture(); g.state.hook = async () => { g.state.now = new Date(NOW.getTime() + g.limits.operationMs + 1); };
  assert.equal((await g.audit()).reason, "TIME_LIMIT");
  const h = historyFixture(), proof = (await h.audit()).evidence;
  h.state.now = new Date(NOW.getTime() + h.limits.evidenceAgeMs + 1); assert.equal(verifyShopperStripeHistoryEvidence(proof), null);
  h.state.now = NOW; assert.equal(verifyShopperStripeHistoryEvidence(proof), null);
  const i = historyFixture(), laterProof = (await i.audit()).evidence;
  i.state.now = new Date(NOW.getTime() + 10000); assert.ok(verifyShopperStripeHistoryEvidence(laterProof));
  i.state.now = new Date(NOW.getTime() + 5000); assert.equal(verifyShopperStripeHistoryEvidence(laterProof), null);
});

test("provider revalidation invalidates changes rather than refreshing the evidence TTL", async () => {
  const f = historyFixture(), result = await f.audit(); assert.equal(result.ok, true);
  f.values.charges[0].disputed = true; assert.equal(await revalidateShopperStripeHistoryEvidence(result.evidence), null);
  assert.equal(verifyShopperStripeHistoryEvidence(result.evidence), null);
});

test("subscription/clock drift and late provider refunds revoke rehearsal evidence", async () => {
  for (const mutate of [f => f.values.subscription.status = "canceled", f => f.values.subscription.test_clock = "clock_Other",
    f => f.values.clock.frozen_time++, f => f.values.refunds.push({ ...f.values.refunds[0], id: "re_Late" }),
    f => f.values.allocations[0].amount_paid = 1]) {
    const f = historyFixture(), result = await f.audit(); assert.equal(result.ok, true);
    mutate(f); assert.equal(await revalidateShopperStripeHistoryEvidence(result.evidence), null, String(mutate));
  }
});

test("scope rejects wrong account/customer/subscription/product, live mode and unowned clock", async () => {
  const changes = [f => f.values.account.id = "acct_Other", f => f.values.customer.id = "cus_Other",
    f => f.values.customer.livemode = true, f => f.values.subscription.customer = "cus_Other", f => f.values.subscription.test_clock = "clock_Other",
    f => f.values.customer.test_clock = "clock_Other", f => f.values.clock.status = "advancing", f => f.values.clock.frozen_time++,
    f => f.values.price.product = "prod_Other", f => f.values.invoices[0].parent.subscription_details.subscription = "sub_Other",
    f => f.values.charges[0].customer = "cus_Other", f => f.values.invoices[0].livemode = true, f => f.values.charges[0].application_fee = "fee_Other",
    f => f.request.binding.historyStartsAt = "2026-01-03T00:00:00.000Z", f => f.values.customer.balance = -100];
  for (const change of changes) { const f = historyFixture(); change(f); assert.equal((await f.audit()).ok, false, String(change)); }
});

test("declared inventory cannot hide a charge, invoice, refund or repeated witness", async () => {
  for (const alter of [f => f.setup.inventory.invoiceIds.pop(), f => f.setup.inventory.chargeIds.pop(), f => f.setup.inventory.refunds = [],
    f => f.setup.inventory.invoiceIds.push("in_Missing"), f => f.setup.inventory.refunds.push({ refundId: "re_One", creationEventId: "evt_One" }),
    f => f.values.charges.push({ ...f.values.charges[0], id: "ch_Unrelated" })]) {
    const f = historyFixture(); alter(f); assert.equal((await f.audit()).ok, false, String(alter));
  }
});

test("pending/delayed/refund failure or guessed timestamps cannot claim historical success", async () => {
  const changes = [f => f.values.events[0].data.object.status = "pending", f => f.values.events[0].type = "refund.updated",
    f => f.values.refunds[0].status = "failed", f => f.values.refunds[0].failure_balance_transaction = "txn_Failure",
    f => f.values.events[0].data.object.created--, f => f.values.events[0].livemode = true,
    f => f.values.refunds[0].amount = 600, f => f.values.events[0].created = 1,
    f => f.values.refunds[0].created = Math.floor(NOW.getTime() / 1000) + 1];
  for (const change of changes) { const f = historyFixture(); change(f); assert.equal((await f.audit()).ok, false, String(change)); }
});

test("a successful refund witness after the requested cutoff cannot prove earlier settlement", async () => {
  const f = historyFixture(); f.values.events[0].created = Math.floor(NOW.getTime() / 1000);
  f.request.through = "2026-11-28T23:59:59.000Z";
  const result = await f.audit(); assert.equal(result.ok, false); assert.equal(result.reason, "REFUND_SETTLEMENT_UNPROVEN");
});

test("only explicit Endive/Dahlia immutable refund snapshots are supported while current reads remain Endive", async () => {
  assert.deepEqual(SHOPPER_STRIPE_REFUND_WITNESS_VERSIONS, ["2026-11-18.endive", "2026-08-26.dahlia"]);
  for (const version of SHOPPER_STRIPE_REFUND_WITNESS_VERSIONS) {
    const f = historyFixture(); f.values.events[0].api_version = version;
    assert.equal((await f.audit()).ok, true, version);
  }
  for (const version of [undefined, null, "2026-08-26", "2026-08-26.dahlia;preview", "2026-08-25.dahlia", "2027-01-01.endive", "2019-02-19"]) {
    const f = historyFixture(); f.values.events[0].api_version = version;
    const result = await f.audit(); assert.equal(result.ok, false); assert.equal(result.reason, "REFUND_SETTLEMENT_UNPROVEN");
  }
  const f = historyFixture(); f.client.apiVersion = "2026-08-26.dahlia";
  assert.equal((await f.audit()).ok, false); assert.equal(f.calls.length, 0);
});

test("Dahlia compatibility retains exact refund amounts, links, ownership, mode and success checks", async () => {
  const changes = [value => value.amount = "500", value => value.amount = 501, value => value.charge = "ch_Other",
    value => value.payment_intent = "pi_Other", value => value.currency = "usd", value => value.created = String(value.created),
    value => value.customer = "cus_Other", value => value.livemode = true, value => value.status = "pending",
    value => value.application = "ca_Other", value => value.failure_balance_transaction = "txn_Failed",
    value => value.source_transfer_reversal = "trr_Other", value => value.transfer_reversal = "trr_Other"];
  for (const change of changes) {
    const f = historyFixture(); f.values.events[0].api_version = "2026-08-26.dahlia"; change(f.values.events[0].data.object);
    assert.equal((await f.audit()).ok, false, String(change));
  }
});

test("credits, partial allocations, extra invoice lines and fractional quantities are unavailable", async () => {
  const changes = [f => f.values.invoices[0].post_payment_credit_notes_amount = 1,
    f => f.values.invoices[0].amount_paid_off_stripe = 1500, f => f.values.invoices[0].lines.has_more = true,
    f => f.values.invoices[0].lines.data[0].quantity_decimal = "1.0001", f => f.values.allocations[0].amount_paid = 1400,
    f => f.values.allocations.push({ ...f.values.allocations[0], id: "inpay_Another" }), f => f.values.invoices[0].status = "open"];
  for (const change of changes) { const f = historyFixture(); change(f); assert.equal((await f.audit()).ok, false, String(change)); }
});

test("malformed, repeated and endless pagination fails bounded and redacted", async () => {
  for (const page of [{ object: "list", has_more: true, data: [] }, { object: "list", has_more: "false", data: [] },
    { object: "list", has_more: false, data: [{ id: "in_X" }, { id: "in_X" }] }]) {
    const f = historyFixture(); f.client.listInvoices = async () => page; const result = await f.audit();
    assert.equal(result.ok, false); assert.equal(result.reason, "PAGINATION_INVALID");
  }
  const f = historyFixture(); let count = 0;
  f.client.listInvoices = async () => ({ object: "list", has_more: true, data: [{ id: `in_${++count}` }] });
  assert.equal((await f.audit()).reason, "PAGINATION_INCOMPLETE"); assert.equal(count, f.limits.pagesPerCollection);
  const g = historyFixture(); g.client.retrieveAccount = async () => { throw Error("rkcs_test_privateKey customer@email.invalid"); };
  assert.doesNotMatch(JSON.stringify(await g.audit()), /rkcs|privateKey|email/);
});

test("a second audit cannot interleave one adapter; future cutoff and JSON rehearsal are rejected", async () => {
  const f = historyFixture(); let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; }), block = new Promise(resolve => { release = resolve; });
  const original = f.client.retrieveAccount; f.client.retrieveAccount = async () => { entered(); await block; return original(); };
  const adapter = f.create(), pending = adapter.auditHistory(f.request); await waiting;
  assert.equal((await adapter.auditHistory(f.request)).reason, "AUDIT_ALREADY_RUNNING"); release(); assert.equal((await pending).ok, true);
  const g = historyFixture(); g.request.through = "2026-11-30T00:00:00.000Z"; assert.equal((await g.audit()).reason, "CUTOFF_UNAVAILABLE");
  assert.equal((await f.create().auditHistory({ ...f.request, rehearsal: f.setup })).code, "INVALID_REQUEST");
  const invalid = createShopperStripeHistoryAdapter({ env: HISTORY_ON, readClient: f.client, clock: () => NOW,
    rehearsal: JSON.parse(JSON.stringify(f.setup)) }); assert.equal((await invalid.auditHistory(f.request)).ok, false);
});

test("read client supports official anonymous sandbox key and fixed bounded full-history GET endpoints", async () => {
  const requests = [], client = createShopperStripeTestReadClient({ secretKey: "rkcs_test_OnlySyntheticSandbox001", fetchImpl: async (url, init) => {
    requests.push({ url, init }); return new Response(JSON.stringify({ object: "list", has_more: false, data: [] }), { headers: { "content-type": "application/json" } });
  } });
  await client.listInvoices({ customerId: "cus_One", startingAfter: "in_Old" });
  await client.listSubscriptions({ customerId: "cus_One" }); await client.listCharges({ customerId: "cus_One" });
  await client.listRefunds({ chargeId: "ch_One" }); await client.listInvoicePaymentsPage({ invoiceId: "in_One" });
  await client.retrieveCustomer("cus_One"); await client.retrieveTestClock("clock_One");
  assert.equal(new URL(requests[0].url).searchParams.get("starting_after"), "in_Old");
  assert.equal(new URL(requests[1].url).searchParams.get("status"), "all");
  for (const request of requests) { assert.equal(new URL(request.url).origin, "https://api.stripe.com"); assert.equal(request.init.method, "GET");
    assert.equal(request.init.redirect, "manual"); assert.ok(!new URL(request.url).searchParams.has("created[gte]")); }
  await assert.rejects(async () => client.listInvoices({ customerId: "cus_One", url: "https://evil.invalid" }));
  assert.throws(() => createShopperStripeTestReadClient({ secretKey: "rkcs_live_NotPermitted0000000" }));
});
