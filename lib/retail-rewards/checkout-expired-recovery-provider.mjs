import { readUnpaidShopperStripePreparationConfig } from "./unpaid-shopper-stripe-preparation-provider.mjs";
import { sameStripeCatalog, stripePlans } from "./shopper-stripe-plans.mjs";
import { performance } from "node:perf_hooks";
import { unpaidShopperPreparationIsClosed, unpaidShopperStripeConfigSchema } from "./unpaid-shopper-preparation-contracts.mjs";

const UNPAID_SHOPPER_STRIPE_PREPARATION_API_VERSION = "2026-11-18.endive";
const MAX_BYTES = 131072, REQUEST_MS = 5000, OPERATION_MS = 30000, EVIDENCE_MS = 30000;
const evidenceRecords = new WeakMap();
const unavailable = () => { throw new Error("Stripe preparation is unavailable."); };
const id = (value, prefix) => typeof value === "string" && new RegExp(`^${prefix}_[A-Za-z0-9]{1,160}$`).test(value);
const testKey = value => typeof value === "string" && /^(?:sk|rk|rkcs)_test_[A-Za-z0-9]{16,}$/.test(value);
// Only the original monthly-only catalog allows a legacy caller to omit cadence.
const recoveryInterval = (catalog, interval) => interval === undefined && !catalog.yearly ? "month" : interval;
const timeValue = value => value instanceof Date && Number.isFinite(value.getTime()) ? value.getTime() : NaN;

// This preparation adapter deliberately does not enable or reuse the billing adapter.
// No secret, URL or unverified provider payload is returned to the caller.
// Separate proof registry: unused-customer preparation cannot consume recovery evidence.

function policySnapshot(env) {
  return JSON.stringify(Object.entries(env).filter(([key]) =>
    /^RUVANAS_(?:RETAIL_REWARDS_|PRIVATE_PREVIEW_|PUBLIC_|ENVIRONMENT$)/.test(key) || key === "NODE_ENV")
    .sort(([a], [b]) => a.localeCompare(b)));
}

function testObject(value, object, expectedId) {
  return value && value.object === object && value.id === expectedId && value.livemode === false && !value.deleted;
}

function noDiscounts(value) {
  return value.discount == null && (value.discounts == null || (Array.isArray(value.discounts) && value.discounts.length === 0));
}

function zeroBalances(value, nullable = true) {
  if (value == null) return nullable;
  return typeof value === "object" && !Array.isArray(value) && Object.entries(value)
    .every(([currency, amount]) => /^[a-z]{3}$/.test(currency) && amount === 0);
}

function validCustomer(value, customerId, config) {
  return testObject(value, "customer", customerId) && value.balance === 0 &&
    (value.currency == null || value.currency === config.currency.toLowerCase()) && noDiscounts(value) &&
    zeroBalances(value.invoice_credit_balance, false) && value.default_source == null &&
    value.invoice_settings?.default_payment_method == null &&
    (value.test_clock == null || id(value.test_clock, "clock"));
}

function validCurrencyOptions(value, config) {
  if (value === null) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([currency, option]) => currency === config.currency.toLowerCase() &&
    option && typeof option === "object" && !Array.isArray(option) && option.unit_amount === config.unitAmountMinor &&
    (option.unit_amount_decimal == null || option.unit_amount_decimal === String(config.unitAmountMinor)) &&
    (option.tax_behavior == null || ["unspecified", "exclusive"].includes(option.tax_behavior)) &&
    option.custom_unit_amount == null && option.tiers == null);
}

function validPrice(value, config, requireCurrencyOptions = true) {
  return testObject(value, "price", config.priceId) && value.active === true && value.product === config.productId &&
    value.currency === config.currency.toLowerCase() && value.unit_amount === config.unitAmountMinor &&
    (value.unit_amount_decimal == null || value.unit_amount_decimal === String(config.unitAmountMinor)) &&
    value.type === "recurring" && value.billing_scheme === "per_unit" &&
    value.recurring?.interval === config.interval && value.recurring.interval_count === 1 && value.recurring.usage_type === "licensed" &&
    value.recurring.trial_period_days == null &&
    (value.tax_behavior === "unspecified" || value.tax_behavior === "exclusive") &&
    value.transform_quantity == null && value.custom_unit_amount == null && value.tiers_mode == null &&
    value.recurring.meter == null && (!requireCurrencyOptions || Object.hasOwn(value, "currency_options")) &&
    (!Object.hasOwn(value, "currency_options") || validCurrencyOptions(value.currency_options, config));
}

