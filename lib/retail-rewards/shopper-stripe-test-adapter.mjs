import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { readShopperPaymentLedgerPolicy, shopperPaymentIso } from "./shopper-payment-ledger-contracts.mjs";

// Pinned against Stripe's official API reference on 29 November 2026.
export const SHOPPER_STRIPE_API_VERSION = "2026-11-18.endive";
export const SHOPPER_STRIPE_MAX_REQUESTS = 12;
const MAX_BODY_BYTES = 131072, REQUEST_TIMEOUT_MS = 5000, OPERATION_TIMEOUT_MS = 20000;
const stripeId = prefix => z.string().max(80).regex(new RegExp(`^${prefix}_[A-Za-z0-9]+$`));
const ids = { event: stripeId("evt"), invoice: stripeId("in"), subscription: stripeId("sub"), price: stripeId("price"),
  intent: stripeId("pi"), charge: stripeId("ch"), refund: stripeId("re"), account: stripeId("acct"), customer: stripeId("cus") };
const currency = z.enum(["eur", "usd", "gbp", "cad"]);
const amount = z.number().int().positive().max(100_000_000);
const seconds = z.number().int().nonnegative().max(253402300799);
export const shopperStripeTestBindingInput = z.object({ shopperId: rewardIdSchema,
  stripeAccountId: ids.account, customerId: ids.customer, subscriptionId: ids.subscription,
  priceId: ids.price, productId: stripeId("prod"), historyStartsAt: shopperPaymentIso }).strict();
const requestSchema = z.object({ eventId: ids.event, binding: shopperStripeTestBindingInput, invoiceId: ids.invoice.optional() }).strict();

export function readShopperStripeTestPolicy(env = {}) {
  try {
    const parent = readShopperPaymentLedgerPolicy(env), flag = env.RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED;
    if (!parent.valid || ![undefined, "true", "false"].includes(flag)) return { valid: false, enabled: false };
    return { valid: true, enabled: parent.enabled && flag === "true" };
  } catch { return { valid: false, enabled: false }; }
}

const fail = () => { throw new Error("Stripe test evidence is unavailable."); };
const requireValue = value => { if (!value) fail(); };
const finiteTime = value => { const n = value?.getTime?.(); if (!Number.isFinite(n)) fail(); return n; };
const object = (value, type, id) => {
  requireValue(value && typeof value === "object" && !Array.isArray(value) && value.object === type && value.id === id && !value.deleted);
  return value;
};
const testObject = (value, type, id) => { object(value, type, id); requireValue(value.livemode === false); return value; };
const timestamp = (value, observed) => {
  const n = seconds.parse(value) * 1000;
  requireValue(n <= observed); return new Date(n).toISOString();
};
const noConnect = value => requireValue(["application", "on_behalf_of", "transfer_data", "source_transfer", "application_fee", "application_fee_amount"]
  .every(name => value[name] === undefined || value[name] === null));
