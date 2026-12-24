import { createHash } from "node:crypto";
import { readShopperStripeMembershipPolicy, shopperStripeMembershipConfig } from "./shopper-stripe-membership-contracts.mjs";
import { SHOPPER_STRIPE_CHECKOUT_API_VERSION } from "./shopper-stripe-checkout-provider.mjs";

export const SHOPPER_STRIPE_MEMBERSHIP_PROVIDER_LIMITS = Object.freeze({ requests: 16, bodyBytes: 131072,
  requestMs: 5000, operationMs: 30000, evidenceAgeMs: 15000 });
const proofs = new WeakMap();
const fail = () => { throw new Error("Stripe membership evidence is unavailable."); };
const need = value => { if (!value) fail(); };
class GrantIneligible extends Error {}
const grant = value => { if (!value) throw new GrantIneligible(); };
const id = (value, prefix) => typeof value === "string" && value.length <= 191 && new RegExp(`^${prefix}_[A-Za-z0-9]+$`).test(value);
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const none = value => value == null || Array.isArray(value) && value.length === 0;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const time = value => { need(value instanceof Date && Number.isFinite(value.getTime())); return value.getTime(); };
const epoch = value => { need(Number.isSafeInteger(value) && value > 0 && value <= 253402300799); return value * 1000; };
const optionalEpoch = value => value == null ? null : epoch(value);
const testObject = (value, type, expectedId) => need(plain(value) && value.object === type && value.id === expectedId && value.livemode === false && !value.deleted);
const noConnect = value => grant(["application", "on_behalf_of", "transfer_data", "source_transfer", "application_fee",
  "application_fee_amount", "application_fee_percent"].every(key => value[key] == null));
const frozen = value => { if (value && typeof value === "object") { for (const child of Object.values(value)) frozen(child); Object.freeze(value); } return value; };
const list = (value, count) => {
  grant(value?.object === "list" && value.has_more === false && Array.isArray(value.data) && value.data.length === count &&
    (value.total_count === undefined || value.total_count === count)); return value.data;
};
const copySnapshot = value => frozen({ ...value, cancelAt: value.cancelAt === null ? null : new Date(value.cancelAt),
  canceledAt: value.canceledAt === null ? null : new Date(value.canceledAt), endedAt: value.endedAt === null ? null : new Date(value.endedAt),
  periodStart: value.periodStart === null ? null : new Date(value.periodStart),
  periodEnd: value.periodEnd === null ? null : new Date(value.periodEnd), observedAt: new Date(value.observedAt),
  paidInvoice: value.paidInvoice === null ? null : { ...value.paidInvoice, periodStart: new Date(value.paidInvoice.periodStart),
    periodEnd: new Date(value.paidInvoice.periodEnd), paidAt: new Date(value.paidInvoice.paidAt) } });

// Only this module can mint a proof. Returning a fresh copy on every read keeps
// Date.setTime() on a caller's projection from rewriting captured evidence.
export function readVerifiedShopperStripeMembership(proof, { config, customerId, subscriptionId, clock = () => new Date() } = {}) {
  try {
    const saved = proofs.get(proof); if (!saved) return null;
    const cfg = shopperStripeMembershipConfig.safeParse(config), at = time(clock());
    if (!cfg.success || !saved.valid() || !equal(cfg.data, saved.config) || customerId !== saved.value.customerId ||
      subscriptionId !== saved.value.subscriptionId || at < saved.value.observedAt ||
      at - saved.value.observedAt > SHOPPER_STRIPE_MEMBERSHIP_PROVIDER_LIMITS.evidenceAgeMs) return null;
    return copySnapshot(saved.value);
  } catch { return null; }
}

/** Read-only test provider. A paid Checkout status is never supplied here as
 * payment proof. Exact current invoice -> invoice payment -> successful card
 * intent -> captured unrefunded charge is independently retrieved. These are
 * bounded current observations, not an atomic Stripe or lifetime-ledger audit.
 * A restriction-only capability can stop/cap an existing bound membership when
 * grant eligibility changes; it contains no payment proof or extension right.
 */
