import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createShopperStripeBillingHttp } from "../lib/retail-rewards/shopper-stripe-billing-http.mjs";
import { pilotPreviewRoute } from "../lib/retail-rewards/pilot-preview-routes.mjs";
import { readVerifiedShopperStripeWebhook } from "../lib/retail-rewards/shopper-stripe-webhook-verifier.mjs";
import { STRIPE_BILLING_WEBHOOK_PATH as WEBHOOK, STRIPE_BILLING_CHECKOUT_PATH as CHECKOUT,
  STRIPE_BILLING_STATUS_PATH as STATUS, STRIPE_BILLING_OVERVIEW_PATH as OVERVIEW,
  STRIPE_BILLING_SHOPPER_PAGE as PAGE, readShopperStripeBillingPolicy } from "../lib/retail-rewards/shopper-stripe-billing-contracts.mjs";
import { rewardsDenied } from "../lib/retail-rewards/errors.mjs";

const NOW = new Date("2026-11-30T12:00:00.000Z"), SECRET = "whsec_localHttpFixture12345678901234567890";
const ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true",
  RUVANAS_REWARDS_STRIPE_TEST_WEBHOOK_SECRET: SECRET, RUVANAS_PUBLIC_URL: "https://example.invalid" };
const input = { requestKey: "4cc009d7-514f-4ef5-8789-832682218d73" };
const attempt = () => ({ id: "attempt-own", status: "OPEN", paymentStatus: "unpaid", expiresAt: "2026-11-30T13:00:00.000Z", membershipChanged: false });
const event = () => ({ id: "evt_example", object: "event", type: "checkout.session.completed", created: NOW.getTime() / 1000,
  api_version: "2026-11-18.endive", livemode: false,
  data: { object: { id: "cs_test_example", object: "checkout.session", mode: "subscription", customer: "cus_example", livemode: false } } });
