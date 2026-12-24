import test from "node:test";
import assert from "node:assert/strict";
import { createShopperStripeCheckoutProvider, SHOPPER_STRIPE_CHECKOUT_API_VERSION } from "../lib/retail-rewards/shopper-stripe-checkout-provider.mjs";

const NOW = new Date("2026-11-30T12:00:00.000Z"), AT = NOW.getTime() / 1000;
const ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true" };
const BASE = { apiKey: `sk_test_${"a".repeat(32)}`, accountId: "acct_One", priceId: "price_One", productId: "prod_One",
  currency: "EUR", unitAmountMinor: 1500, successUrl: "https://www.ruvanas.com/rewards/billing/success",
  cancelUrl: "https://www.ruvanas.com/rewards/billing/cancel" };
const INPUT = { attemptId: "attempt-one", customerId: "cus_One", idempotencyKey: "checkout-test-request-one", expiresAt: new Date(NOW.getTime() + 3600000) };
function fixture(options = {}) {
  const price = { id: "price_One", object: "price", livemode: false, product: "prod_One", active: true, currency: "eur",
    type: "recurring", unit_amount: 1500, unit_amount_decimal: "1500", billing_scheme: "per_unit", tax_behavior: "unspecified",
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } };
  const values = { account: { id: "acct_One", object: "account" },
    customer: { id: "cus_One", object: "customer", livemode: false, balance: 0, currency: null }, price,
    subscriptions: { object: "list", has_more: false, data: [] },
    session: { id: "cs_test_One", object: "checkout.session", livemode: false, mode: "subscription", customer: "cus_One",
      client_reference_id: "attempt-one", metadata: { ruvanasCheckoutAttempt: "attempt-one" }, currency: "eur", amount_subtotal: 1500,
      amount_total: 1500, total_details: { amount_discount: 0, amount_tax: 0, amount_shipping: 0 }, automatic_tax: { enabled: false },
      success_url: BASE.successUrl, cancel_url: BASE.cancelUrl, payment_method_types: ["card"], status: "open", payment_status: "unpaid",
      expires_at: AT + 3600, created: AT, subscription: null, url: "https://checkout.stripe.com/c/pay/cs_test_One#signed-fragment" },
    lines: { object: "list", has_more: false, data: [{ id: "li_One", object: "item", quantity: 1, currency: "eur", amount_subtotal: 1500,
      amount_total: 1500, amount_discount: 0, amount_tax: 0, price: structuredClone(price) }] } };
  let time = new Date(NOW);
  const calls = [], env = { ...ON, ...options.env };
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    // Endive rejects this legacy create parameter with HTTP 400. The response
    // still exposes payment_method_types, independently of the request name.
    if (init.method === "POST") {
      const body = new URLSearchParams(init.body);
      if (body.has("payment_method_types[0]") || body.get("allowed_payment_method_types[0]") !== "card") {
        return new Response(JSON.stringify({ error: { type: "invalid_request_error", param: "payment_method_types" } }),
          { status: 400, headers: { "content-type": "application/json" } });
      }
    }
    const path = new URL(url).pathname;
    const key = path === "/v1/account" ? "account" : path.startsWith("/v1/customers/") ? "customer" :
      path.startsWith("/v1/prices/") ? "price" : path === "/v1/subscriptions" ? "subscriptions" :
      path.endsWith("/line_items") ? "lines" : "session";
    if (options.afterRead) options.afterRead(key, env, values);
    if (options.response) return options.response(key, values);
    return new Response(JSON.stringify(values[key]), { headers: { "content-type": "application/json" } });
  };
  const provider = createShopperStripeCheckoutProvider({ ...BASE, env, fetchImpl, clock: () => time, ...options.config });
  return { provider, calls, env, values, setTime: value => { time = value; }, create: () => provider.createSession(INPUT),
    retrieve: () => provider.retrieveSession({ sessionId: "cs_test_One", customerId: "cus_One", attemptId: "attempt-one" }),
    preflight: () => provider.preflightCustomer({ customerId: "cus_One" }) };
}
const unavailable = promise => assert.rejects(promise, error => error.message === "Stripe Checkout is unavailable.");

