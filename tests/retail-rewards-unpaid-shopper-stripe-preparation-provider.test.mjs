import test from "node:test";
import assert from "node:assert/strict";
import { createUnpaidShopperStripePreparationProvider, readUnpaidShopperStripePreparationConfig,
  validateUnpaidShopperStripePreparationEvidence, UNPAID_SHOPPER_STRIPE_PREPARATION_API_VERSION }
  from "../lib/retail-rewards/unpaid-shopper-stripe-preparation-provider.mjs";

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
const unavailable = result => assert.deepEqual(result, { ok: false, code: "STRIPE_PREPARATION_UNAVAILABLE" });
function fixture(options = {}) {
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

test("annual pricing is optional, paired, EUR only and distinct from the existing monthly price", () => {
  const extra = { RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID:"price_Annual",
    RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR:"15000" };
  assert.deepEqual(readUnpaidShopperStripePreparationConfig(ENV),BASE);
  assert.deepEqual(readUnpaidShopperStripePreparationConfig({...ENV,...extra}),
    {...BASE,yearly:{priceId:"price_Annual",unitAmountMinor:15000}});
  for (const id of [undefined, "", "bad", BASE.priceId]) {
    assert.equal(readUnpaidShopperStripePreparationConfig({...ENV,...extra,RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID:id}),null);
  }
  for (const amount of [undefined,"","0","01","15.0","1e4","-1","100000001"]) {
    assert.equal(readUnpaidShopperStripePreparationConfig({...ENV,...extra,RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR:amount}),null);
  }
  assert.equal(readUnpaidShopperStripePreparationConfig({...ENV,...extra,RUVANAS_REWARDS_STRIPE_TEST_CURRENCY:"USD"}),null);
});

test("preparing one shopper verifies each price twice without enabling checkout and binds the whole catalog",async()=>{
  const yearly={priceId:"price_Annual",unitAmountMinor:15000};
  function dual(wrong=false) {
    return fixture({config:{yearly:{...yearly}},env:{RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID:yearly.priceId,
      RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR:"15000"},
      response:({key,calls,values})=>{
        const value=structuredClone(values[key]);
        if (key==="price" && calls.at(-1).url.includes("/price_Annual?")) {
          Object.assign(value,{id:yearly.priceId,unit_amount:15000,unit_amount_decimal:"15000",currency_options:null});
          value.recurring.interval=wrong?"month":"year";
        }
        return Response.json(value);
      }});
  }
  const f=dual(), result=await f.inspect();
  assert.equal(result.ok,true);
  assert.equal(f.calls.length,16);
  assert.ok(f.calls.every(c=>c.init.method==="GET"));
  assert.equal(f.calls.filter(c=>c.url.includes("/price_Annual?")).length,2);
  const verified = f.validate(result.evidence);
  assert.deepEqual(verified.yearly, yearly);
  assert.ok(Object.isFrozen(verified.yearly));
  assert.throws(() => { verified.yearly.unitAmountMinor = 15001; }, TypeError);
  assert.deepEqual(f.validate(result.evidence).yearly, yearly);
  f.env.RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR="15001";
  assert.equal(f.validate(result.evidence),null);
  unavailable(await dual(true).inspect());
});

test("closed preparation uses fourteen bounded GETs in the exact sandbox and yields only opaque evidence", async () => {
  const f = fixture(), result = await f.inspect();
  assert.equal(result.ok, true); assert.deepEqual(result.evidence, {}); assert.equal(Object.isFrozen(result.evidence), true);
  const dto = f.validate(result.evidence);
  assert.deepEqual(dto, { ...BASE, customerId: CUSTOMER, verifiedAt: NOW.toISOString(), expiresAt: "2026-12-03T10:00:30.000Z" });
  assert.equal(Object.isFrozen(dto), true); assert.equal(f.calls.length, 14);
  assert.deepEqual(f.calls.map(c => new URL(c.url).pathname), ["/v1/account", `/v1/customers/${CUSTOMER}`,
    `/v1/prices/${BASE.priceId}`, `/v1/products/${BASE.productId}`, `/v1/customers/${CUSTOMER}/cash_balance`,
    "/v1/subscriptions", "/v1/subscription_schedules", "/v1/invoices", "/v1/invoiceitems", "/v1/charges", "/v1/payment_intents", "/v1/checkout/sessions",
    `/v1/customers/${CUSTOMER}`, `/v1/prices/${BASE.priceId}`]);
  for (const { url, init } of f.calls) {
    assert.equal(new URL(url).origin, "https://api.stripe.com"); assert.equal(init.method, "GET");
    assert.equal(init.body, undefined); assert.equal(init.redirect, "manual"); assert.equal(init.credentials, "omit");
    assert.equal(init.headers["Stripe-Version"], UNPAID_SHOPPER_STRIPE_PREPARATION_API_VERSION);
    assert.equal(init.headers["Stripe-Account"], undefined); assert.ok(init.signal instanceof AbortSignal);
  }
  for (const { url } of f.calls.filter(c => new URL(c.url).searchParams.has("customer"))) {
    const query = new URL(url).searchParams;
    assert.equal(query.get("customer"), CUSTOMER); assert.equal(query.get("limit"), "1");
    assert.equal(query.has("starting_after"), false);
  }
  assert.equal(new URL(f.calls[5].url).searchParams.get("status"), "all");
  for (const index of [1, 12]) assert.deepEqual(new URL(f.calls[index].url).searchParams.getAll("expand[]"), ["invoice_credit_balance"]);
  for (const index of [2, 13]) assert.deepEqual(new URL(f.calls[index].url).searchParams.getAll("expand[]"), ["currency_options"]);
  assert.equal(f.env.RUVANAS_RETAIL_REWARDS_ENABLED, "false");
  assert.doesNotMatch(JSON.stringify({ result, dto }), /sk_test|secret|Authorization|email|address|metadata/);
});

test("configuration loader validates exact test configuration without exposing the key", () => {
  assert.deepEqual(readUnpaidShopperStripePreparationConfig(ENV), BASE);
  assert.equal(Object.isFrozen(readUnpaidShopperStripePreparationConfig(ENV)), true);
  for (const patch of [{ RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY: "sk_live_forbidden" },
    { RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: "acct_bad/path" }, { RUVANAS_REWARDS_STRIPE_TEST_CURRENCY: "eur" },
    { RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR: "1.50" }, { RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR: "0" },
    { RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR: "100000001" }, { NODE_TLS_REJECT_UNAUTHORIZED: "0" }]) {
    assert.equal(readUnpaidShopperStripePreparationConfig({ ...ENV, ...patch }), null);
  }
  for (const key of ["sk_test_", "rk_test_", "rkcs_test_"]) {
    assert.deepEqual(readUnpaidShopperStripePreparationConfig({ ...ENV, RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY: key + "a".repeat(24) }), BASE);
  }
});

test("invalid customer, open Rewards, invalid preview, TLS or environment/config mismatch prevents requests", async () => {
  for (const env of [{ RUVANAS_RETAIL_REWARDS_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_ENABLED: "0" },
    { RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_FUTURE_MODULE_ENABLED: "true" },
    { RUVANAS_PRIVATE_PREVIEW_ENABLED: "0" }, { RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: "" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" }, { RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY: "sk_live_" + "a".repeat(32) },
    { RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID: "price_Other" }]) {
    const f = fixture({ env }); unavailable(await f.inspect()); assert.equal(f.calls.length, 0);
  }
  const f = fixture({ config: { unitAmountMinor: 1600 } }); unavailable(await f.inspect()); assert.equal(f.calls.length, 0);
  for (const customerId of ["cus_x?expand[]=secret", "cus_x/../../charges", "https://evil.test", null]) {
    const g = fixture(); unavailable(await g.provider.inspectCustomer({ customerId })); assert.equal(g.calls.length, 0);
  }
});

test("provider rejects live, foreign, deleted, balanced or discounted customer/account resources", async () => {
  const mutations = [v => v.account.id = "acct_Foreign", v => v.account.deleted = true, v => v.account.livemode = true,
    v => v.customer.id = "cus_Foreign", v => v.customer.object = "deleted_customer", v => v.customer.deleted = true,
    v => v.customer.livemode = true, v => v.customer.balance = -1, v => v.customer.balance = 1,
    v => v.customer.currency = "usd", v => v.customer.discount = { id: "di_One" }, v => v.customer.discounts = ["di_One"],
    v => v.customer.invoice_credit_balance = { eur: 1 }, v => v.customer.invoice_credit_balance = { eur: "0" },
    v => v.customer.default_source = "card_One", v => v.customer.invoice_settings = { default_payment_method: "pm_One" },
    v => v.cash.customer = "cus_Foreign", v => v.cash.livemode = true, v => v.cash.available = { eur: 1 },
    v => v.cash.available = { eur: -1 }, v => v.cash.available = []];
  for (const mutation of mutations) { const f = fixture(); mutation(f.values); unavailable(await f.inspect()); }
});

test("exact active monthly test price and product are required", async () => {
  const mutations = [v => v.price.id = "price_Foreign", v => v.price.active = false, v => v.price.livemode = true,
    v => v.price.deleted = true, v => v.price.product = "prod_Foreign", v => v.price.currency = "usd",
    v => v.price.unit_amount = 1499, v => v.price.unit_amount_decimal = "1500.5", v => v.price.type = "one_time",
    v => v.price.billing_scheme = "tiered", v => v.price.recurring.interval = "year", v => v.price.recurring.interval_count = 2,
    v => v.price.recurring.usage_type = "metered", v => v.price.recurring.meter = "meter_One",
    v => v.price.tax_behavior = "inclusive", v => v.price.transform_quantity = { divide_by: 2 },
    v => v.price.custom_unit_amount = { minimum: 1 }, v => v.price.currency_options = { usd: { unit_amount: 100 } },
    v => v.product.id = "prod_Foreign", v => v.product.active = false, v => v.product.livemode = true,
    v => v.product.deleted = true];
  for (const mutation of mutations) { const f = fixture(); mutation(f.values); unavailable(await f.inspect()); }
});

test("includable fields must be observed explicitly, with only the exact base price currency allowed", async () => {
  for (const mutation of [v => delete v.customer.invoice_credit_balance,
    v => v.customer.invoice_credit_balance = null, v => v.customer.invoice_credit_balance = { usd: 500 },
    v => delete v.price.currency_options, v => v.price.currency_options = [],
    v => v.price.currency_options.usd = { unit_amount: 1600 },
    v => v.price.currency_options.eur.unit_amount = 1,
    v => v.price.currency_options.eur.custom_unit_amount = { minimum: 1 }]) {
    const f = fixture(); mutation(f.values); unavailable(await f.inspect());
  }
  for (const currencyOptions of [null, {}, { eur: { unit_amount: 1500 } }]) {
    const f = fixture(); f.values.price.currency_options = currencyOptions;
    f.values.customer.invoice_credit_balance = { eur: 0, usd: 0 };
    assert.equal((await f.inspect()).ok, true);
  }
  for (const mutation of [v => v.customer.invoice_credit_balance = { usd: 500 },
    v => v.price.currency_options.usd = { unit_amount: 1600 }]) {
    const f = fixture({ afterRead: ({ calls, values }) => { if (calls.length === 12) mutation(values); } });
    unavailable(await f.inspect());
  }
});

test("any billing history, pending payment or prior Checkout prevents customer adoption", async () => {
  for (const resource of ["subscriptions", "subscription_schedules", "invoices", "invoiceitems", "charges", "payment_intents", "sessions"]) {
    for (const value of [{ object: "list", has_more: false, data: [{ id: "old_record", status: "canceled" }] },
      { object: "list", has_more: true, data: [] }, { object: "list", data: [] }, { object: "customer", has_more: false, data: [] }]) {
      const f = fixture(); f.values[resource] = value; unavailable(await f.inspect());
      assert.equal(f.calls.at(-1).init.method, "GET");
    }
  }
});

test("future schedules and pending invoice items cannot be adopted before they create a subscription or invoice", async () => {
  for (const [resource, value] of [
    ["subscription_schedules", { id: "sub_sched_Future", object: "subscription_schedule", customer: CUSTOMER,
      livemode: false, status: "not_started", subscription: null }],
    ["invoiceitems", { id: "ii_Pending", object: "invoiceitem", customer: CUSTOMER,
      livemode: false, invoice: null, currency: "eur", amount: 500 }]
  ]) {
    const f = fixture(); f.values[resource].data.push(value); unavailable(await f.inspect());
    assert.ok(f.calls.some(c => new URL(c.url).pathname === `/v1/${resource}`));
    assert.deepEqual(f.values.subscriptions.data, []); assert.deepEqual(f.values.invoices.data, []);
  }
});

test("resource and authority changes during verification are rejected before evidence is minted", async () => {
  const mutations = [f => f.env.RUVANAS_RETAIL_REWARDS_ENABLED = "true",
    f => f.env.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY = "sk_test_" + "b".repeat(32),
    f => f.env.RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID = "price_Other", f => f.config.unitAmountMinor = 1,
    f => f.values.customer.balance = 1, f => f.values.customer.test_clock = "clock_Changed",
    f => f.values.price.active = false];
  for (const mutation of mutations) {
    const f = fixture({ afterRead: state => { if (state.calls.length === 10) mutation(state); } });
    unavailable(await f.inspect());
  }
  const elapsed = fixture({ afterRead: ({ calls, setTime }) => setTime(new Date(NOW.getTime() + calls.length * 3000)) });
  unavailable(await elapsed.inspect()); assert.ok(elapsed.calls.length <= 10);
});

test("evidence cannot be forged, transplanted, JSON-copied or used for another customer/configuration", async () => {
  for (const change of [f => ({ env: { ...f.env } }), () => ({ customerId: "cus_Other" }),
    f => ({ config: { ...f.config, priceId: "price_Other" } })]) {
    const f = fixture(), result = await f.inspect(); assert.equal(f.validate(result.evidence, change(f)), null);
    assert.equal(f.validate(result.evidence), null);
  }
  const f = fixture(), result = await f.inspect();
  assert.equal(f.validate({ ...BASE, customerId: CUSTOMER }), null);
  assert.equal(f.validate(JSON.parse(JSON.stringify(result.evidence))), null);
  assert.equal(f.validate(null), null); assert.equal(f.validate("forged"), null);
  assert.equal(f.validate(result.evidence).customerId, CUSTOMER);
});

test("evidence expires, rejects clock rollback and observes current key/policy/config at transaction completion", async () => {
  const changes = [f => f.setTime(new Date(NOW.getTime() + 30000)), f => f.setTime(new Date(NOW.getTime() - 1)),
    f => f.setTime(new Date(NaN)), f => f.env.RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED = "true",
    f => f.env.RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS += ",extra@example.test",
    f => f.env.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY = "sk_test_" + "b".repeat(32),
    f => f.env.RUVANAS_REWARDS_STRIPE_TEST_CURRENCY = "USD", f => f.config.currency = "USD"];
  for (const change of changes) {
    const f = fixture(), result = await f.inspect(); assert.equal(f.validate(result.evidence).accountId, BASE.accountId);
    change(f); assert.equal(f.validate(result.evidence), null); f.setTime(new Date(NOW)); assert.equal(f.validate(result.evidence), null);
  }
  const f = fixture(), result = await f.inspect(); f.setTime(new Date(NOW.getTime() + 29999));
  assert.equal(f.validate(result.evidence).customerId, CUSTOMER);
  assert.equal(f.validate(result.evidence, { now: new Date(NOW.getTime() + 30000) }), null);
});

test("transport fails closed on redirects, malformed bodies, excessive response size and raw provider errors", async () => {
  const responses = [() => new Response("{}", { status: 302, headers: { location: "https://evil.test" } }),
    () => new Response("{}", { headers: { "content-type": "application/json", location: "https://evil.test" } }),
    () => new Response("<html>bad</html>", { headers: { "content-type": "text/html" } }),
    () => new Response("{}", { headers: { "content-type": "application/json", "content-length": "131073" } }),
    () => new Response("{}", { headers: { "content-type": "application/json", "content-length": "9" } }),
    () => new Response("x".repeat(131073), { headers: { "content-type": "application/json" } }),
    () => new Response("{", { headers: { "content-type": "application/json" } }),
    () => new Response(new Uint8Array([0xc3, 0x28]), { headers: { "content-type": "application/json" } }),
    () => { throw new Error("Authorization sk_test_should_never_escape"); }];
  for (const response of responses) {
    const f = fixture({ response }); const result = await f.inspect(); unavailable(result);
    assert.equal(f.calls.length, 1); assert.doesNotMatch(JSON.stringify(result), /secret|Authorization|sk_test|evil/);
  }
});

test("uncooperative fetch and body streams time out without hanging cleanup", { timeout: 14000 }, async () => {
  for (const response of [() => new Promise(() => {}), () => new Response(new ReadableStream({
    pull() { return new Promise(() => {}); }, cancel() { return new Promise(() => {}); }
  }), { headers: { "content-type": "application/json" } })]) {
    const start = Date.now(), f = fixture({ response }); unavailable(await f.inspect());
    assert.ok(Date.now() - start < 6500); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].init.signal.aborted, true);
  }
});