const sign = body => `t=${NOW.getTime() / 1000},v1=${createHmac("sha256", SECRET).update(`${NOW.getTime() / 1000}.`).update(body).digest("hex")}`;
function request(path = CHECKOUT, method = "POST", body = input, headers = {}) {
  return new Request(`https://example.invalid${path}`, { method,
    headers: { "Content-Type": "application/json", Origin: "https://example.invalid", ...headers },
    ...(body === undefined || ["GET", "HEAD"].includes(method) ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
}
function webhookRequest(body = JSON.stringify(event()), headers = {}) {
  return request(WEBHOOK, "POST", body, { "Stripe-Signature": sign(body), ...headers });
}
function fixture(overrides = {}) {
  const calls = [], env = { ...ON };
  const service = {
    createCheckout: async input => { calls.push(["create", input]); return { ok: true, attempt: attempt(), checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_example", ignored: "private source" }; },
    checkoutStatus: async input => { calls.push(["status", input]); return { ok: true, attempt: attempt(), checkoutUrl: "private source" }; },
    checkoutOverview: async input => { calls.push(["overview", input]); return { ok: true,
      plan:{currency:"EUR",unitAmountMinor:1500,interval:"month",testMode:true},attempt:{...attempt(),requestKey:inputKey} }; },
    ingestWebhook: async proof => { calls.push(["ingest", readVerifiedShopperStripeWebhook(proof)]); return { ok: true, eventId: "receipt-own", replayed: false }; },
    processWebhook: async input => { calls.push(["process", input]); return { ok: true, processed: true }; }
  };
  const http = createShopperStripeBillingHttp({ env, clock: () => NOW,
    authorize: async () => { calls.push("auth"); return { ok: true, shopperId: "shopper-own" }; },
    rateLimit: async ({ operation, access }) => { calls.push(["limit", operation, Boolean(access)]); return { allowed: true }; },
    loadService: async () => { calls.push("load"); return service; }, ...overrides });
  return { calls, env, service, http };
}

test("billing defaults off before body, authentication, rate limiting, database or provider work", async () => {
  const h = fixture({ env: {} });
  for (const [operation, req] of [["createCheckout", request()], ["checkoutStatus", request(`${STATUS}?attemptId=attempt-own`, "GET")], ["checkoutOverview",request(OVERVIEW,"GET")], ["webhook", webhookRequest()]]) {
    assert.equal((await h.http[operation](req)).status, 403);
  }
  assert.deepEqual(h.calls, []);
});

const inputKey = input.requestKey;

test("HTTP retains a validated g/pay redirect and still denies unsafe variants", async () => {
  const url = "https://checkout.stripe.com/g/pay/cs_test_example#fixture";
  const h = fixture();
  h.service.createCheckout = async () => ({ ok: true, attempt: attempt(), checkoutUrl: url });
  const response = await h.http.createCheckout(request());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).checkoutUrl, url);
  for (const bad of [url.replace("stripe.com", "stripe.com.attacker.invalid"),
    url.replace("cs_test_", "cs_live_"), url.replace("#fixture", "?redirect=private"),
    url.replace("/g/pay/", "/g/other/")]) {
    h.service.createCheckout = async () => ({ ok: true, attempt: attempt(), checkoutUrl: bad });
    const denied = await h.http.createCheckout(request());
    assert.equal(denied.status, 503);
    assert.equal((await denied.json()).checkoutUrl, undefined);
  }
});
test("overview is a private read with exact plan and saved retry key, never a caller selector or provider URL", async () => {
  const h=fixture(),response=await h.http.checkoutOverview(request(OVERVIEW,"GET"));
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true,
    plan:{currency:"EUR",unitAmountMinor:1500,interval:"month",testMode:true},attempt:{...attempt(),requestKey:inputKey}});
  assert.deepEqual(h.calls.at(-1),["overview",{}]);assert.match(response.headers.get("Cache-Control"),/no-store/);
  for(const [path,method,headers] of [[OVERVIEW+"?shopperId=other","GET",{}],[OVERVIEW+"?attemptId=other","GET",{}],
    [OVERVIEW+"?billing=return","GET",{}],[OVERVIEW+"/other","GET",{}],[OVERVIEW,"POST",{}],[OVERVIEW,"GET",{"next-action":"anything"}]]){
    const f=fixture(),res=await f.http.checkoutOverview(request(path,method,input,headers));
    assert.ok([400,405].includes(res.status));assert.equal(f.calls.includes("load"),false);
  }
});

test("overview validates the complete service projection and never returns extra private fields", async () => {
  for(const amend of [r=>({...r,customerId:"cus_private"}),r=>({...r,plan:{...r.plan,amount:1}}),
    r=>({...r,attempt:{...r.attempt,checkoutUrl:"https://checkout.stripe.com/c/pay/cs_test_private"}}),
    r=>({...r,attempt:{...r.attempt,requestKey:"not-a-uuid"}}),r=>({...r,plan:{...r.plan,testMode:false}})]){
    const h=fixture(),read=h.service.checkoutOverview;h.service.checkoutOverview=async input=>amend(await read(input));
    const res=await h.http.checkoutOverview(request(OVERVIEW,"GET"));assert.equal(res.status,503);assert.doesNotMatch(await res.text(),/cus_private|cs_test_private/);
  }
  const h=fixture();h.service.checkoutOverview=async()=>({ok:true,plan:{currency:"EUR",unitAmountMinor:1500,interval:"month",testMode:true},attempt:null});
  assert.equal((await h.http.checkoutOverview(request(OVERVIEW,"GET"))).status,200);
});

test("page overview uses the same HTTP read and throttles, and is closed before headers when disabled", async () => {
  const source=await readFile(new URL("../lib/retail-rewards/shopper-stripe-billing-server.js",import.meta.url),"utf8");
  const body=source.slice(source.indexOf("export async function loadShopperStripeBillingOverviewPage"))
    .replace("export async function","async function");
  const make=new Function("process","readShopperStripeBillingPolicy","rewardsDenied","headers","shopperStripeBillingHttp","STRIPE_BILLING_OVERVIEW_PATH",
    body+";return loadShopperStripeBillingOverviewPage;");
  let headerReads=0;const h=fixture(),headers=new Headers({cookie:"private-cookie","x-forwarded-for":"127.0.0.1"});
  const closed=make({env:{}},readShopperStripeBillingPolicy,rewardsDenied,async()=>{headerReads++;return headers;},h.http,OVERVIEW);
  assert.equal((await closed()).code,"FEATURE_DISABLED");assert.equal(headerReads,0);assert.equal(h.calls.length,0);
  const open=make({env:{...ON}},readShopperStripeBillingPolicy,rewardsDenied,async()=>{headerReads++;return headers;},h.http,OVERVIEW);
  const result=await open();assert.equal(result.ok,true);assert.equal(headerReads,1);assert.doesNotMatch(JSON.stringify(result),/cookie|forwarded|127\.0\.0\.1/);
  assert.deepEqual(h.calls.filter(c=>c?.[0]==="limit"),[["limit","checkoutOverview",false],["limit","checkoutOverview",true]]);
  assert.match(source,/new URL\("\/rewards\/subscription\?billing=return", base\)/);
  assert.match(source,/new URL\("\/rewards\/subscription\?billing=cancel", base\)/);
});

test("the shopper chooses a cadence without submitting any price or currency", async () => {
  for (const interval of ["month","year"]) {
    const h = fixture(), selected = { ...input, interval, catalogVersion:"a".repeat(64) };
    const res = await h.http.createCheckout(request(CHECKOUT, "POST", selected));
    assert.equal(res.status,200);
    assert.deepEqual(h.calls.at(-1), ["create", selected]);
  }
  for (const extra of [{interval:"year"},{catalogVersion:"a".repeat(64)},{interval:"month",catalogVersion:"wrong"},
    {interval:"weekly"},{interval:"YEAR"},{interval:null},{interval:["year"]},
    {interval:"year",currency:"EUR"},{interval:"year",unitAmountMinor:1},{interval:"year",priceId:"price_Test"}]) {
    const h = fixture();
    assert.equal((await h.http.createCheckout(request(CHECKOUT,"POST",{ ...input, ...extra }))).status,400);
    assert.equal(h.calls.includes("load"),false);
  }
});

test("overview returns both approved terms and only a matching saved selection", async () => {
  const month = {currency:"EUR",unitAmountMinor:1500,interval:"month",testMode:true};
  const year = {...month,interval:"year",unitAmountMinor:15000};
  const selected = {ok:true,plan:year,plans:[month,year],catalogVersion:"a".repeat(64),attempt:{...attempt(),requestKey:input.requestKey}};
  const h = fixture();
  h.service.checkoutOverview = async () => selected;
  assert.deepEqual(await (await h.http.checkoutOverview(request(OVERVIEW,"GET"))).json(),selected);
  for (const bad of [{catalogVersion:undefined},{catalogVersion:"bad"},{plans:[year,month]}, {plans:[year,year]}, {plans:[month]}, {plans:undefined},
    {plans:[month,{...year,priceId:"price_secret"}]}, {plans:[{...month,currency:"GBP"},year]},
    {plan:{...year,unitAmountMinor:1}}, {attempt:null}]) {
    h.service.checkoutOverview = async () => ({...selected,...bad});
    const r = await h.http.checkoutOverview(request(OVERVIEW,"GET"));
    assert.equal(r.status,503); assert.doesNotMatch(await r.text(),/price_secret/);
  }
});

test("Checkout rejects caller price, customer, shopper, amount and redirect fields", async () => {
  for (const field of ["priceId", "customerId", "shopperId", "accountId", "amount", "successUrl", "subscriptionId"]) {
    const h = fixture(), response = await h.http.createCheckout(request(CHECKOUT, "POST", { ...input, [field]: "foreign" }));
    assert.equal(response.status, 400, field); assert.equal(h.calls.includes("auth"), false); assert.equal(h.calls.includes("load"), false);
  }
});

test("Checkout rejects foreign origin, cross-site, method, query and server actions", async () => {
  for (const req of [request(CHECKOUT, "POST", input, { Origin: "https://attacker.invalid" }), request(CHECKOUT, "POST", input, { "Sec-Fetch-Site": "cross-site" }),
    request(CHECKOUT, "GET"), request(`${CHECKOUT}?shopperId=other`), request(CHECKOUT, "POST", input, { "next-action": "anything" })]) {
    const h = fixture(), res = await h.http.createCheckout(req); assert.ok([400, 403, 405].includes(res.status)); assert.equal(h.calls.includes("load"), false);
  }
});

test("Checkout status accepts only one own attempt selector and never returns a Checkout URL", async () => {
  const h = fixture(), response = await h.http.checkoutStatus(request(`${STATUS}?attemptId=attempt-own`, "GET"));
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { ok: true, attempt: attempt() });
  for (const suffix of ["", "?attemptId=a&attemptId=b", "?attemptId=a&shopperId=other", "?attemptId=../secret"]) {
    const h = fixture(); assert.equal((await h.http.checkoutStatus(request(`${STATUS}${suffix}`, "GET"))).status, 400); assert.equal(h.calls.includes("load"), false);
  }
});