export function createShopperStripeMembershipProvider({ env = {}, config, apiKey, fetchImpl = globalThis.fetch,
  clock = () => new Date() } = {}) {
  let cfg;
  try {
    cfg = shopperStripeMembershipConfig.parse(config);
    need(typeof apiKey === "string" && /^(sk|rk|rkcs)_test_[A-Za-z0-9]{16,}$/.test(apiKey) &&
      typeof fetchImpl === "function" && typeof clock === "function" && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0");
  } catch { fail(); }
  const enabled = () => readShopperStripeMembershipPolicy(env).enabled && equal(shopperStripeMembershipConfig.parse(config), cfg) &&
    process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0";
  const currency = cfg.currency.toLowerCase(), amount = cfg.unitAmountMinor;
  function validatePrice(price) {
    testObject(price, "price", cfg.priceId); noConnect(price);
    grant(price.product === cfg.productId && price.currency === currency && price.unit_amount === amount &&
      price.type === "recurring" && price.billing_scheme === "per_unit" && price.recurring?.interval === cfg.interval &&
      price.recurring.interval_count === 1 && price.recurring.usage_type === "licensed" && price.recurring.trial_period_days == null &&
      price.custom_unit_amount == null && price.transform_quantity == null && price.tiers_mode == null &&
      ["unspecified", "exclusive"].includes(price.tax_behavior) &&
      (price.unit_amount_decimal == null || price.unit_amount_decimal === String(amount)));
  }
  function subscriptionSnapshot(value, customerId, subscriptionId, at) {
    // Restriction authority comes from this exact test subscription, not from
    // whether its customer or latest payment can qualify for another grant.
    testObject(value, "subscription", subscriptionId);
    need(value.customer === customerId &&
      ["active", "past_due", "canceled", "unpaid", "paused", "incomplete", "incomplete_expired", "trialing"].includes(value.status) &&
      typeof value.cancel_at_period_end === "boolean");
    const created = epoch(value.created); need(created <= at);
    const cancelAt = optionalEpoch(value.cancel_at), canceledAt = optionalEpoch(value.canceled_at), endedAt = optionalEpoch(value.ended_at);
    need((canceledAt === null || canceledAt >= created && canceledAt <= at) &&
      (endedAt === null || endedAt >= created && endedAt <= at) && (cancelAt === null || cancelAt >= created) &&
      (value.status !== "canceled" || endedAt !== null) &&
      (!["active", "past_due"].includes(value.status) || endedAt === null) &&
      (value.latest_invoice == null || id(value.latest_invoice, "in")));
    let periodStart = null, periodEnd = null, itemId = null;
    // A terminal stop needs no billing period. A scheduled cap must have an
    // explicit date or an unambiguous single current item period; never infer it.
    if (["active", "past_due"].includes(value.status) && value.items?.object === "list" &&
        value.items.has_more === false && Array.isArray(value.items.data) && value.items.data.length === 1) {
      const item = value.items.data[0];
      need(item?.object === "subscription_item" && id(item.id, "si") && item.subscription === subscriptionId);
      periodStart = epoch(item.current_period_start); periodEnd = epoch(item.current_period_end); itemId = item.id;
      need(periodStart < periodEnd && (cancelAt === null || cancelAt <= periodEnd));
    }
    if (["active", "past_due"].includes(value.status) && value.cancel_at_period_end) need(cancelAt !== null || periodEnd !== null);
    return { accountId: cfg.accountId, customerId, subscriptionId, status: value.status,
      cancelAtPeriodEnd: value.cancel_at_period_end, cancelAt, canceledAt, endedAt, periodStart, periodEnd,
      invoiceId: value.latest_invoice || null, itemId };
  }
  function grantSubscription(value, sub) {
    noConnect(value);
    grant(value.currency === currency && value.collection_method === "charge_automatically" &&
      value.automatic_tax?.enabled === false && none(value.discounts) && none(value.default_tax_rates) &&
      value.pending_update == null && value.schedule == null && value.pause_collection == null);
    const item = list(value.items, 1)[0];
    need(item?.object === "subscription_item" && id(item.id, "si") && item.subscription === sub.subscriptionId);
    grant(item.quantity === 1 && none(item.tax_rates) && none(item.discounts) && item.price?.id === cfg.priceId);
    validatePrice(item.price);
    need(sub.periodStart !== null && sub.periodEnd !== null);
    // The invoice must also match both provider timestamps below. Keep the
    // legacy month cap and accept only a full annual term, including leap years.
    const days = (sub.periodEnd - sub.periodStart) / 86_400_000;
    grant(cfg.interval === "year" ? days === 365 || days === 366 : days <= 35);
    grant(value.trial_start == null && value.trial_end == null && item.current_trial == null);
  }
  function invoiceSnapshot(value, customerId, sub, at) {
    testObject(value, "invoice", sub.invoiceId);
    need(value.customer === customerId && ["draft", "open", "paid", "void", "uncollectible"].includes(value.status) &&
      value.parent?.type === "subscription_details" && value.parent.subscription_details?.subscription === sub.subscriptionId);
    noConnect(value);
    grant(value.currency === currency &&
      value.collection_method === "charge_automatically" && ["subscription_create", "subscription_cycle"].includes(value.billing_reason));
    if (value.status !== "paid") return { id: value.id, status: value.status, paid: null };
    grant(value.amount_paid === amount && value.amount_due === amount && value.total === amount && value.subtotal === amount &&
      value.amount_remaining === 0 && value.amount_overpaid === 0 && value.amount_shipping === 0 && value.starting_balance === 0 &&
      [null, 0].includes(value.ending_balance) && value.pre_payment_credit_notes_amount === 0 && value.post_payment_credit_notes_amount === 0 &&
      (value.amount_paid_off_stripe === undefined || value.amount_paid_off_stripe === 0) && value.paid_out_of_band !== true &&
      value.latest_revision == null && value.from_invoice == null && value.automatic_tax?.enabled === false &&
      none(value.discounts) && Array.isArray(value.total_discount_amounts) && value.total_discount_amounts.length === 0 &&
      Array.isArray(value.total_taxes) && value.total_taxes.length === 0);
    const line = list(value.lines, 1)[0];
    need(line.object === "line_item" && line.livemode === false &&
      line.parent?.type === "subscription_item_details" && line.parent.subscription_item_details.subscription === sub.subscriptionId &&
      line.parent.subscription_item_details.subscription_item === sub.itemId && (line.invoice === undefined || line.invoice === value.id));
    grant(line.currency === currency && line.amount === amount && line.quantity === 1 &&
      line.pricing?.type === "price_details" && line.pricing.price_details?.price === cfg.priceId && line.pricing.price_details?.product === cfg.productId &&
      line.parent.subscription_item_details?.proration === false && none(line.discounts) && none(line.discount_amounts) && none(line.pretax_credit_amounts) && none(line.taxes) &&
      (line.quantity_decimal === undefined || /^1(?:\.0{1,12})?$/.test(line.quantity_decimal)));
    const periodStart = epoch(line.period?.start), periodEnd = epoch(line.period?.end), paidAt = epoch(value.status_transitions?.paid_at);
    need(periodStart === sub.periodStart && periodEnd === sub.periodEnd && periodStart <= at && paidAt <= at && paidAt >= epoch(value.created));
    return { id: value.id, status: value.status, paid: { id: value.id, periodStart, periodEnd, paidAt, amountMinor: amount, currency: cfg.currency } };
  }
  return Object.freeze({ mode: "test", apiVersion: SHOPPER_STRIPE_CHECKOUT_API_VERSION,
    async inspectSubscription({ subscriptionId, customerId } = {}) {
      try {
        need(enabled() && id(subscriptionId, "sub") && id(customerId, "cus"));
        const started = time(clock()), wallStarted = performance.now(); let last = started, calls = 0;
        const guard = () => { const at = time(clock()); need(enabled() && at >= last && at - started <= 30000 &&
          performance.now() - wallStarted <= 30000); last = at; return at; };
        async function request(path) {
          let reader, response, timer; const controller = new AbortController();
          const deadline = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("timeout")); }, 5000); });
          try {
            guard(); need(++calls <= 16 && /^\/v1\/[A-Za-z0-9_/?=&]+$/.test(path));
            response = await Promise.race([fetchImpl(`https://api.stripe.com${path}`, { method: "GET", credentials: "omit", redirect: "manual",
              headers: { Authorization: `Bearer ${apiKey}`, "Stripe-Version": SHOPPER_STRIPE_CHECKOUT_API_VERSION, Accept: "application/json" }, signal: controller.signal }), deadline]);
            guard(); need(response.status === 200 && !response.redirected && !response.headers.get("location") &&
              /^application\/json(?:;|$)/i.test(response.headers.get("content-type") || ""));
            const length = response.headers.get("content-length"); need(length === null || /^\d+$/.test(length) && Number(length) <= 131072);
            reader = response.body?.getReader(); need(reader); const chunks = []; let size = 0;
            for (;;) { const item = await Promise.race([reader.read(), deadline]); guard(); if (item.done) break;
              size += item.value.byteLength; need(size <= 131072); chunks.push(item.value); }
            const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); guard(); return value;
          } finally {
            clearTimeout(timer); controller.abort();
            if (reader) { void reader.cancel().catch(() => {}); reader.releaseLock(); }
            else void response?.body?.cancel().catch(() => {});
          }
        }
        const account = await request("/v1/account"); need(account?.object === "account" && account.id === cfg.accountId && !account.deleted);
        const subscription = await request(`/v1/subscriptions/${subscriptionId}`);
        const sub = subscriptionSnapshot(subscription, customerId, subscriptionId, guard());
        const stopped = !["active", "past_due"].includes(sub.status);
        const canRestrict = stopped || sub.cancelAtPeriodEnd || sub.cancelAt !== null;
        let invoice = null, chargeId = null, chargeSnapshot = null, allocationSnapshot = null;
        let restrictionOnly = stopped;
        // Only explicitly classified grant-eligibility failures may fall back
        // to an already verified stop/cap. Identity, transport, configuration,
        // clock and gate failures always abort. Restriction proof never pays.
        try {
          if (!stopped) {
            grantSubscription(subscription, sub);
            const customer = await request(`/v1/customers/${customerId}`); testObject(customer, "customer", customerId);
            grant(customer.balance === 0 && customer.cash_balance == null && (customer.currency == null || customer.currency === currency) &&
              (customer.invoice_credit_balance == null || Object.values(customer.invoice_credit_balance).every(value => value === 0)) &&
              none(customer.discount) && none(customer.discounts));
            validatePrice(await request(`/v1/prices/${cfg.priceId}`));
          }
        if (!stopped && sub.invoiceId) {
          invoice = invoiceSnapshot(await request(`/v1/invoices/${sub.invoiceId}`), customerId, sub, guard());
          if (invoice.paid) {
            const allocations = await request(`/v1/invoice_payments?invoice=${sub.invoiceId}&limit=2`), allocation = list(allocations, 1)[0];
            need(id(allocation.id, "inpay")); testObject(allocation, "invoice_payment", allocation.id);
            need(allocation.invoice === sub.invoiceId);
            grant(allocation.payment?.type === "payment_intent");
            need(id(allocation.payment.payment_intent, "pi"));
            grant(allocation.status === "paid" && allocation.amount_paid === amount && allocation.amount_requested === amount &&
              allocation.currency === currency && allocation.is_default === true &&
              id(allocation.payment.payment_intent, "pi") && epoch(allocation.status_transitions?.paid_at) === invoice.paid.paidAt);
            allocationSnapshot = JSON.stringify(allocations);
            const intentId = allocation.payment.payment_intent, intent = await request(`/v1/payment_intents/${intentId}`);
            testObject(intent, "payment_intent", intentId); need(intent.customer === customerId); noConnect(intent);
            grant(intent.status === "succeeded" && intent.currency === currency && intent.amount === amount &&
              intent.amount_received === amount && intent.amount_capturable === 0 && ["automatic", "automatic_async"].includes(intent.capture_method) &&
              Array.isArray(intent.payment_method_types) && intent.payment_method_types.length === 1 && intent.payment_method_types[0] === "card" && id(intent.latest_charge, "ch"));
            chargeId = intent.latest_charge;
            const readCharge = value => {
              testObject(value, "charge", chargeId); need(value.customer === customerId && value.payment_intent === intentId); noConnect(value);
              grant(value.currency === currency && value.status === "succeeded" &&
                value.paid === true && value.captured === true && value.disputed === false && value.refunded === false && value.review == null &&
                value.failure_code == null && value.failure_balance_transaction == null && value.amount === amount && value.amount_captured === amount &&
                value.amount_refunded === 0 && value.payment_method_details?.type === "card" && epoch(value.created) <= invoice.paid.paidAt);
              return JSON.stringify({ id: value.id, amount: value.amount, amountCaptured: value.amount_captured, refunded: value.amount_refunded, disputed: value.disputed,
                paid: value.paid, captured: value.captured, status: value.status, created: value.created });
            };
            chargeSnapshot = readCharge(await request(`/v1/charges/${chargeId}`));
            list(await request(`/v1/refunds?charge=${chargeId}&limit=1`), 0);
            // Repeat material reads to detect an observed cancellation/refund
            // during the fetch sequence; this is not an atomic provider lock.
            need(readCharge(await request(`/v1/charges/${chargeId}`)) === chargeSnapshot);
            need(JSON.stringify(await request(`/v1/invoice_payments?invoice=${sub.invoiceId}&limit=2`)) === allocationSnapshot);
          }
          need(equal(invoiceSnapshot(await request(`/v1/invoices/${sub.invoiceId}`), customerId, sub, guard()), invoice));
        }
        } catch (error) {
          if (!(error instanceof GrantIneligible) || !canRestrict) throw error;
          restrictionOnly = true; invoice = null;
        }
        const finalSubscription = await request(`/v1/subscriptions/${subscriptionId}`);
        need(equal(subscriptionSnapshot(finalSubscription, customerId, subscriptionId, guard()), sub));
        if (!restrictionOnly) {
          try { grantSubscription(finalSubscription, sub); }
          catch (error) {
            if (!(error instanceof GrantIneligible) || !canRestrict) throw error;
            restrictionOnly = true; invoice = null;
          }
        }
        if (canRestrict && !invoice?.paid) restrictionOnly = true;
        const observedAt = guard(), value = { accountId: sub.accountId, customerId, subscriptionId, status: sub.status,
          cancelAtPeriodEnd: sub.cancelAtPeriodEnd, cancelAt: sub.cancelAt, canceledAt: sub.canceledAt, endedAt: sub.endedAt,
          periodStart: sub.periodStart, periodEnd: sub.periodEnd, observedAt, restrictionOnly,
          paidInvoice: restrictionOnly ? null : invoice?.paid || null };
        value.digest = createHash("sha256").update(JSON.stringify(value)).digest("hex");
        const proof = Object.freeze({}), proofWallTime = performance.now();
        proofs.set(proof, { config: cfg, value: frozen(value), valid: () => { const at = guard(); return at >= observedAt && at - observedAt <= 15000 && performance.now() - proofWallTime <= 15000; } });
        return proof;
      } catch { fail(); }
    }
  });
}
