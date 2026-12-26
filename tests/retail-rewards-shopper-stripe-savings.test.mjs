import test from "node:test";
import assert from "node:assert/strict";
import { stripeMembershipProviderFixture, annualMembershipFixture } from "./fixtures/stripe-membership-provider.mjs";
import { createShopperStripeSavingsReader } from "../lib/retail-rewards/shopper-stripe-savings-reader.mjs";
import { SHOPPER_STRIPE_API_VERSION } from "../lib/retail-rewards/shopper-stripe-test-adapter.mjs";
import { createShopperSavingsService } from "../lib/retail-rewards/shopper-savings-service.mjs";
import { createShopperSavingsHttp } from "../lib/retail-rewards/shopper-savings-http.mjs";
import { safeShopperSavingsSnapshot, withTestSubscriptionHistory } from "../lib/retail-rewards/shopper-savings-contracts.mjs";
import { connectedRequest } from "../lib/retail-rewards/connected-voucher-ui.mjs";

const access = { ok: true, sessionId: "session-a", shopperId: "shopper-a", membershipId: "member-a" };
const page = data => ({ object: "list", data, has_more: false });
const receipt = () => {
  const scope = { organisationId: "free-shop", shopperId: access.shopperId, offerId: "offer-a", locationId: "site-a" };
  return { ...scope, claim: { ...scope, id: "claim-a" }, claimId: "claim-a", id: "sale-a", currency: "EUR", discountMinor: 2500,
    occurredAt: new Date("2026-12-02T11:59:30Z"), reversal: null };
};
function fixture({ annual = false, renewal = false, payments = renewal ? 2 : 1, refunds = [] } = {}) {
  const provider = stripeMembershipProviderFixture(annual ? { config: annualMembershipFixture } : {});
  const { config, env, clock, subscription, customerId, subscriptionId, values } = provider;
  Object.assign(env, { RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED: "true",
    RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: config.accountId, RUVANAS_REWARDS_STRIPE_TEST_CURRENCY: "EUR",
    RUVANAS_REWARDS_STRIPE_TEST_PRODUCT_ID: config.productId, RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID: "price_Membership",
    RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR: "1500", RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID: annualMembershipFixture.priceId,
    RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR: "15000" });
  values.customer.created = subscription.created - 86400;
  const bills = [structuredClone(values)];
  while (bills.length < payments) { provider.renew(); bills.unshift(structuredClone(values)); }
  const { charge, paymentIntent } = bills[0];
  for (const [index, amount] of refunds.entries()) {
    charge.amount_refunded += amount;
    charge.refunded = charge.amount_refunded === charge.amount;
    bills[0].refunds.data.push({ id: "re_Item" + index, object: "refund", charge: charge.id, payment_intent: paymentIntent.id,
      currency: "eur", status: "succeeded", amount, created: charge.created + 10 + index });
  }
  const { shopperId, membershipId } = access;
  const state = { id: "stripe-member", membershipId, shopperId, bindingId: "binding-a", attemptId: "checkout-a",
    status: "active", accountId: config.accountId, customerId, subscriptionId, endedAt: null, version: bills.length - 1,
    paidFrom: new Date(subscription.created * 1000), paidThrough: new Date(subscription.items.data[0].current_period_end * 1000),
    binding: { id: "binding-a", shopperId, customerId, accountId: config.accountId },
    attempt: { ...config, id: "checkout-a", shopperId, bindingId: "binding-a", subscriptionId, status: "COMPLETE", providerSessionId: "cs_test_Session" },
    events: [...bills].reverse().map(({ invoice }, nextVersion) => ({
      effect: nextVersion ? "RENEWED" : "ACTIVATED", nextVersion, invoiceId: invoice.id
    })) };
  const h = { bills, state, values, env, rows: [receipt()], calls: [], access, allowed: true,
    advance: ms => provider.setTime(new Date(clock().getTime() + ms)) };
  const db = {
    rewardShopperStripeMembership: { findUnique: async ({ where }) => {
      assert.deepEqual(where, { membershipId }); return structuredClone(h.state);
    } },
    rewardRedemption: { findMany: async ({ where }) => { assert.equal(where.shopperId, shopperId); h.onReceipts?.(); return h.rows; } }
  };
  const bill = (key, id) => bills.find(value => value[key].id === id);
  const list = (key, { startingAfter }) => {
    const offset = startingAfter ? bills.findIndex(b => b[key].id === startingAfter) + 1 : 0;
    return { ...page(bills.slice(offset, offset + 10).map(b => b[key])), has_more: offset + 10 < bills.length };
  };
  const methods = {
    retrieveAccount: () => values.account, retrieveCustomer: () => values.customer, retrievePrice: () => values.price,
    listSubscriptions: () => page([subscription]), retrieveSubscription: () => subscription,
    listInvoices: query => list("invoice", query), listCharges: query => list("charge", query),
    retrieveInvoice: id => bill("invoice", id).invoice, listInvoicePaymentsPage: ({ invoiceId }) => bill("invoice", invoiceId).allocations,
    retrievePaymentIntent: id => bill("paymentIntent", id).paymentIntent, retrieveCharge: id => bill("charge", id).charge,
    listRefunds: ({ chargeId }) => bill("charge", chargeId).refunds,
    retrieveRefund: id => bills.flatMap(b => b.refunds.data).find(value => value.id === id)
  };
  const readClient = { mode: "test", apiVersion: SHOPPER_STRIPE_API_VERSION };
  for (const [name, method] of Object.entries(methods)) readClient[name] = async arg => {
    h.calls.push(name); h.hook?.(name); return structuredClone(method(arg));
  };
  const readStripeHistory = createShopperStripeSavingsReader({ db, env, clock, readClient, allowRead: () => h.allowed });
  const service = couponsOnly => createShopperSavingsService({ db, env, clock, loadShopper: () => h.access,
    readStripeHistory: couponsOnly ? undefined : readStripeHistory });
  h.inspect = () => service(false).inspect();
  h.http = createShopperSavingsHttp({ env, authorize: () => h.access, rateLimit: () => ({ allowed: true }),
    loadService: ({ couponsOnly }) => service(couponsOnly) });
  return h;
}