test("real authorization and throttles precede service calls with redacted failures", async () => {
  for (const patch of [{ authorize: async () => ({ ok: false, code: "UNAUTHENTICATED", error: "private detail" }) },
    { rateLimit: async () => ({ allowed: false, retryAfterSeconds: 2 }) }]) {
    const h = fixture(patch), response = await h.http.createCheckout(request()); assert.ok([401, 429].includes(response.status));
    assert.equal(h.calls.includes("load"), false); assert.doesNotMatch(await response.text(), /private detail/);
  }
  const h = fixture(); h.service.createCheckout = async () => { throw new Error("secret private URL"); };
  assert.doesNotMatch(await (await h.http.createCheckout(request())).text(), /secret private/);
});

test("successful Checkout output is private, allowlisted and bound to the Stripe test hostname", async () => {
  const h = fixture(), response = await h.http.createCheckout(request()); assert.equal(response.status, 200);
  const body = await response.json(); assert.equal(body.checkoutUrl, "https://checkout.stripe.com/c/pay/cs_test_example"); assert.equal(body.ignored, undefined);
  assert.match(response.headers.get("Cache-Control"), /no-store/); assert.match(response.headers.get("X-Robots-Tag"), /noindex/);
  assert.deepEqual(h.calls.at(-1), ["create", input]);
  for (const url of ["https://checkout.stripe.com.attacker.invalid/c/pay/cs_test_x", "https://user:pass@checkout.stripe.com/c/pay/cs_test_x", "https://checkout.stripe.com/c/pay/cs_live_x"]) {
    h.service.createCheckout = async () => ({ ok: true, attempt: attempt(), checkoutUrl: url });
    assert.equal((await h.http.createCheckout(request())).status, 503);
  }
});