function yearlyFixture() {
  const f = fixture({ config:{ priceId:"price_Year", interval:"year", unitAmountMinor:15000 } });
  const { price, lines, session } = f.values;
  Object.assign(price, {id:"price_Year", unit_amount:15000, unit_amount_decimal:"15000"});
  price.recurring.interval = "year";
  lines.data[0].price = structuredClone(price);
  for (const value of [session,lines.data[0]]) Object.assign(value,{amount_subtotal:15000,amount_total:15000});
  return f;
}

test("yearly Checkout pins a single annual price on creation and retrieval", async () => {
  const f = yearlyFixture();
  assert.equal((await f.preflight()).ready,true);
  assert.equal((await f.create()).sessionId,"cs_test_One");
  assert.equal((await f.retrieve()).status,"open");
  const posts = f.calls.filter(c=>c.init.method==="POST");
  assert.equal(posts.length,1);
  assert.equal(new URLSearchParams(posts[0].init.body).get("line_items[0][price]"),"price_Year");
  assert.ok(f.calls.filter(c=>c.url.includes("/prices/")).every(c=>c.url.endsWith("/prices/price_Year")));
  for (const mutate of [v=>v.price.recurring.interval="month", v=>v.price.recurring.interval_count=2,
    v=>v.price.recurring.trial_period_days=7, v=>v.price.recurring.meter="meter_Test",
    v=>v.price.unit_amount=1500, v=>v.price.active=false]) {
    const g=yearlyFixture(); mutate(g.values); await unavailable(g.create());
    assert.equal(g.calls.some(c=>c.init.method==="POST"),false);
  }
  for (const mutate of [v=>v.lines.data[0].price.recurring.interval="month",
    v=>v.lines.data[0].price.id="price_One", v=>v.session.amount_total=1500]) {
    const g=yearlyFixture(); mutate(g.values); await unavailable(g.retrieve());
  }
  assert.throws(()=>fixture({config:{interval:"week"}}));
});

test("verified g/pay Checkout replies retain the exact session, expiry and signed fragment", async () => {
  const f = fixture();
  f.values.session.url = "https://checkout.stripe.com/g/pay/cs_test_One#signed-fragment";
  const result = await f.create();
  assert.equal(result.url, f.values.session.url);
  assert.equal(result.sessionId, "cs_test_One");
  assert.deepEqual(result.expiresAt, INPUT.expiresAt);
  assert.equal(result.paymentStatus, "unpaid");
  assert.equal(f.calls.filter(c => c.init.method === "POST").length, 1);
  f.values.session.url = "https://checkout.stripe.com/g/pay/cs_test_Other#signed-fragment";
  await unavailable(f.retrieve());
});

test("Checkout provider is independently closed before any request", async () => {
  for (const key of Object.keys(ON)) for (const off of [undefined, "false", "TRUE"]) {
    const f = fixture({ env: { [key]: off } });
    await unavailable(f.create()); await unavailable(f.retrieve()); await unavailable(f.preflight());
    assert.equal(f.calls.length, 0);
  }
});