function customerSnapshot(value) {
  return JSON.stringify([value.id, value.currency ?? null, value.test_clock ?? null]);
}

function validExpiredSession(v, target, config, baseValue) {
  let base; try { base = new URL(baseValue); } catch { return false; }
  if (base.protocol !== "https:" || base.username || base.password || base.port || base.pathname !== "/" || base.search || base.hash) return false;
  const none = value => value == null || Array.isArray(value) && value.length === 0;
  return testObject(v, "checkout.session", target.sessionId) && v.mode === "subscription" && v.status === "expired" &&
    v.payment_status === "unpaid" && v.subscription === null && v.payment_intent === null && v.invoice === null && v.url == null &&
    v.customer === target.customerId && v.client_reference_id === target.attemptId && v.metadata?.ruvanasCheckoutAttempt === target.attemptId &&
    v.currency === config.currency.toLowerCase() && v.amount_subtotal === config.unitAmountMinor && v.amount_total === config.unitAmountMinor &&
    v.total_details?.amount_discount === 0 && v.total_details.amount_tax === 0 && v.total_details.amount_shipping === 0 &&
    v.automatic_tax?.enabled === false && v.adaptive_pricing?.enabled !== true && v.allow_promotion_codes !== true && none(v.discounts) &&
    v.recovered_from == null && v.after_expiration == null && ["application","on_behalf_of","transfer_data","application_fee_amount"].every(k=>v[k]==null) &&
    v.success_url === new URL("/rewards/subscription?billing=return",base).href && v.cancel_url === new URL("/rewards/subscription?billing=cancel",base).href &&
    Array.isArray(v.payment_method_types) && v.payment_method_types.length === 1 && v.payment_method_types[0] === "card" &&
    Number.isSafeInteger(v.created) && v.created >= Math.floor(+target.createdAt / 1000) && v.created * 1000 <= +target.createdAt + 30000 &&
    Number.isSafeInteger(v.expires_at) && v.expires_at * 1000 === +target.expiresAt && v.expires_at > v.created && v.expires_at - v.created <= 86400;
}
function noHistory(value) {
  return value?.object === "list" && value.has_more === false && Array.isArray(value.data) && value.data.length === 0 && (value.total_count === undefined || value.total_count === 0);
}