test("malformed JSON, wrong media type and excessive bodies cannot reach billing service", async () => {
  for (const [body, headers] of [["{"], ["x".repeat(2049)], [input, { "Content-Type": "text/plain" }], [input, { "Content-Length": "50000" }]]) {
    const h = fixture(); assert.equal((await h.http.createCheckout(request(CHECKOUT, "POST", body, headers))).status, 400); assert.equal(h.calls.includes("load"), false);
  }
});

test("webhook verifies real raw-byte signature and does not require browser Origin or shopper authentication", async () => {
  const raw = JSON.stringify(event(), null, 2), req = webhookRequest(raw); req.headers.delete("origin");
  const h = fixture(), response = await h.http.webhook(req); assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, received: true }); assert.equal(h.calls.includes("auth"), false);
  const receipt = h.calls.find(value => Array.isArray(value) && value[0] === "ingest"); assert.equal(receipt[1].id, "evt_example");
  assert.deepEqual(h.calls.at(-1), ["process", { eventId: "receipt-own" }]);
});

test("invalid signature, changed bytes, old timestamp and missing signature never construct the service", async () => {
  const raw = JSON.stringify(event());
  for (const req of [webhookRequest(raw, { "Stripe-Signature": "t=1,v1=" + "a".repeat(64) }),
    request(WEBHOOK, "POST", raw + " ", { "Stripe-Signature": sign(raw) }),
    webhookRequest(raw, { "Stripe-Signature": "" }), webhookRequest(raw, { "Stripe-Signature": "x".repeat(4097) })]) {
    const h = fixture(); assert.equal((await h.http.webhook(req)).status, 400); assert.equal(h.calls.includes("load"), false);
  }
});