test("Checkout creation posts only a pinned monthly subscription with durable idempotency", async () => {
  const f = fixture(), result = await f.create();
  assert.deepEqual(result, { sessionId: "cs_test_One", url: "https://checkout.stripe.com/c/pay/cs_test_One#signed-fragment", customerId: "cus_One",
    expiresAt: INPUT.expiresAt, status: "open", paymentStatus: "unpaid", subscriptionId: null });
  assert.equal(f.calls.length, 5);
  assert.deepEqual(f.calls.map(c => new URL(c.url).pathname), ["/v1/account", "/v1/customers/cus_One", "/v1/prices/price_One", "/v1/checkout/sessions", "/v1/checkout/sessions/cs_test_One/line_items"]);
  const post = f.calls.find(c => c.init.method === "POST"), data = new URLSearchParams(post.init.body);
  assert.equal(post.init.headers["Idempotency-Key"], INPUT.idempotencyKey);
  assert.equal(data.get("mode"), "subscription"); assert.equal(data.get("customer"), "cus_One");
  assert.equal(data.get("allowed_payment_method_types[0]"), "card");
  assert.equal(data.has("payment_method_types[0]"), false);
  assert.equal(data.get("line_items[0][price]"), "price_One"); assert.equal(data.get("line_items[0][quantity]"), "1");
  assert.equal(data.get("metadata[ruvanasCheckoutAttempt]"), "attempt-one");
  assert.equal(data.get("subscription_data[metadata][ruvanasCheckoutAttempt]"), "attempt-one");
  assert.equal(data.get("success_url"), BASE.successUrl); assert.equal(data.get("cancel_url"), BASE.cancelUrl);
  assert.equal(data.get("automatic_tax[enabled]"), "false"); assert.equal(data.get("adaptive_pricing[enabled]"), "false");
  assert.equal(data.get("allow_promotion_codes"), "false");
  for (const c of f.calls) {
    assert.equal(new URL(c.url).origin, "https://api.stripe.com"); assert.equal(c.init.redirect, "manual");
    assert.equal(c.init.credentials, "omit"); assert.equal(c.init.headers["Stripe-Version"], SHOPPER_STRIPE_CHECKOUT_API_VERSION);
    assert.ok(c.init.signal instanceof AbortSignal);
  }
  assert.doesNotMatch(JSON.stringify(result), /secret|Authorization|email|address|card|metadata/);
});

test("safe retry retains the same POST parameters even inside the initial30minute minimum", async () => {
  const f = fixture(); await f.create(); f.setTime(new Date(NOW.getTime() + 31 * 60000)); await f.create();
  const posts = f.calls.filter(c => c.init.method === "POST");
  assert.equal(posts[0].init.body, posts[1].init.body); assert.equal(posts[0].init.headers["Idempotency-Key"], posts[1].init.headers["Idempotency-Key"]);
  assert.ok(f.calls.every(c => !c.url.includes("subscriptions?")));
});

test("Endive compatibility filtering must still return exactly card", async () => {
  for (const paymentMethodTypes of [undefined, [], ["sepa_debit"], ["card", "link"]]) {
    const f = fixture(); f.values.session.payment_method_types = paymentMethodTypes;
    await unavailable(f.create());
    assert.equal(f.calls.filter(c => c.init.method === "POST").length, 1);
  }
});

test("server factory can use the existing Rewards page with fixed return/cancel markers", async () => {
  const config = { successUrl: "https://www.ruvanas.com/rewards?billing=return", cancelUrl: "https://www.ruvanas.com/rewards?billing=cancel" };
  const f = fixture({ config });
  f.values.session.success_url = config.successUrl; f.values.session.cancel_url = config.cancelUrl;
  assert.equal((await f.create()).sessionId, "cs_test_One");
  const body = new URLSearchParams(f.calls.find(c => c.init.method === "POST").init.body);
  assert.equal(body.get("success_url"), config.successUrl); assert.equal(body.get("cancel_url"), config.cancelUrl);
  for (const successUrl of ["https://www.ruvanas.com/rewards?billing=return&billing=cancel", "https://www.ruvanas.com/rewards?billing=return&next=evil",
    "https://www.ruvanas.com/rewards?billing=anything", "https://www.ruvanas.com/rewards?session_id=cs_test_One"]) {
    assert.throws(() => fixture({ config: { ...config, successUrl } }), /^Error: Stripe Checkout is unavailable\.$/);
  }
});

test("customer preflight rejects active or truncated subscriptions and permits terminal ones", async () => {
  const f = fixture(); assert.deepEqual(await f.preflight(), { customerId: "cus_One", ready: true }); assert.equal(f.calls.length, 4);
  for (const status of ["active", "trialing", "past_due", "incomplete", "unpaid", "paused"]) {
    const g = fixture(); g.values.subscriptions.data = [{ id: "sub_One", object: "subscription", livemode: false, customer: "cus_One", status }];
    await unavailable(g.preflight()); assert.ok(g.calls.every(c => c.init.method === "GET"));
  }
  for (const status of ["canceled", "incomplete_expired"]) {
    const g = fixture(); g.values.subscriptions.data = [{ id: "sub_One", object: "subscription", livemode: false, customer: "cus_One", status }];
    assert.equal((await g.preflight()).ready, true);
  }
  const g = fixture(); g.values.subscriptions.has_more = true; await unavailable(g.preflight());
});