const listOne = value => {
  requireValue(value?.object === "list" && value.has_more === false && Array.isArray(value.data) && value.data.length === 1);
  requireValue(value.total_count === undefined || value.total_count === 1);
  return value.data[0];
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Fixed-host, read-only Stripe REST client. It accepts only test/sandbox keys,
 * never follows redirects, retries, posts, creates customers or logs bodies.
 * fetchImpl is a trusted test seam; do not take it or secretKey from HTTP input.
 * Construction does not make a network request or discover credentials.
 */
export function createShopperStripeTestReadClient({ secretKey, fetchImpl = globalThis.fetch, signal } = {}) {
  if (typeof secretKey !== "string" || !/^(sk|rk|rkcs)_test_[A-Za-z0-9]{16,}$/.test(secretKey) || typeof fetchImpl !== "function" ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") fail();
  async function get(path, query) {
    let response, reader;
    try {
      requireValue(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0");
      const url = new URL(path, "https://api.stripe.com");
      if (query) for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      response = await fetchImpl(url.href, { method: "GET", redirect: "manual", credentials: "omit", cache: "no-store",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: {
          Authorization: `Bearer ${secretKey}`, "Stripe-Version": SHOPPER_STRIPE_API_VERSION, Accept: "application/json"
        } });
      requireValue(response.status === 200 && !response.redirected && !response.headers.get("location") &&
        /^application\/json(?:;|$)/i.test(response.headers.get("content-type") || ""));
      const length = response.headers.get("content-length");
      requireValue(length === null || /^\d+$/.test(length) && Number(length) <= MAX_BODY_BYTES);
      reader = response.body?.getReader(); requireValue(reader);
      const chunks = []; let bytes = 0;
      for (;;) {
        const item = await reader.read(); if (item.done) break;
        bytes += item.value.byteLength; requireValue(bytes <= MAX_BODY_BYTES); chunks.push(item.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch { fail(); }
    finally {
      if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      else await response?.body?.cancel().catch(() => {});
    }
  }
  const retrieve = (schema, collection) => value => get(`/v1/${collection}/${schema.parse(value)}`);
  const page = (collection, field, schema, cursorSchema, extra = {}) => input => {
    const value = z.object({ [field]: schema, startingAfter: cursorSchema.optional() }).strict().parse(input);
    return get(`/v1/${collection}`, { [field === "customerId" ? "customer" : field === "chargeId" ? "charge" : "invoice"]: value[field],
      limit: "10", ...extra, ...(value.startingAfter ? { starting_after: value.startingAfter } : {}) });
  };
  return Object.freeze({ mode: "test", apiVersion: SHOPPER_STRIPE_API_VERSION,
    retrieveAccount: () => get("/v1/account"),
    retrieveCustomer: retrieve(ids.customer, "customers"),
    retrieveTestClock: retrieve(stripeId("clock"), "test_helpers/test_clocks"),
    retrieveEvent: retrieve(ids.event, "events"), retrieveInvoice: retrieve(ids.invoice, "invoices"),
    retrieveSubscription: retrieve(ids.subscription, "subscriptions"), retrievePrice: retrieve(ids.price, "prices"),
    retrievePaymentIntent: retrieve(ids.intent, "payment_intents"), retrieveCharge: retrieve(ids.charge, "charges"),
    retrieveRefund: retrieve(ids.refund, "refunds"),
    listInvoicePayments: invoiceId => get("/v1/invoice_payments", { invoice: ids.invoice.parse(invoiceId), limit: "2" }),
    // History audit uses unfiltered all-page resource lists, never Events or Search
    // as a complete history. Customer scope includes test-clock invoices.
    listInvoices: page("invoices", "customerId", ids.customer, ids.invoice),
    listCharges: page("charges", "customerId", ids.customer, ids.charge),
    listSubscriptions: page("subscriptions", "customerId", ids.customer, ids.subscription, { status: "all" }),
    listRefunds: page("refunds", "chargeId", ids.charge, ids.refund),
    listInvoicePaymentsPage: page("invoice_payments", "invoiceId", ids.invoice, stripeId("inpay"))
  });
}

/** Internal, PARTIAL event intake only. Binding must come from trusted local
 * configuration for an existing shopper, never provider metadata or request JSON.
 * RetrieveEvent authenticates the event through Stripe; no unsigned webhook
 * object is accepted. No claim of complete history or savings reconciliation is
 * made: Stripe's event endpoint is bounded to recent events, not all payments.
 */
export function createShopperStripeTestAdapter({ env = {}, readClient, clock = () => new Date() } = {}) {
  const enabled = () => readShopperStripeTestPolicy(env).enabled;
  return Object.freeze({ async inspectEvent(input) {
    if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) return rewardsDenied("INVALID_REQUEST");
    try {
      requireValue(readClient?.mode === "test" && readClient.apiVersion === SHOPPER_STRIPE_API_VERSION);
      const { eventId, binding } = parsed.data, started = finiteTime(clock()); let requests = 0;
      const guard = () => {
        if (!enabled()) throw new Error("closed");
        const at = finiteTime(clock()); requireValue(at >= started && at - started <= OPERATION_TIMEOUT_MS); return at;
      };
      async function read(method, ...args) {
        guard(); requireValue(++requests <= SHOPPER_STRIPE_MAX_REQUESTS && typeof readClient[method] === "function");
        const result = await readClient[method](...args); guard(); return result;
      }
      const account = object(await read("retrieveAccount"), "account", binding.stripeAccountId);
      requireValue(account.id === binding.stripeAccountId);
      const event = testObject(await read("retrieveEvent", eventId), "event", eventId);
      requireValue(event.api_version === SHOPPER_STRIPE_API_VERSION && !event.account && !event.context);
      timestamp(event.created, guard());
      const isRefund = event.type === "refund.created";
      requireValue(isRefund || ["invoice.payment_succeeded", "invoice.paid"].includes(event.type));
      let refund, snapshot, invoiceId;
      if (isRefund) {
        snapshot = event.data?.object; const refundId = ids.refund.parse(snapshot?.id);
        object(snapshot, "refund", refundId);
        // created is not a settlement time for refunds pending at creation. Such
        // later transitions need a separate stable settlement-time design.
        requireValue(snapshot.status === "succeeded" && (snapshot.livemode === undefined || snapshot.livemode === false));
        refund = object(await read("retrieveRefund", refundId), "refund", refundId);
        requireValue(refund.status === "succeeded" && (refund.livemode === undefined || refund.livemode === false));
        invoiceId = ids.invoice.parse(parsed.data.invoiceId);
      } else {
        invoiceId = ids.invoice.parse(event.data?.object?.id);
        requireValue(event.data?.object?.object === "invoice" && event.data.object.livemode === false &&
          (!parsed.data.invoiceId || parsed.data.invoiceId === invoiceId));
      }
      const invoice = testObject(await read("retrieveInvoice", invoiceId), "invoice", invoiceId);
      const code = currency.parse(invoice.currency), paid = amount.parse(invoice.amount_paid);
      requireValue(invoice.customer === binding.customerId && invoice.status === "paid" &&
        ["subscription_create", "subscription_cycle"].includes(invoice.billing_reason) &&
        invoice.collection_method === "charge_automatically" && invoice.parent?.type === "subscription_details" &&
        invoice.parent.subscription_details?.subscription === binding.subscriptionId &&
        invoice.amount_due === paid && invoice.total === paid && invoice.amount_remaining === 0 && invoice.amount_overpaid === 0 &&
        invoice.amount_shipping === 0 && invoice.starting_balance === 0 && [null, 0].includes(invoice.ending_balance) &&
        invoice.pre_payment_credit_notes_amount === 0 && invoice.post_payment_credit_notes_amount === 0 &&
        (invoice.amount_paid_off_stripe === undefined || invoice.amount_paid_off_stripe === 0) &&
        invoice.latest_revision == null && invoice.from_invoice == null &&
        Array.isArray(invoice.total_discount_amounts) && invoice.total_discount_amounts.length === 0 &&
        Array.isArray(invoice.total_taxes) && invoice.total_taxes.length === 0);
      noConnect(invoice);
      const line = listOne(invoice.lines);
      requireValue(line.object === "line_item" && line.livemode === false && line.currency === code && line.amount === paid &&
        line.quantity === 1 && line.pricing?.type === "price_details" && line.pricing.price_details?.price === binding.priceId &&
        line.pricing.price_details?.product === binding.productId && line.parent?.type === "subscription_item_details" &&
        line.parent.subscription_item_details?.proration === false &&
        (line.invoice === undefined || line.invoice === invoiceId) &&
        (line.parent.subscription_item_details.subscription === undefined || line.parent.subscription_item_details.subscription === binding.subscriptionId) &&
        (line.quantity_decimal === undefined || typeof line.quantity_decimal === "string" && /^1(?:\.0{1,12})?$/.test(line.quantity_decimal)));
      const subscription = testObject(await read("retrieveSubscription", binding.subscriptionId), "subscription", binding.subscriptionId);
      requireValue(subscription.customer === binding.customerId); noConnect(subscription);
      const price = testObject(await read("retrievePrice", binding.priceId), "price", binding.priceId);
      requireValue(price.type === "recurring" && price.product === binding.productId && price.currency === code && price.unit_amount === paid);
      const allocation = listOne(await read("listInvoicePayments", invoiceId));
      testObject(allocation, "invoice_payment", stripeId("inpay").parse(allocation.id));
      requireValue(allocation.invoice === invoiceId && allocation.status === "paid" && allocation.amount_paid === paid &&
        allocation.amount_requested === paid && allocation.currency === code && allocation.payment?.type === "payment_intent");
      const intentId = ids.intent.parse(allocation.payment.payment_intent);
      const intent = testObject(await read("retrievePaymentIntent", intentId), "payment_intent", intentId);
      requireValue(intent.customer === binding.customerId && intent.status === "succeeded" && intent.currency === code &&
        intent.amount_received === paid && intent.amount === paid && intent.amount_capturable === 0 &&
        ["automatic", "automatic_async"].includes(intent.capture_method)); noConnect(intent);
      const chargeId = ids.charge.parse(intent.latest_charge);
      function paymentFromCharge(value) {
        const charge = testObject(value, "charge", chargeId); noConnect(charge);
        requireValue(charge.customer === binding.customerId && charge.payment_intent === intentId && charge.currency === code &&
          charge.status === "succeeded" && charge.paid === true && charge.captured === true && charge.disputed === false &&
          charge.review == null && charge.failure_code == null && charge.failure_balance_transaction == null &&
          charge.amount === paid && charge.amount_captured === paid &&
          Number.isInteger(charge.amount_refunded) && charge.amount_refunded >= 0 && charge.amount_refunded <= paid &&
          charge.payment_method_details?.type === "card");
        return charge;
      }
      const charge = paymentFromCharge(await read("retrieveCharge", chargeId));
      const settledAt = timestamp(allocation.status_transitions?.paid_at, guard());
      requireValue(settledAt === timestamp(invoice.status_transitions?.paid_at, guard()) && settledAt >= binding.historyStartsAt &&
        settledAt >= timestamp(charge.created, guard()) && settledAt >= timestamp(invoice.created, guard()));
      if (!isRefund) requireValue(settledAt <= timestamp(event.created, guard()));
      const payment = { externalEventId: `payment:${chargeId}`, paymentRef: chargeId, kind: "PAYMENT", currency: code.toUpperCase(),
        amountMinor: paid, settledAt, originalPaymentExternalEventId: null };
      const events = [payment];
      if (isRefund) {
        noConnect(refund);
        requireValue(refund.source_transfer_reversal == null && refund.transfer_reversal == null && refund.failure_balance_transaction == null &&
          refund.charge === chargeId && refund.payment_intent === intentId && refund.currency === code &&
          (refund.customer == null || refund.customer === binding.customerId) &&
          amount.parse(refund.amount) <= paid && charge.amount_refunded >= refund.amount &&
          ["charge", "payment_intent", "amount", "currency", "created", "status"].every(key => snapshot[key] === refund[key]));
        const refundedAt = timestamp(refund.created, guard());
        requireValue(refundedAt >= settledAt && refundedAt <= timestamp(event.created, guard()));
        events.push({ externalEventId: `refund:${refund.id}`, paymentRef: chargeId, kind: "REFUND", currency: code.toUpperCase(),
          amountMinor: refund.amount, settledAt: refundedAt, originalPaymentExternalEventId: payment.externalEventId });
        const finalRefund = object(await read("retrieveRefund", refund.id), "refund", refund.id);
        requireValue(["charge", "payment_intent", "amount", "currency", "created", "status", "failure_balance_transaction", "source_transfer_reversal", "transfer_reversal"]
          .every(key => finalRefund[key] === refund[key]));
      }
      const finalCharge = paymentFromCharge(await read("retrieveCharge", chargeId));
      requireValue(same({ amount: finalCharge.amount, refunded: finalCharge.amount_refunded }, { amount: charge.amount, refunded: charge.amount_refunded }));
      guard();
      return Object.freeze({ ok: true, source: "STRIPE_TEST", externalAccountRef: `${binding.stripeAccountId}:${binding.customerId}`,
        shopperId: binding.shopperId, historyStartsAt: binding.historyStartsAt, apiVersion: SHOPPER_STRIPE_API_VERSION,
        coverage: "PARTIAL_EVENT_ONLY", eventId, events, requestCount: requests });
    } catch { return rewardsDenied(enabled() ? "UNAVAILABLE" : "FEATURE_DISABLED"); }
  } });
}