test("webhook cannot acknowledge a receipt or processing database failure", async () => {
  for (const failure of ["ingestWebhook", "processWebhook"]) {
    const h = fixture(); h.service[failure] = async () => ({ ok: false, code: "CONFLICT", error: "private database" });
    const response = await h.http.webhook(webhookRequest()); assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /private database/);
  }
  const h = fixture(); h.service.processWebhook = async () => ({ ok: true, processed: false });
  assert.equal((await h.http.webhook(webhookRequest())).status, 503);
});

test("a disabled membership dispatcher returns a retryable webhook failure after receipt persistence", async () => {
  const h = fixture(), payload = event(); payload.type = "customer.subscription.deleted";
  payload.data.object = { id: "sub_example", object: "subscription", customer: "cus_example", livemode: false };
  h.service.processWebhook = async input => { h.calls.push(["process", input]); return { ok: false, code: "FEATURE_DISABLED" }; };
  const response = await h.http.webhook(webhookRequest(JSON.stringify(payload)));
  assert.equal(response.status, 503);
  assert.equal(h.calls.filter(value => Array.isArray(value) && value[0] === "ingest").length, 1);
  assert.deepEqual(h.calls.at(-1), ["process", { eventId: "receipt-own" }]);
  assert.equal((await response.json()).ok, false);
});

test("webhook query, adjacent path, method and server action fail closed", async () => {
  for (const [path, method, headers] of [[WEBHOOK + "?customer=other", "POST", {}], [WEBHOOK + "/other", "POST", {}],
    [WEBHOOK, "PUT", {}], [WEBHOOK, "POST", { "next-action": "anything" }]]) {
    const raw = JSON.stringify(event()), h = fixture();
    const res = await h.http.webhook(request(path, method, raw, { "Stripe-Signature": sign(raw), ...headers }));
    assert.ok([400, 405].includes(res.status)); assert.equal(h.calls.includes("load"), false);
  }
});

test("policy closure after body or authentication stops downstream processing", async () => {
  const h = fixture(); h.service.ingestWebhook = async () => { h.env.RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED = "false"; return { ok: true, eventId: "one" }; };
  assert.equal((await h.http.webhook(webhookRequest())).status, 403); assert.equal(h.calls.some(v => v?.[0] === "process"), false);
  const env = { ...ON }, second = fixture({ env, authorize: async () => { env.RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED = "false"; return { ok: true, shopperId: "own" }; } });
  assert.equal((await second.http.createCheckout(request())).status, 403); assert.equal(second.calls.includes("load"), false);
});

test("chunked oversized and stalled webhook bodies are bounded and canceled", async () => {
  for (const stalled of [false, true]) {
    let canceled = false;
    const stream = new ReadableStream({ start(controller) { if (!stalled) controller.enqueue(new Uint8Array(128 * 1024 + 1)); }, cancel() { canceled = true; } });
    const req = new Request(`https://example.invalid${WEBHOOK}`, { method: "POST", duplex: "half", body: stream,
      headers: { "Content-Type": "application/json", "Stripe-Signature": "t=1,v1=x" } });
    const h = fixture({ bodyTimeoutMs: 20 }); assert.equal((await h.http.webhook(req)).status, 400); assert.equal(canceled, true); assert.equal(h.calls.includes("load"), false);
  }
});

test("pilot routes admit only authenticated exact Checkout/status verbs, never webhook as shopper", () => {
  assert.equal(pilotPreviewRoute(CHECKOUT, "POST"), "SHOPPER"); assert.equal(pilotPreviewRoute(STATUS, "GET"), "SHOPPER");
  assert.equal(pilotPreviewRoute(OVERVIEW,"GET"),"SHOPPER");for(const method of ["GET","HEAD"])assert.equal(pilotPreviewRoute(PAGE,method),"SHOPPER");
  for(const [path,method] of [[OVERVIEW,"POST"],[OVERVIEW,"HEAD"],[PAGE,"POST"],[PAGE+"/other","GET"]])assert.equal(pilotPreviewRoute(path,method),null);
  for (const [path, method, action] of [[CHECKOUT, "GET", false], [STATUS, "POST", false], [WEBHOOK, "POST", false], [CHECKOUT + "/extra", "POST", false], [CHECKOUT, "POST", true]])
    assert.equal(pilotPreviewRoute(path, method, action), null);
});
