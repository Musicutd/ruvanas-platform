import { createUnpaidShopperStripePreparationProvider, validateUnpaidShopperStripePreparationEvidence } from "../../lib/retail-rewards/unpaid-shopper-stripe-preparation-provider.mjs";
const NOW = new Date("2026-12-03T10:00:00.000Z"), CUSTOMER = "cus_UnpaidFixture";
const BASE = { accountId: "acct_SandboxFixture", priceId: "price_MonthlyFixture", productId: "prod_MembershipFixture",
  currency: "EUR", unitAmountMinor: 1500 };
const ENV = {
  NODE_ENV: "test", RUVANAS_ENVIRONMENT: "LOCAL_SYNTHETIC_PRIVATE_PREVIEW",
  RUVANAS_PRIVATE_PREVIEW_ENABLED: "1", RUVANAS_PUBLIC_URL: "http://127.0.0.1:3100",
  RUVANAS_PUBLIC_COMING_SOON_URL: "https://www.ruvanas.com/",
  RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: "owner@example.test", RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: "owner@example.test",
  RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY: `sk_test_${"a".repeat(32)}`,
  RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: BASE.accountId, RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID: BASE.priceId,
  RUVANAS_REWARDS_STRIPE_TEST_PRODUCT_ID: BASE.productId, RUVANAS_REWARDS_STRIPE_TEST_CURRENCY: BASE.currency,
  RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR: String(BASE.unitAmountMinor)
};

export function reconciliationProviderFixture(options = {}) {
  const env = { ...ENV, ...options.env }, config = { ...BASE, ...options.config }, calls = [];
  let time = new Date(NOW);
  const empty = () => ({ object: "list", data: [], has_more: false });
  const values = { account: { object: "account", id: BASE.accountId },
    customer: { object: "customer", id: CUSTOMER, livemode: false, balance: 0, currency: null, invoice_credit_balance: {} },
    price: { object: "price", id: BASE.priceId, livemode: false, active: true, product: BASE.productId,
      currency: "eur", unit_amount: 1500, unit_amount_decimal: "1500", type: "recurring", billing_scheme: "per_unit",
      tax_behavior: "unspecified", currency_options: { eur: { unit_amount: 1500, unit_amount_decimal: "1500", tax_behavior: "unspecified" } },
      recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } },
    product: { object: "product", id: BASE.productId, livemode: false, active: true },
    cash: { object: "cash_balance", customer: CUSTOMER, livemode: false, available: null },
    subscriptions: empty(), subscription_schedules: empty(), invoices: empty(), invoiceitems: empty(),
    charges: empty(), payment_intents: empty(), sessions: empty() };
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const requestUrl = new URL(url), path = requestUrl.pathname;
    const key = path === "/v1/account" ? "account" : path.endsWith("/cash_balance") ? "cash" :
      path.startsWith("/v1/customers/") ? "customer" : path.startsWith("/v1/prices/") ? "price" :
      path.startsWith("/v1/products/") ? "product" : path.split("/").at(-1);
    options.afterRead?.({ key, calls, env, config, values, setTime: value => { time = value; } });
    if (options.response) return options.response({ key, calls, env, config, values });
    // Like Stripe, omit includable fields unless the caller explicitly expands them.
    const value = structuredClone(values[key]), expansions = requestUrl.searchParams.getAll("expand[]");
    if (key === "customer" && !expansions.includes("invoice_credit_balance")) delete value.invoice_credit_balance;
    if (key === "price" && !expansions.includes("currency_options")) delete value.currency_options;
    return new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  };
  const provider = createUnpaidShopperStripePreparationProvider({ env, config, fetchImpl, clock: () => time });
  return { provider, env, config, values, calls, inspect: () => provider.inspectCustomer({ customerId: CUSTOMER }),
    setTime: value => { time = value; }, validate: (evidence, override = {}) =>
      validateUnpaidShopperStripePreparationEvidence(evidence, { env, config, customerId: CUSTOMER, now: time, ...override }) };
}