async function bounded(task, milliseconds, abort) {
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(task), new Promise((_, reject) => {
      timer = setTimeout(() => { abort(); reject(new Error("Stripe preparation is unavailable.")); }, milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}

export function createExpiredCheckoutRecoveryProvider({ env, config = readUnpaidShopperStripePreparationConfig(env),
  fetchImpl = globalThis.fetch, clock = () => new Date() } = {}) {
  const parsed = unpaidShopperStripeConfigSchema.safeParse(config);
  const catalog = parsed.success ? Object.freeze(parsed.data) : null;
  if (catalog?.yearly) Object.freeze(catalog.yearly);
  const apiKey = env?.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY;
  const originalPolicy = env && policySnapshot(env), originalBase = env?.APP_BASE_URL;
  function stateValid() {
    return catalog && typeof fetchImpl === "function" && typeof clock === "function" &&
      testKey(apiKey) && env?.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY === apiKey &&
      env?.NODE_TLS_REJECT_UNAUTHORIZED !== "0" && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0" &&
      unpaidShopperPreparationIsClosed(env) && policySnapshot(env) === originalPolicy && env.APP_BASE_URL === originalBase &&
      sameStripeCatalog(config, catalog) &&
      sameStripeCatalog(readUnpaidShopperStripePreparationConfig(env), catalog);
  }
  return Object.freeze({
    async inspectExpiredSession({ customerId, sessionId, attemptId, createdAt, expiresAt, interval } = {}) {
      let failed = false;
      try {
        if (!id(customerId, "cus") || !id(sessionId, "cs_test") || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/.test(attemptId || "") || !stateValid() ||
            !Number.isFinite(timeValue(createdAt)) || !Number.isFinite(timeValue(expiresAt)) || +expiresAt <= +createdAt ||
            +expiresAt % 1000 !== 0 || timeValue(clock()) < +expiresAt + 3600000) unavailable();
        const expected = stripePlans(catalog).find(plan => plan.interval === recoveryInterval(catalog, interval));
        if (!expected) unavailable();
        const startedAt = timeValue(clock()), wallStart = performance.now();
        if (!Number.isFinite(startedAt)) unavailable();
        let lastAt = startedAt, calls = 0;
        function guard() {
          const current = timeValue(clock());
          if (failed || !stateValid() || !Number.isFinite(current) || current < lastAt ||
            current - startedAt >= OPERATION_MS || performance.now() - wallStart >= OPERATION_MS) {
            failed = true; unavailable();
          }
          lastAt = current;
        }
        guard();
        async function request(path) {
          guard();
          if (++calls > 18) unavailable();
          const controller = new AbortController();
          let reader;
          try {
            return await bounded(async () => {
              const response = await fetchImpl(`https://api.stripe.com${path}`, {
                method: "GET", redirect: "manual", credentials: "omit", signal: controller.signal,
                headers: { Authorization: `Bearer ${apiKey}`, "Stripe-Version": UNPAID_SHOPPER_STRIPE_PREPARATION_API_VERSION }
              });
              guard();
              if (!response || response.status !== 200 || response.redirected || response.headers.get("location") ||
                !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") || "")) unavailable();
              const length = response.headers.get("content-length");
              if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) unavailable();
              reader = response.body?.getReader();
              if (!reader) unavailable();
              const chunks = []; let size = 0;
              for (;;) {
                const chunk = await reader.read(); guard();
                if (chunk.done) break;
                if (!(chunk.value instanceof Uint8Array) || (size += chunk.value.byteLength) > MAX_BYTES) unavailable();
                chunks.push(chunk.value);
              }
              if (length !== null && size !== Number(length)) unavailable();
              const bytes = new Uint8Array(size); let offset = 0;
              for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
              const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
              guard();
              return value;
            }, Math.max(1, Math.min(REQUEST_MS, OPERATION_MS - (performance.now() - wallStart))), () => controller.abort());
          } finally {
            controller.abort();
            // A malicious/stalled stream must not turn cleanup into an unbounded wait.
            if (reader) { Promise.resolve(reader.cancel()).catch(() => {}); try { reader.releaseLock(); } catch {} }
          }
        }
        const account = await request("/v1/account");
        if (account?.object !== "account" || account.id !== expected.accountId || account.deleted || account.livemode === true) unavailable();
        // Stripe omits these fields unless expanded; omission is not proof of no credit or currency options.
        const customerPath = `/v1/customers/${customerId}?expand[]=invoice_credit_balance`;
        const pricePath = `/v1/prices/${expected.priceId}?expand[]=currency_options`;
        const customer = await request(customerPath);
        if (!validCustomer(customer, customerId, expected)) unavailable();
        const price = await request(pricePath);
        if (!validPrice(price, expected)) unavailable();
        const product = await request(`/v1/products/${expected.productId}`);
        if (!testObject(product, "product", expected.productId) || product.active !== true) unavailable();
        const cash = await request(`/v1/customers/${customerId}/cash_balance`);
        if (cash?.object !== "cash_balance" || cash.customer !== customerId || cash.livemode !== false ||
          cash.deleted || !Object.hasOwn(cash, "available") || !zeroBalances(cash.available)) unavailable();
        // A new local binding must not adopt a Stripe customer with earlier billing,
        // including terminal subscriptions or future billing commitments. The exact expired Checkout is verified separately.
        for (const resource of ["subscriptions", "subscription_schedules", "invoices", "invoiceitems", "charges", "payment_intents"]) {
          const query = new URLSearchParams({ customer: customerId, limit: "1" });
          if (resource === "subscriptions") query.set("status", "all");
          if (!noHistory(await request(`/v1/${resource}?${query}`))) unavailable();
        }

        const validSession = value => validExpiredSession(value, {customerId, sessionId, attemptId, createdAt, expiresAt}, expected, env.APP_BASE_URL);
        const sessionPath = `/v1/checkout/sessions/${sessionId}`;
        if (!validSession(await request(sessionPath))) unavailable();
        const sessionsPath = `/v1/checkout/sessions?customer=${customerId}&limit=2`;
        const verifyInventory = value => value?.object === "list" && value.has_more === false &&
          Array.isArray(value.data) && value.data.length === 1 && (value.total_count === undefined || value.total_count === 1) && validSession(value.data[0]);
        if (!verifyInventory(await request(sessionsPath))) unavailable();
        const lines = await request(`${sessionPath}/line_items?limit=2`);
        if (lines?.object !== "list" || lines.has_more !== false || !Array.isArray(lines.data) || lines.data.length !== 1 ||
            lines.total_count !== undefined && lines.total_count !== 1) unavailable();
        const line = lines.data[0];
        if (line.object !== "item" || line.quantity !== 1 || line.currency !== expected.currency.toLowerCase() ||
            line.amount_subtotal !== expected.unitAmountMinor || line.amount_total !== expected.unitAmountMinor ||
            line.amount_discount !== 0 || line.amount_tax !== 0 || !noDiscounts(line) ||
            line.taxes != null && (!Array.isArray(line.taxes) || line.taxes.length !== 0) || !validPrice(line.price, expected, false)) unavailable();
        if (!verifyInventory(await request(sessionsPath)) || !validSession(await request(sessionPath))) unavailable();
        const latestCustomer = await request(customerPath);
        if (!validCustomer(latestCustomer, customerId, expected) || customerSnapshot(latestCustomer) !== customerSnapshot(customer)) unavailable();
        if (!validPrice(await request(pricePath), expected)) unavailable();
        guard();
        const verifiedAt = lastAt, evidenceExpiresAt = startedAt + EVIDENCE_MS, evidence = Object.freeze({});
        const dto = Object.freeze({ ...expected, customerId, sessionId, attemptId, createdAt: createdAt.toISOString(), sessionExpiresAt: expiresAt.toISOString(), verifiedAt: new Date(verifiedAt).toISOString(),
          expiresAt: new Date(evidenceExpiresAt).toISOString() });
        evidenceRecords.set(evidence, { env, catalog, stateValid, clock, verifiedAt, lastAt: verifiedAt,
          expiresAt: evidenceExpiresAt, wallStart, dto });
        return Object.freeze({ ok: true, evidence });
      } catch {
        failed = true;
        return Object.freeze({ ok: false, code: "STRIPE_PREPARATION_UNAVAILABLE" });
      }
    }
  });
}

// Only evidence minted by the adapter in this process can authorize a local write.
// Revalidate immediately before transaction completion as well as before it starts.
export function validateExpiredCheckoutRecoveryEvidence(evidence, { env, config, customerId, sessionId, attemptId, createdAt, expiresAt, interval, now } = {}) {
  const record = evidence && typeof evidence === "object" ? evidenceRecords.get(evidence) : null;
  if (!record) return null;
  try {
    const current = timeValue(record.clock()), checkedAt = now === undefined ? current : timeValue(now);
    if (env !== record.env || !sameStripeCatalog(config, record.catalog) || recoveryInterval(record.catalog, interval) !== record.dto.interval ||
      customerId !== record.dto.customerId || sessionId !== record.dto.sessionId || attemptId !== record.dto.attemptId ||
      timeValue(createdAt) !== Date.parse(record.dto.createdAt) || timeValue(expiresAt) !== Date.parse(record.dto.sessionExpiresAt) ||
      !record.stateValid() || !Number.isFinite(current) || !Number.isFinite(checkedAt) ||
      current < record.lastAt || checkedAt < record.verifiedAt ||
      current >= record.expiresAt || checkedAt >= record.expiresAt ||
      performance.now() - record.wallStart >= EVIDENCE_MS) unavailable();
    record.lastAt = current;
    return record.dto;
  } catch {
    evidenceRecords.delete(evidence);
    return null;
  }
}
