import { readShopperStripeBillingPolicy } from "./shopper-stripe-billing-contracts.mjs";
import { parseShopperStripeCheckoutUrl } from "./shopper-stripe-checkout-url.mjs";

export const SHOPPER_STRIPE_CHECKOUT_API_VERSION = "2026-11-18.endive";
const MAX_BODY_BYTES = 131072, REQUEST_TIMEOUT_MS = 5000, OPERATION_TIMEOUT_MS = 30_000;
const fail = () => { throw new Error("Stripe Checkout is unavailable."); };
const expect = value => { if (!value) fail(); };
const id = (value, prefix) => typeof value === "string" && value.length <= 191 && new RegExp(`^${prefix}_[A-Za-z0-9]+$`).test(value);
const internalId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/.test(value);
const dateMs = value => { expect(value instanceof Date && Number.isFinite(value.getTime())); return value.getTime(); };
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const testObject = (value, type, expectedId) => expect(plain(value) && value.object === type &&
  value.id === expectedId && value.livemode === false && !value.deleted);
const noConnect = value => expect(["application", "on_behalf_of", "transfer_data", "application_fee_amount"]
  .every(key => value[key] == null));
const none = value => value == null || Array.isArray(value) && value.length === 0;
function configuredUrl(value) {
  expect(typeof value === "string" && value.length <= 2048);
  const url = new URL(value);
  expect((url.protocol === "https:" || url.protocol === "http:" && url.hostname === "127.0.0.1") &&
    !url.username && !url.password && !url.hash);
  const query = [...url.searchParams];
  expect(query.length === 0 || query.length === 1 && query[0][0] === "billing" && ["return", "cancel"].includes(query[0][1]));
  return url;
}
function checkoutUrl(value, sessionId) {
  const url = parseShopperStripeCheckoutUrl(value, sessionId);
  expect(url !== null);
  return url;
}

/** Test-only, fixed-host provider. Trusted configuration chooses the account,
 * recurring price and return URLs. No caller-supplied price, amount or redirect
 * is accepted. No customer/subscription/refund or live-key API is available.
 * Durable attempts own the idempotency key and expiry outside this module. */