test("current complete and expired Checkout states are verified without returning a payment URL", async () => {
  for (const [status, paymentStatus, subscriptionId] of [["complete", "paid", "sub_One"], ["complete", "unpaid", "sub_One"], ["expired", "unpaid", null]]) {
    const f = fixture(); Object.assign(f.values.session, { status, payment_status: paymentStatus, subscription: subscriptionId, url: null });
    const result = await f.retrieve(); assert.equal(result.status, status); assert.equal(result.paymentStatus, paymentStatus);
    assert.equal(result.subscriptionId, subscriptionId); assert.equal(result.url, null); assert.equal(f.calls.length, 5);
    assert.ok(f.calls.every(c => c.init.method === "GET"));
  }
});

test("inactive exact price is accepted for historical status, never a new Checkout", async () => {
  const f = fixture(); f.values.price.active = false; f.values.lines.data[0].price.active = false;
  assert.equal((await f.retrieve()).status, "open"); await unavailable(f.create());
});

test("invalid account or customer stops before any Checkout POST", async () => {
  const mutations = [f => f.values.account.id = "acct_Other", f => f.values.customer.id = "cus_Other",
    f => f.values.customer.livemode = true, f => f.values.customer.deleted = true,
    f => f.values.customer.currency = "usd", f => f.values.customer.balance = -1500,
    f => f.values.customer.discount = { id: "di_One" }];
  for (const mutate of mutations) { const f = fixture(); mutate(f); await unavailable(f.create()); assert.ok(f.calls.every(c => c.init.method !== "POST")); }
});

test("wrong or unsupported price terms cannot create Checkout", async () => {
  const mutations = [p => p.id = "price_Other", p => p.product = "prod_Other", p => p.livemode = true,
    p => p.currency = "usd", p => p.unit_amount = 1499, p => p.unit_amount_decimal = "1500.1",
    p => p.type = "one_time", p => p.billing_scheme = "tiered", p => p.tax_behavior = "inclusive",
    p => p.recurring.interval = "year", p => p.recurring.interval_count = 2, p => p.recurring.usage_type = "metered",
    p => p.custom_unit_amount = {}, p => p.transform_quantity = {}, p => p.tiers_mode = "volume"];
  for (const mutate of mutations) { const f = fixture(); mutate(f.values.price); await unavailable(f.create()); assert.ok(f.calls.every(c => c.init.method !== "POST")); }
});

test("session ownership, amount, mode and unsupported billing settings fail closed", async () => {
  const mutations = [s => s.id = "cs_live_One", s => s.customer = "cus_Other", s => s.livemode = true,
    s => s.client_reference_id = "other-attempt", s => s.metadata.ruvanasCheckoutAttempt = "other-attempt",
    s => s.mode = "payment", s => s.amount_total = 1000, s => s.amount_subtotal = 1000,
    s => s.currency = "usd", s => s.automatic_tax.enabled = true, s => s.adaptive_pricing = { enabled: true },
    s => s.allow_promotion_codes = true, s => s.discounts = [{ id: "di_One" }], s => s.total_details.amount_discount = 1,
    s => s.total_details.amount_tax = 1, s => s.total_details.amount_shipping = 1, s => s.recovered_from = "cs_test_Other",
    s => s.after_expiration = {}, s => s.payment_method_types.push("sepa_debit"), s => s.success_url = "https://evil.example/",
    s => s.cancel_url = "https://evil.example/", s => s.on_behalf_of = "acct_Other", s => s.payment_status = "no_payment_required",
    s => s.subscription = "sub_One", s => s.created = AT + 1, s => s.expires_at = AT - 1];
  for (const mutate of mutations) { const f = fixture(); mutate(f.values.session); await unavailable(f.retrieve()); }
});