test("monthly + yearly fees use the exact member plan, without any merchant billing data", async () => {
  for (const annual of [false, true]) {
    const h = fixture({ annual });
    const snapshot = await h.inspect();
    assert.equal(snapshot.paymentEvidence, "STRIPE_TEST_SUBSCRIPTION");
    assert.equal(snapshot.history.interval, annual ? "year" : "month");
    assert.deepEqual(snapshot.currencies, [{ currency: "EUR", couponSavingsMinor: 2500, valuedRedemptions: 1,
      unvaluedRedemptions: 0, subscriptionPaidMinor: annual ? 15000 : 1500, netBenefitMinor: annual ? -12500 : 1000 }]);
    h.rows = [];
    assert.equal((await h.inspect()).currencies[0].netBenefitMinor, annual ? -15000 : -1500);
  }
});

test("renewals and successful partial refunds are counted once, newest first, across repeated reads", async () => {
  for (const annual of [false, true]) {
    const h = fixture({ annual, renewal: true, refunds: [300, 200] }), amount = annual ? 15000 : 1500;
    const result = await h.inspect();
    assert.deepEqual(result.history.entries.map(e => [e.kind, e.amountMinor]),
      [["REFUND", 200], ["REFUND", 300], ["PAYMENT", amount], ["PAYMENT", amount]]);
    assert.equal(result.currencies[0].subscriptionPaidMinor, amount * 2 - 500);
    assert.equal(result.currencies[0].netBenefitMinor, annual ? -27000 : 0);
    assert.deepEqual(await h.inspect(), result);
  }
});