export function createShopperStripeCheckoutProvider({ env = {}, apiKey, accountId, priceId, productId,
  currency, unitAmountMinor, interval = "month", successUrl, cancelUrl, fetchImpl = globalThis.fetch, clock = () => new Date() } = {}) {
  let success, cancel;
  try {
    expect(["EUR", "USD", "GBP"].includes(currency) && ["month", "year"].includes(interval));
    currency = currency.toLowerCase();
    expect(typeof apiKey === "string" && /^(sk|rk|rkcs)_test_[A-Za-z0-9]{16,}$/.test(apiKey) &&
      id(accountId, "acct") && id(priceId, "price") && id(productId, "prod") &&
      ["eur", "usd", "gbp", "cad"].includes(currency) && Number.isSafeInteger(unitAmountMinor) &&
      unitAmountMinor > 0 && unitAmountMinor <= 100_000_000 && typeof fetchImpl === "function" && typeof clock === "function" &&
      process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0");
    success = configuredUrl(successUrl); cancel = configuredUrl(cancelUrl);
    expect(success.origin === cancel.origin && success.href !== cancel.href);
  } catch { fail(); }
  const enabled = () => readShopperStripeBillingPolicy(env).enabled === true;
  function operation() {
    const started = dateMs(clock()); let requests = 0;
    const guard = () => { const at = dateMs(clock()); expect(enabled() && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0" &&
      at >= started && at - started <= OPERATION_TIMEOUT_MS); return at; };
    async function request(path, { method = "GET", body, idempotencyKey } = {}) {
      let response, reader;
      try {
        guard(); expect(++requests <= 7 && /^\/v1\//.test(path));
        const headers = { Authorization: `Bearer ${apiKey}`, "Stripe-Version": SHOPPER_STRIPE_CHECKOUT_API_VERSION, Accept: "application/json" };
        if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
        if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
        response = await fetchImpl(`https://api.stripe.com${path}`, { method, body: body?.toString(), headers,
          credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        guard(); expect(response.status === 200 && !response.redirected && !response.headers.get("location") &&
          /^application\/json(?:;|$)/i.test(response.headers.get("content-type") || ""));
        const length = response.headers.get("content-length");
        expect(length === null || /^\d+$/.test(length) && Number(length) <= MAX_BODY_BYTES);
        reader = response.body?.getReader(); expect(reader);
        const chunks = []; let size = 0;
        for (;;) { const item = await reader.read(); guard(); if (item.done) break;
          size += item.value.byteLength; expect(size <= MAX_BODY_BYTES); chunks.push(item.value); }
        const result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
        guard(); return result;
      } catch { fail(); }
      finally {
        if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        else await response?.body?.cancel().catch(() => {});
      }
    }
    async function accountAndCustomer(customerId, activePrice) {
      expect(id(customerId, "cus")); guard();
      const account = await request("/v1/account");
      expect(plain(account) && account.object === "account" && account.id === accountId && !account.deleted);
      const customer = await request(`/v1/customers/${customerId}`); testObject(customer, "customer", customerId);
      expect((customer.currency == null || customer.currency === currency) && customer.balance === 0 &&
        none(customer.discount) && none(customer.discounts));
      const price = await request(`/v1/prices/${priceId}`); validatePrice(price, activePrice);
      return customer;
    }
    return { guard, request, accountAndCustomer };
  }
  function validatePrice(price, active) {
    testObject(price, "price", priceId);
    expect((!active || price.active === true) && price.product === productId && price.currency === currency &&
      price.unit_amount === unitAmountMinor && price.type === "recurring" && price.billing_scheme === "per_unit" &&
      price.recurring?.interval === interval && price.recurring.interval_count === 1 && price.recurring.usage_type === "licensed" &&
      price.recurring.trial_period_days == null && price.recurring.meter == null &&
      price.custom_unit_amount == null && price.transform_quantity == null && price.tiers_mode == null &&
      ["unspecified", "exclusive"].includes(price.tax_behavior) &&
      (price.unit_amount_decimal == null || price.unit_amount_decimal === String(unitAmountMinor)));
  }
  async function sessionDto(op, value, { customerId, attemptId, sessionId, expiresAt, creating = false }) {
    expect(id(value?.id, "cs_test")); testObject(value, "checkout.session", sessionId || value.id); noConnect(value);
    expect(value.mode === "subscription" && value.customer === customerId && value.client_reference_id === attemptId &&
      value.metadata?.ruvanasCheckoutAttempt === attemptId && value.currency === currency &&
      value.amount_subtotal === unitAmountMinor && value.amount_total === unitAmountMinor &&
      value.total_details?.amount_discount === 0 && value.total_details.amount_tax === 0 && value.total_details.amount_shipping === 0 &&
      value.automatic_tax?.enabled === false && value.allow_promotion_codes !== true && none(value.discounts) &&
      value.adaptive_pricing?.enabled !== true && value.recovered_from == null && value.after_expiration == null &&
      value.success_url === success.href && value.cancel_url === cancel.href &&
      Array.isArray(value.payment_method_types) && value.payment_method_types.length === 1 && value.payment_method_types[0] === "card" &&
      ["open", "complete", "expired"].includes(value.status) && ["unpaid", "paid"].includes(value.payment_status) &&
      Number.isSafeInteger(value.expires_at) && value.expires_at > 0 &&
      Number.isSafeInteger(value.created) && value.created >= 0 && value.created * 1000 <= op.guard() &&
      value.expires_at > value.created && value.expires_at - value.created <= 86400);
    expect(!creating || value.expires_at * 1000 === dateMs(expiresAt));
    if (value.status === "open") expect(value.payment_status === "unpaid" && value.subscription == null && value.expires_at * 1000 > op.guard());
    if (value.status === "expired") expect(value.payment_status === "unpaid" && value.subscription == null);
    if (value.status === "complete") expect(id(value.subscription, "sub"));
    const lines = await op.request(`/v1/checkout/sessions/${value.id}/line_items?limit=2`);
    expect(lines?.object === "list" && lines.has_more === false && Array.isArray(lines.data) && lines.data.length === 1 &&
      (lines.total_count === undefined || lines.total_count === 1));
    const line = lines.data[0];
    expect(line.object === "item" && line.quantity === 1 && line.currency === currency &&
      line.amount_subtotal === unitAmountMinor && line.amount_total === unitAmountMinor && line.amount_discount === 0 && line.amount_tax === 0 &&
      none(line.discounts) && none(line.taxes)); validatePrice(line.price, false);
    const url = value.status === "open" ? checkoutUrl(value.url, value.id) : null;
    expect(value.status === "open" || value.url == null);
    op.guard(); return Object.freeze({ sessionId: value.id, url, customerId, expiresAt: new Date(value.expires_at * 1000),
      status: value.status, paymentStatus: value.payment_status, subscriptionId: value.subscription || null });
  }
  async function safely(run) { try { expect(enabled()); return await run(); } catch { fail(); } }
  return Object.freeze({
    mode: "test", apiVersion: SHOPPER_STRIPE_CHECKOUT_API_VERSION,
    preflightCustomer: ({ customerId } = {}) => safely(async () => {
      const op = operation(); await op.accountAndCustomer(customerId, true);
      const subscriptions = await op.request(`/v1/subscriptions?customer=${customerId}&status=all&limit=2`);
      expect(subscriptions?.object === "list" && subscriptions.has_more === false && Array.isArray(subscriptions.data) && subscriptions.data.length <= 2);
      for (const subscription of subscriptions.data) {
        expect(id(subscription?.id, "sub")); testObject(subscription, "subscription", subscription.id); noConnect(subscription);
        expect(subscription.customer === customerId && ["canceled", "incomplete_expired"].includes(subscription.status));
      }
      op.guard(); return Object.freeze({ customerId, ready: true });
    }),
    createSession: ({ attemptId, customerId, idempotencyKey, expiresAt } = {}) => safely(async () => {
      const op = operation(), expiry = dateMs(expiresAt), now = op.guard();
      expect(internalId(attemptId) && id(customerId, "cus") && typeof idempotencyKey === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9_:-]{15,199}$/.test(idempotencyKey) && expiry % 1000 === 0 && expiry > now && expiry - now <= 86400_000);
      await op.accountAndCustomer(customerId, true);
      const body = new URLSearchParams({ mode: "subscription", customer: customerId, "line_items[0][price]": priceId,
        "line_items[0][quantity]": "1", "allowed_payment_method_types[0]": "card", client_reference_id: attemptId,
        "metadata[ruvanasCheckoutAttempt]": attemptId, "subscription_data[metadata][ruvanasCheckoutAttempt]": attemptId,
        "automatic_tax[enabled]": "false", "adaptive_pricing[enabled]": "false", allow_promotion_codes: "false",
        success_url: success.href, cancel_url: cancel.href, expires_at: String(expiry / 1000) });
      const value = await op.request("/v1/checkout/sessions", { method: "POST", body, idempotencyKey });
      return sessionDto(op, value, { customerId, attemptId, expiresAt, creating: true });
    }),
    retrieveSession: ({ sessionId, customerId, attemptId } = {}) => safely(async () => {
      expect(id(sessionId, "cs_test") && id(customerId, "cus") && internalId(attemptId));
      const op = operation(); await op.accountAndCustomer(customerId, false);
      const value = await op.request(`/v1/checkout/sessions/${sessionId}`);
      return sessionDto(op, value, { customerId, attemptId, sessionId });
    })
  });
}