test("one exact complete line is required, with no discounts, taxes or quantity changes", async () => {
  const mutations = [v => v.lines.has_more = true, v => v.lines.data.push(structuredClone(v.lines.data[0])),
    v => v.lines.data[0].quantity = 2, v => v.lines.data[0].amount_total = 1499,
    v => v.lines.data[0].amount_discount = 1, v => v.lines.data[0].amount_tax = 1,
    v => v.lines.data[0].price.product = "prod_Other", v => v.lines.data[0].price.livemode = true,
    v => v.lines.data[0].discounts = [{}], v => v.lines.data[0].taxes = [{}]];
  for (const mutate of mutations) { const f = fixture(); mutate(f.values); await unavailable(f.retrieve()); }
});

test("Checkout URL cannot send credentials or leave the fixed Stripe host/session", async () => {
  for (const url of ["http://checkout.stripe.com/c/pay/cs_test_One", "https://checkout.stripe.com.evil.example/c/pay/cs_test_One",
    "https://user:pass@checkout.stripe.com/c/pay/cs_test_One", "https://checkout.stripe.com:444/c/pay/cs_test_One",
    "https://checkout.stripe.com/c/pay/cs_test_Other", "https://checkout.stripe.com/c/pay/cs_test_One?redirect=evil"] ) {
    const f = fixture(); f.values.session.url = url; await unavailable(f.create());
  }
});

test("live keys, unsafe return URLs and invalid configuration are refused withoutnetwork", () => {
  for (const config of [{ apiKey: `sk_live_${"x".repeat(32)}` }, { accountId: "acct_One/other" }, { currency: "eur" },
    { unitAmountMinor: 0 }, { unitAmountMinor: 1.5 }, { successUrl: "http://www.ruvanas.com/ok" },
    { successUrl: "https://www.ruvanas.com/ok?next=evil" }, { successUrl: "https://user@www.ruvanas.com/ok" },
    { successUrl: "https://evil.example/ok" }, { cancelUrl: BASE.successUrl }, { successUrl: "http://localhost/ok" }]) {
    assert.throws(() => fixture({ config }), /^Error: Stripe Checkout is unavailable\.$/);
  }
  assert.ok(fixture({ config: { successUrl: "http://127.0.0.1:8800/success", cancelUrl: "http://127.0.0.1:8800/cancel" } }).provider);
});

test("bad inputs or elapsed attempts perform no provider calls", async () => {
  for (const change of [{ customerId: "cus_X/other" }, { attemptId: "../../bad" }, { idempotencyKey: "short" },
    { expiresAt: new Date(NOW) }, { expiresAt: new Date(NOW.getTime() + 3600001) }, { expiresAt: new Date(NOW.getTime() + 86400001) }]) {
    const f = fixture(); await unavailable(f.provider.createSession({ ...INPUT, ...change })); assert.equal(f.calls.length, 0);
  }
});

test("flag revocation after a provider read stops before POST and hides all output", async () => {
  const f = fixture({ afterRead: (key, env) => { if (key === "price") env.RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED = "false"; } });
  await unavailable(f.create()); assert.equal(f.calls.length, 3); assert.ok(f.calls.every(c => c.init.method === "GET"));
});

test("redirects, error bodies, nonJSON and unbounded provider responses are discarded", async () => {
  for (const response of [() => new Response("secret", { status: 401 }),
    () => new Response("{}", { status: 302, headers: { location: "https://evil.example" } }),
    () => new Response("secret", { headers: { "content-type": "text/plain" } }),
    () => new Response("{}", { headers: { "content-type": "application/json", "content-length": "131073" } }),
    () => new Response('"' + "x".repeat(131072) + '"', { headers: { "content-type": "application/json" } }),
    () => { throw new Error("must-not-leak-key"); }]) {
    const f = fixture({ response }); await unavailable(f.create()); assert.equal(f.calls.length, 1);
  }
});