test("a full refund and a voucher reversal independently restore the two sides of the balance", async () => {
  const h = fixture({ refunds: [1500] });
  assert.equal((await h.inspect()).currencies[0].netBenefitMinor, 2500);
  h.rows[0].reversal = { redemptionId: "sale-a", organisationId: "free-shop", occurredAt: new Date("2026-12-02T11:59:59Z") };
  const snapshot = await h.inspect();
  assert.equal(snapshot.currencies[0].netBenefitMinor, 0);
  assert.equal(snapshot.currencies[0].valuedRedemptions, 0);
  assert.equal(snapshot.history.entries.length, 2);
});

test("no exchange rates or monetary values are invented for other currencies or unvalued offers", async () => {
  const h = fixture();
  h.rows[0].currency = "USD";
  assert.deepEqual((await h.inspect()).currencies.map(r => [r.currency, r.subscriptionPaidMinor, r.netBenefitMinor]),
    [["EUR", 1500, -1500], ["USD", null, null]]);
  h.rows[0] = { ...receipt(), discountMinor: null };
  const [row] = (await h.inspect()).currencies;
  assert.equal(row.subscriptionPaidMinor, 1500); assert.equal(row.netBenefitMinor, null);
});

test("manual accounts, throttling, closed gates and bad member bindings never call Stripe", async () => {
  for (const change of [h => { h.state = null; }, h => { h.allowed = false; },
    h => { h.env.RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED = "false"; },
    h => { h.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false"; },
    h => { h.env.RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED = "false"; },
    h => { h.state.attempt.shopperId = "other"; }, h => { h.state.shopperId = "other"; },
    h => { h.state.binding.customerId = "cus_Other"; }, h => { h.state.attempt.status = "OPEN"; },
    h => { h.state.events = []; }, h => { h.state.attempt.priceId = "price_Other"; }]) {
    const h = fixture(); change(h);
    assert.equal((await h.inspect()).paymentEvidence, "UNAVAILABLE"); assert.equal(h.calls.length, 0);
  }
  const h = fixture(); h.env.RUVANAS_RETAIL_REWARDS_ENABLED = "false";
  assert.equal((await h.inspect()).code, "FEATURE_DISABLED"); assert.equal(h.calls.length, 0);
});

test("unmatched, unsettled, disputed, incomplete and drifting statements preserve coupons without implying zero fees", async () => {
  for (const change of [
    h => { h.bills[0].invoice.livemode = true; }, h => { h.values.subscription.test_clock = "clock_Other"; },
    h => { h.values.customer.currency = "usd"; }, h => { h.values.subscription.items.total_count = 2; },
    h => { h.bills[0].invoice.lines.total_count = 2; },
    h => { h.values.price.recurring.interval = "year"; }, h => { h.bills[0].invoice.lines.data[0].period.end++; },
    h => { h.values.subscription.trial_start = 1; }, h => { h.bills[0].invoice.paid_out_of_band = true; },
    h => { h.bills[0].charge.refunded = true; }, h => { h.bills[0].allocations.data[0].is_default = false; },
    h => { h.bills[0].charge.customer = "cus_Other"; }, h => { h.bills[0].charge.disputed = true; },
    h => { h.bills[0].refunds.data[0].status = "pending"; }, h => { h.bills[0].refunds.data[0].amount++; },
    h => { h.bills[0].refunds.data[0].created += 3600; }, h => { h.bills.pop(); },
    h => { h.state.events[0].invoiceId = h.state.events[1].invoiceId; },
    h => { h.hook = name => { if (name === "retrieveCharge") h.state.version++; }; },
    h => { h.hook = name => { if (name === "retrieveCharge") h.env.RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR = "1200"; }; },
    h => { h.hook = name => { if (name === "retrieveRefund") h.bills[0].charge.amount_refunded++; }; },
    h => { h.hook = () => { throw new Error("private provider failure"); }; }
  ]) {
    const h = fixture({ renewal: true, refunds: [300] }); change(h);
    const result = await h.inspect();
    assert.equal(result.paymentEvidence, "UNAVAILABLE", change.toString());
    assert.equal(result.currencies[0].couponSavingsMinor, 2500); assert.equal(result.currencies[0].netBenefitMinor, null);
    assert.equal(result.history, undefined);
  }
});

test("session changes mid-read prevent any data returning", async () => {
  const h = fixture();
  h.hook = () => { h.access = { ...access, sessionId: "new-session" }; };
  const snapshot = await h.inspect();
  assert.equal(snapshot.code, "UNAUTHENTICATED"); assert.equal(snapshot.history, undefined); assert.equal(snapshot.currencies, undefined);
});

test("the billing currency comes first even if another currency's coupon was used first", async () => {
  const h = fixture();
  h.allowed = false;
  h.rows.push({ ...receipt(), id: "sale-b", currency: "USD", discountMinor: 2100 });
  const snapshot = withTestSubscriptionHistory(await h.inspect(), { currency: "USD", interval: "month",
    entries: [{ kind: "PAYMENT", amountMinor: 1500, occurredAt: "2026-12-02T11:59:05.000Z" }] });
  assert.deepEqual(snapshot.currencies.map(r => [r.currency, r.netBenefitMinor]), [["USD", 600], ["EUR", null]]);
});

test("a change to the paid invoice during the final coupon read invalidates the statement", async () => {
  const h = fixture();
  let reads = 0;
  h.onReceipts = () => { if (++reads === 2) h.state.events[0].invoiceId = "in_Replaced"; };
  const result = await h.inspect();
  assert.equal(result.paymentEvidence, "UNAVAILABLE");
  assert.equal(result.currencies[0].couponSavingsMinor, 2500);
  assert.equal(result.history, undefined);
});

test("a slow statement leaves coupon totals available and stops subsequent provider calls", async () => {
  const h = fixture();
  h.hook = name => { if (name === "retrieveCharge") h.advance(12001); };
  const result = await h.inspect();
  assert.equal(h.calls.at(-1), "retrieveCharge");
  assert.equal(result.paymentEvidence, "UNAVAILABLE");
  assert.equal(result.currencies[0].couponSavingsMinor, 2500);
  assert.equal(result.history, undefined);
});

test("multi-page bills reconcile once each and an exhausted read budget never shows partial fees", async () => {
  const h = fixture({ payments: 20 });
  const result = await h.inspect();
  assert.equal(result.history.entries.length, 20);
  assert.equal(result.currencies[0].subscriptionPaidMinor, 30000);
  assert.equal(h.calls.filter(call => call === "listInvoices").length, 4);
  const excess = fixture({ payments: 21 });
  const fallback = await excess.inspect();
  assert.equal(excess.calls.length, 160);
  assert.equal(fallback.paymentEvidence, "UNAVAILABLE");
  assert.equal(fallback.currencies[0].subscriptionPaidMinor, null);
  assert.equal(fallback.currencies[0].netBenefitMinor, null);
  assert.equal(fallback.currencies[0].couponSavingsMinor, 2500);
});

test("wallet refresh skips provider work, detailed GET is private and the response exposes no customer or invoice IDs", async () => {
  const h = fixture();
  const url = "https://example.invalid/api/rewards/savings";
  const summary = await connectedRequest((path, init) => h.http.inspect(new Request(new URL(path, url), init)), "/api/rewards/savings");
  assert.equal(summary.currencies[0].couponSavingsMinor, 2500); assert.equal(h.calls.length, 0);
  const result = await h.http.inspect(new Request(url));
  assert.match(result.headers.get("cache-control"), /private, no-store/);
  const body = await result.json(); assert.equal(body.currencies[0].netBenefitMinor, 1000);
  assert.doesNotMatch(JSON.stringify(body), /shopper-a|free-shop|cus_|acct_|in_Membership|pi_|sub_|ch_|cs_test_|price_/);
  for (const mutate of [s => { s.history.entries[0].invoiceId = "in_Other"; },
    s => { s.history.entries[0].amountMinor++; }, s => { s.currencies[0].netBenefitMinor++; }]) {
    const invalid = structuredClone(body); mutate(invalid);
    assert.equal(safeShopperSavingsSnapshot(invalid), null);
  }
});
