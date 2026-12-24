// Synthetic in-memory Stripe transport only. No account, secret, card or
// network is used. Service/DB tests must obtain real module-issued evidence.
export const annualMembershipFixture = Object.freeze({ interval: "year", priceId: "price_MembershipYear", unitAmountMinor: 15000 });

export function stripeMembershipProviderFixture(options = {}) {
  const config = { accountId: "acct_Membership", priceId: "price_Membership", productId: "prod_Membership", currency: "EUR", unitAmountMinor: 1500, ...options.config };
  const env = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED: "true", ...options.env };
  let at = new Date(options.now || "2026-12-02T12:00:00.000Z");
  const amount = config.unitAmountMinor, interval = config.interval ?? "month";
  function periodEnd(from) {
    if (interval === "month") return from + 30 * 86400;
    const next = new Date(from * 1000), month = next.getUTCMonth();
    next.setUTCFullYear(next.getUTCFullYear() + 1);
    if (next.getUTCMonth() !== month) next.setUTCDate(0); // 29 February to 28 February
    return next.getTime() / 1000;
  }
  const start = Math.floor(at.getTime() / 1000) - 60, end = periodEnd(start);
  const customerId = options.customerId || "cus_Membership", subscriptionId = options.subscriptionId || "sub_Membership";
  const price = { id: config.priceId, object: "price", livemode: false, product: config.productId, active: true,
    currency: config.currency.toLowerCase(), unit_amount: config.unitAmountMinor, unit_amount_decimal: String(config.unitAmountMinor),
    type: "recurring", billing_scheme: "per_unit", tax_behavior: "unspecified",
    recurring: { interval, interval_count: 1, usage_type: "licensed", trial_period_days: null } };
  const subscription = { id: subscriptionId, object: "subscription", livemode: false, customer: customerId, currency: "eur",
    status: "active", collection_method: "charge_automatically", created: start, cancel_at_period_end: false,
    cancel_at: null, canceled_at: null, ended_at: null, automatic_tax: { enabled: false }, discounts: [], default_tax_rates: [],
    latest_invoice: "in_Membership", items: { object: "list", has_more: false, data: [{ id: "si_Membership", object: "subscription_item",
      subscription: subscriptionId, quantity: 1, current_period_start: start, current_period_end: end, price: structuredClone(price), tax_rates: [] }] } };
  const invoice = { id: "in_Membership", object: "invoice", livemode: false, customer: customerId, currency: "eur", status: "paid",
    parent: { type: "subscription_details", subscription_details: { subscription: subscriptionId } }, collection_method: "charge_automatically",
    billing_reason: "subscription_create", created: start, amount_paid: amount, amount_due: amount, total: amount, subtotal: amount,
    amount_remaining: 0, amount_overpaid: 0, amount_shipping: 0, starting_balance: 0, ending_balance: 0,
    pre_payment_credit_notes_amount: 0, post_payment_credit_notes_amount: 0, amount_paid_off_stripe: 0,
    automatic_tax: { enabled: false }, discounts: [], total_discount_amounts: [], total_taxes: [], status_transitions: { paid_at: start + 5 },
    lines: { object: "list", has_more: false, data: [{ id: "il_Membership", object: "line_item", livemode: false, currency: "eur",
      amount, quantity: 1, pricing: { type: "price_details", price_details: { price: config.priceId, product: config.productId } },
      parent: { type: "subscription_item_details", subscription_item_details: { proration: false, subscription: subscriptionId, subscription_item: "si_Membership" } },
      period: { start, end }, discount_amounts: [], taxes: [] }] } };
  const allocation = { id: "inpay_Membership", object: "invoice_payment", livemode: false, invoice: invoice.id, status: "paid",
    amount_paid: amount, amount_requested: amount, currency: "eur", is_default: true,
    payment: { type: "payment_intent", payment_intent: "pi_Membership" }, status_transitions: { paid_at: start + 5 } };
  const paymentIntent = { id: "pi_Membership", object: "payment_intent", livemode: false, customer: customerId,
    status: "succeeded", currency: "eur", amount, amount_received: amount, amount_capturable: 0, capture_method: "automatic",
    payment_method_types: ["card"], latest_charge: "ch_Membership" };
  const charge = { id: "ch_Membership", object: "charge", livemode: false, customer: customerId, payment_intent: paymentIntent.id,
    currency: "eur", status: "succeeded", paid: true, captured: true, disputed: false, refunded: false, review: null,
    failure_code: null, failure_balance_transaction: null, amount, amount_captured: amount, amount_refunded: 0,
    payment_method_details: { type: "card" }, created: start + 4 };
  const values = { account: { id: config.accountId, object: "account" }, customer: { id: customerId, object: "customer", livemode: false, balance: 0 },
    price, subscription, invoice, allocations: { object: "list", has_more: false, data: [allocation] }, paymentIntent, charge,
    refunds: { object: "list", has_more: false, data: [] } };
  const calls = []; let renewal = 0;
  const clock = () => new Date(at);
  const fetchImpl = async (url, init) => {
    calls.push({ url, init }); const path = new URL(url).pathname;
    const key = path === "/v1/account" ? "account" : path.startsWith("/v1/customers/") ? "customer" :
      path.startsWith("/v1/prices/") ? "price" : path.startsWith("/v1/subscriptions/") ? "subscription" :
      path.startsWith("/v1/invoices/") ? "invoice" : path === "/v1/invoice_payments" ? "allocations" :
      path.startsWith("/v1/payment_intents/") ? "paymentIntent" : path.startsWith("/v1/charges/") ? "charge" : path === "/v1/refunds" ? "refunds" : null;
    if (!key || new URL(url).origin !== "https://api.stripe.com" || init.method !== "GET") throw new Error("Unexpected synthetic request.");
    if (options.beforeRead) await options.beforeRead(key, { values, env, config, calls });
    if (options.response) return options.response(key, values);
    return new Response(JSON.stringify(values[key]), { headers: { "content-type": "application/json" } });
  };
  return { config, env, apiKey: `sk_test_${"synthetic".repeat(4)}`, customerId, subscriptionId, clock, fetchImpl, calls, values,
    price, subscription, invoice, allocation, paymentIntent, charge,
    setTime: value => { at = new Date(value); },
    renew({ start: nextStart = subscription.items.data[0].current_period_end, end: nextEnd = periodEnd(nextStart), paid = true } = {}) {
      renewal += 1;
      invoice.id = `in_MembershipRenewal${renewal}`; subscription.latest_invoice = invoice.id;
      allocation.id = `inpay_MembershipRenewal${renewal}`; allocation.invoice = invoice.id;
      paymentIntent.id = `pi_MembershipRenewal${renewal}`; allocation.payment.payment_intent = paymentIntent.id;
      charge.id = `ch_MembershipRenewal${renewal}`; paymentIntent.latest_charge = charge.id; charge.payment_intent = paymentIntent.id;
      Object.assign(subscription.items.data[0], { current_period_start: nextStart, current_period_end: nextEnd });
      Object.assign(invoice, { billing_reason: "subscription_cycle", created: nextStart, status: paid ? "paid" : "open",
        amount_paid: paid ? amount : 0, amount_remaining: paid ? 0 : amount });
      Object.assign(invoice.lines.data[0].period, { start: nextStart, end: nextEnd });
      invoice.status_transitions.paid_at = paid ? nextStart + 5 : null;
      allocation.status_transitions.paid_at = paid ? nextStart + 5 : null;
      charge.created = nextStart + 4;
      subscription.status = paid ? "active" : "past_due";
      at = new Date((nextStart + 60) * 1000);
    }
  };
}
