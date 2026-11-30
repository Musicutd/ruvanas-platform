import { createShopperStripeTestAdapter, SHOPPER_STRIPE_API_VERSION } from '../../lib/retail-rewards/shopper-stripe-test-adapter.mjs';
// Synthetic test-only Stripe records. No credentials, provider requests or hosted records.
export const NOW = new Date("2026-11-29T12:00:00.000Z"), PAID = Date.parse("2026-11-20T12:00:00.000Z") / 1000;
const REFUNDED = PAID + 86400;
export const ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED: "true" };
export const BINDING = { shopperId: "shopper-one", stripeAccountId: "acct_One", customerId: "cus_One", subscriptionId: "sub_One",
  priceId: "price_One", productId: "prod_One", historyStartsAt: "2026-01-01T00:00:00.000Z" };
export const list = data => ({ object: "list", has_more: false, data });
export function fixture({ refund = false, full = false } = {}) {
  const values = {
    account: { id: "acct_One", object: "account" },
    event: { id: "evt_One", object: "event", livemode: false, api_version: SHOPPER_STRIPE_API_VERSION,
      created: refund ? REFUNDED : PAID, type: refund ? "refund.created" : "invoice.payment_succeeded",
      data: { object: refund ? null : { id: "in_One", object: "invoice", livemode: false } } },
    invoice: { id: "in_One", object: "invoice", livemode: false, customer: "cus_One", status: "paid", currency: "eur",
      billing_reason: "subscription_cycle", collection_method: "charge_automatically",
      parent: { type: "subscription_details", subscription_details: { subscription: "sub_One" } },
      amount_paid: 1500, amount_due: 1500, total: 1500, amount_remaining: 0, amount_overpaid: 0, amount_shipping: 0,
      starting_balance: 0, ending_balance: 0, pre_payment_credit_notes_amount: 0, post_payment_credit_notes_amount: 0,
      total_discount_amounts: [], total_taxes: [], created: PAID - 50, status_transitions: { paid_at: PAID },
      lines: list([{ id: "il_One", object: "line_item", livemode: false, currency: "eur", amount: 1500, quantity: 1,
        parent: { type: "subscription_item_details", subscription_item_details: { proration: false } },
        pricing: { type: "price_details", price_details: { price: "price_One", product: "prod_One" } } }]) },
    subscription: { id: "sub_One", object: "subscription", livemode: false, customer: "cus_One", status: "active" },
    price: { id: "price_One", object: "price", livemode: false, type: "recurring", product: "prod_One", currency: "eur", unit_amount: 1500 },
    payments: list([{ id: "inpay_One", object: "invoice_payment", livemode: false, invoice: "in_One", status: "paid",
      amount_paid: 1500, amount_requested: 1500, currency: "eur", payment: { type: "payment_intent", payment_intent: "pi_One" },
      status_transitions: { paid_at: PAID } }]),
    intent: { id: "pi_One", object: "payment_intent", livemode: false, customer: "cus_One", currency: "eur", status: "succeeded",
      amount: 1500, amount_received: 1500, amount_capturable: 0, capture_method: "automatic", latest_charge: "ch_One",
      client_secret: "must-not-return-client-secret" },
    charge: { id: "ch_One", object: "charge", livemode: false, customer: "cus_One", currency: "eur", payment_intent: "pi_One",
      status: "succeeded", paid: true, captured: true, disputed: false, amount: 1500, amount_captured: 1500,
      amount_refunded: refund ? full ? 1500 : 500 : 0, payment_method_details: { type: "card", card: { last4: "4242" } }, created: PAID - 10 },
    refund: { id: "re_One", object: "refund", status: "succeeded", charge: "ch_One", payment_intent: "pi_One", amount: full ? 1500 : 500,
      currency: "eur", created: REFUNDED }
  };
  if (refund) values.event.data.object = structuredClone(values.refund);
  const calls = [];
  const mapping = { retrieveAccount: "account", retrieveEvent: "event", retrieveInvoice: "invoice", retrieveSubscription: "subscription",
    retrievePrice: "price", listInvoicePayments: "payments", retrievePaymentIntent: "intent", retrieveCharge: "charge", retrieveRefund: "refund" };
  const client = { mode: "test", apiVersion: SHOPPER_STRIPE_API_VERSION };
  for (const [method, key] of Object.entries(mapping)) client[method] = async (...args) => { calls.push([method, ...args]); return structuredClone(values[key]); };
  const request = { eventId: "evt_One", binding: { ...BINDING }, ...(refund ? { invoiceId: "in_One" } : {}) };
  return { values, calls, client, request, inspect: (env = ON) => createShopperStripeTestAdapter({ env, readClient: client, clock: () => NOW }).inspectEvent(request) };
}
