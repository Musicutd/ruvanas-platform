import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createShopperStripeBillingService } from "../lib/retail-rewards/shopper-stripe-billing-service.mjs";
import { verifyShopperStripeWebhook } from "../lib/retail-rewards/shopper-stripe-webhook-verifier.mjs";
import { readShopperStripeBillingPolicy } from "../lib/retail-rewards/shopper-stripe-billing-contracts.mjs";
import { SHOPPER_STRIPE_MEMBERSHIP_EVENTS } from "../lib/retail-rewards/shopper-stripe-membership-contracts.mjs";

const config = { accountId: "acct_example", customerId: "cus_example", priceId: "price_example", productId: "prod_example", currency: "EUR", unitAmountMinor: 1500 };
const requestKey = "60000000-0000-4000-8000-000000000001";
const envEnabled = () => ({ RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true" });
const secret = `whsec_${"s".repeat(32)}`;
const at = new Date("2026-11-30T12:00:00.000Z");
const copy = value => structuredClone(value);
function fixture({ membershipService, yearly } = {}) {
  const env = envEnabled(), clock = { at: new Date(at) }, calls = [], bindings = new Map(), attempts = new Map(), events = new Map();
  let seq = 0, revoked = false;
  const match = (row, where) => Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some(w => match(row, w));
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (value.in) return value.in.includes(row[key]);
      if (value.gte) return row[key] >= value.gte;
      return match(row, value); // Prisma compound unique input
    }
    return row[key] === value;
  });
  const model = map => ({
    async findUnique({ where }) { return copy([...map.values()].find(r => match(r, where)) || null); },
    async findFirst({ where, orderBy = [] }) {
      const rows = [...map.values()].filter(r => match(r, where));
      rows.sort((a,b) => { for (const order of orderBy) { const [key,direction] = Object.entries(order)[0];
        const result = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0; if (result) return direction === "desc" ? -result : result; } return 0; });
      return copy(rows[0] || null);
    },
    async findMany({ where, orderBy = [], take }) {
      const rows = [...map.values()].filter(r => match(r, where));
      rows.sort((a,b) => { for (const order of orderBy) { const [key,direction] = Object.entries(order)[0];
        const result = a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0; if (result) return direction === "desc" ? -result : result; } return 0; });
      return copy(rows.slice(0, take));
    },
    async create({ data }) { const row = { id: `row_${++seq}`, providerSessionId: null, subscriptionId: null, paymentStatus: null,
      processedAt: null, ...copy(data) }; map.set(row.id, row); return copy(row); },
    async update({ where, data }) { const row = [...map.values()].find(r => match(r, where)); assert.ok(row);
      for (const [k,v] of Object.entries(data)) row[k] = v?.increment !== undefined ? row[k] + v.increment : copy(v);
      return copy(row); },
    async updateMany({ where, data }) { let count = 0; for (const row of map.values()) if (match(row, where)) { await this.update({ where: { id: row.id }, data }); count++; } return { count }; }
  });
  const tx = { rewardShopperStripeCustomerBinding: model(bindings), rewardShopperStripeCheckoutAttempt: model(attempts),
    rewardShopperStripeWebhookEvent: model(events),
    async $queryRaw(parts, id) { calls.push("lock"); return [{ id }]; } };
  const db = { ...tx, async $transaction(fn) { const saved = [copy(bindings),copy(attempts),copy(events)];
    try { return await fn(tx); } catch (e) { [bindings,attempts,events].forEach((m,i) => { m.clear(); for (const [k,v] of saved[i]) m.set(k,v); }); throw e; } } };
  bindings.set("binding_one", { id: "binding_one", shopperId: "shopper_one", accountId: config.accountId, customerId: config.customerId });
  const access = { ok: true, shopperId: "shopper_one", sessionId: "session_one", membershipId: "membership_one" };
  const loadShopper = async () => { calls.push("auth"); return revoked ? { ok:false,code:"UNAUTHENTICATED" } : copy(access); };
  const provider = {
    async preflightCustomer() { calls.push("preflight"); },
    async createSession(input) { calls.push({ create: copy(input) }); return { sessionId: "cs_test_example", customerId: config.customerId,
      expiresAt: input.expiresAt, status: "open", paymentStatus: "unpaid", subscriptionId: null, url: "https://checkout.stripe.com/c/pay/cs_test_example" }; },
    async retrieveSession() { calls.push("retrieve"); const row = [...attempts.values()][0]; return { sessionId: "cs_test_example", customerId: config.customerId,
      expiresAt: row.expiresAt, status: "complete", paymentStatus: "paid", subscriptionId: "sub_example", url: null }; }
  };
  const { customerId: unused, ...settings } = config;
  const selections = [];
  if (yearly) settings.yearly = yearly;
  const service = createShopperStripeBillingService({ db, env, config: settings, provider, loadShopper, membershipService,
    providerForPlan: yearly ? plan => { selections.push(plan); return provider; } : undefined,
    loadOperator: async () => ({ ok:true,userId:"owner_one",sessionId:"owner_session",role:"SUPER_ADMIN" }), clock: () => new Date(clock.at) });
  return { service, db, env, calls, bindings, attempts, events, access, provider, clock, selections, settings, revoke() { revoked = true; } };
}
function proof(f, { id = "evt_example", type = "checkout.session.completed", customer = config.customerId, session = "cs_test_example", status = "complete", objectId } = {}) {
  const object = type.startsWith("invoice.") ? { id: objectId || "in_example", object: "invoice", livemode: false, customer } :
    type.startsWith("customer.subscription.") ? { id: objectId || "sub_example", object: "subscription", livemode: false, customer } :
    { id: session, object: "checkout.session", livemode: false, mode: "subscription", customer, status };
  const event = { id, object: "event", api_version: "2026-11-18.endive", livemode: false, created: Math.floor(f.clock.at.getTime()/1000),
    type, data: { object } };
  const rawBody = Buffer.from(JSON.stringify(event)), t = Math.floor(f.clock.at.getTime()/1000);
  const signature = `t=${t},v1=${createHmac("sha256",secret).update(`${t}.`).update(rawBody).digest("hex")}`;
  return verifyShopperStripeWebhook({rawBody,signature,secret,clock:()=>new Date(f.clock.at)});
}

test("closed no-session intent remains terminal under its old key while a fresh explicit key may start", async () => {
  const f=fixture(); const created=await f.service.createCheckout({requestKey});
  const old=f.attempts.get(created.attempt.id); Object.assign(old,{status:"CLOSED_NO_SESSION",providerSessionId:null,subscriptionId:null,paymentStatus:null});
  f.calls.length=0; const retry=await f.service.createCheckout({requestKey});
  assert.equal(retry.attempt.status,"CLOSED_NO_SESSION");assert.equal(retry.checkoutUrl,undefined);
  assert.ok(!f.calls.some(c=>typeof c==='object'));
  const fresh=await f.service.createCheckout({requestKey:"60000000-0000-4000-8000-000000000002"});
  assert.equal(fresh.ok,true);assert.notEqual(fresh.attempt.id,old.id);assert.equal(old.status,"CLOSED_NO_SESSION");
});

test("sandbox billing flag defaults off and requires every parent", () => {
  assert.deepEqual(readShopperStripeBillingPolicy({}), { valid:true,enabled:false });
  for (const key of Object.keys(envEnabled())) { const env=envEnabled(); delete env[key]; assert.equal(readShopperStripeBillingPolicy(env).enabled,false); }
  assert.equal(readShopperStripeBillingPolicy({...envEnabled(),RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED:"1"}).valid,false);
});
test("disabled billing performs no authority, persistence or provider work", async () => {
  const f=fixture(); f.env.RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED="false";
  for (const value of [await f.service.createCheckout({requestKey}),await f.service.checkoutOverview(),await f.service.checkoutStatus({attemptId:"other"}),await f.service.ingestWebhook({}),await f.service.processWebhook({eventId:"other"})]) assert.equal(value.code,"FEATURE_DISABLED");
  assert.equal(f.calls.length,0); assert.equal(f.attempts.size,0);
});
test("price, customer, identity, amount and redirect cannot enter through shopper request", async () => {
  const f=fixture(); for(const key of ["priceId","customerId","shopperId","amount","successUrl"]) {
    assert.equal((await f.service.createCheckout({requestKey,[key]:"injected"})).code,"INVALID_REQUEST");
  } assert.equal(f.calls.length,0);
});
test("server-owned attempt supplies fixed durable provider identity", async () => {
  const f=fixture(), result=await f.service.createCheckout({requestKey});
  assert.equal(result.ok,true); assert.equal(result.attempt.status,"OPEN"); assert.equal(result.attempt.membershipChanged,false);
  assert.equal(result.checkoutUrl,"https://checkout.stripe.com/c/pay/cs_test_example");
  const row=[...f.attempts.values()][0], call=f.calls.find(c=>c.create).create;
  assert.equal(call.idempotencyKey,`ruvanas-checkout:v1:${row.id}`); assert.equal(call.customerId,"cus_example");
  assert.equal(row.unitAmountMinor,1500); assert.equal(row.currency,"EUR"); assert.equal(JSON.stringify([...f.attempts.values()]).includes("checkout.stripe.com"),false);
});
test("unknown Stripe outcome retries identical intent and key, never preflight/new attempt", async () => {
  const f=fixture(), create=f.provider.createSession; let n=0;
  f.provider.createSession=async input=>{const result=await create(input);if(++n===1)throw Error("lost response");return result;};
  assert.equal((await f.service.createCheckout({requestKey})).code,"UNAVAILABLE");
  assert.equal([...f.attempts.values()][0].status,"CREATING");
  assert.equal((await f.service.createCheckout({requestKey})).ok,true);
  const sends=f.calls.filter(c=>c.create).map(c=>c.create);assert.deepEqual(sends[0],sends[1]);
  assert.equal(f.calls.filter(c=>c==="preflight").length,1); assert.equal(f.attempts.size,1);
});
test("ambiguous attempt past expiry needs review and blocks another subscription", async () => {
  const f=fixture(); f.provider.createSession=async()=>{throw Error("timeout");};
  await f.service.createCheckout({requestKey}); f.clock.at=new Date(at.getTime()+3_600_001);
  const result=await f.service.createCheckout({requestKey}); assert.equal(result.attempt.status,"REVIEW_REQUIRED");
  assert.equal((await f.service.createCheckout({requestKey:"60000000-0000-4000-8000-000000000002"})).code,"CONFLICT");
  assert.equal(f.attempts.size,1);
});
test("session revoked during provider request yields no Checkout URL", async () => {
  const f=fixture(), create=f.provider.createSession;
  f.provider.createSession=async input=>{const result=await create(input);f.revoke();return result;};
  const result=await f.service.createCheckout({requestKey});assert.equal(result.code,"UNAUTHENTICATED");
  assert.equal(result.checkoutUrl,undefined);assert.equal([...f.attempts.values()][0].status,"CREATING");
});
test("status is shopper-scoped and return reads never create payment or membership", async () => {
  const f=fixture(), result=await f.service.createCheckout({requestKey});
  const current=await f.service.checkoutStatus({attemptId:result.attempt.id});assert.equal(current.attempt.status,"OPEN");assert.equal(current.checkoutUrl,undefined);
  f.access.shopperId="another_shopper"; assert.equal((await f.service.checkoutStatus({attemptId:result.attempt.id})).code,"FORBIDDEN");
});

const annualPrice = { priceId: "price_Annual", unitAmountMinor: 15000 };
const displayPlans = [{ currency: "EUR", unitAmountMinor: 1500, interval: "month", testMode: true },
  { currency: "EUR", unitAmountMinor: 15000, interval: "year", testMode: true }];

test("two prices require an explicit interval, show no Stripe IDs, and pin the retry and signed refresh to one price", async () => {
  for (const interval of ["month", "year"]) {
    const f = fixture({ yearly: { ...annualPrice } });
    const { catalogVersion } = await f.service.checkoutOverview();
    assert.match(catalogVersion, /^[0-9a-f]{64}$/);
    const input = { requestKey, interval, catalogVersion };
    const chosen = displayPlans.find(p => p.interval === interval);
    assert.deepEqual(await f.service.checkoutOverview(), { ok:true, plan:displayPlans[0], plans:displayPlans, catalogVersion, attempt:null });
    assert.equal((await f.service.createCheckout({ requestKey })).code, "INVALID_REQUEST");
    assert.equal(f.selections.length, 0);
    const first = await f.service.createCheckout(input);
    assert.equal(first.attempt.status, "OPEN");
    const stored = f.attempts.get(first.attempt.id);
    assert.equal(stored.priceId, interval === "year" ? annualPrice.priceId : config.priceId);
    assert.equal(stored.unitAmountMinor, chosen.unitAmountMinor);
    const before = f.selections.length;
    for (const key of [requestKey, "60000000-0000-4000-8000-000000000002"]) {
      const wrong = { requestKey:key, interval:interval === "year" ? "month" : "year", catalogVersion };
      assert.equal((await f.service.createCheckout(wrong)).code, "CONFLICT");
    }
    assert.equal(f.selections.length, before);
    const overview = await f.service.checkoutOverview();
    assert.deepEqual(overview.plan, chosen);
    assert.deepEqual(overview.plans, displayPlans);
    assert.doesNotMatch(JSON.stringify(overview), /acct_|price_|prod_|cus_|cs_test_/);
    const event = await f.service.ingestWebhook(proof(f));
    assert.equal((await f.service.processWebhook({ eventId:event.eventId })).processed, true);
    assert.equal((await f.service.createCheckout(input)).attempt.status,"COMPLETE");
    assert.equal((await f.service.checkoutStatus({attemptId:stored.id})).attempt.status,"COMPLETE");
    assert.ok(f.selections.length >= 3 && f.selections.every(p => p.interval === interval && p.priceId === stored.priceId));
    assert.equal(f.attempts.size, 1);
  }
});

test("price revisions between overview and checkout require a new review before any provider or database write", async () => {
  for (const interval of ["month","year"]) {
    const f = fixture({ yearly: { ...annualPrice } });
    const { catalogVersion } = await f.service.checkoutOverview();
    assert.equal((await f.service.createCheckout({requestKey, interval})).code, "INVALID_REQUEST");
    const chosen = interval === "month" ? f.settings : f.settings.yearly;
    chosen.unitAmountMinor += 1000;
    assert.equal((await f.service.createCheckout({requestKey, interval, catalogVersion})).code, "CONFLICT");
    const updated = await f.service.checkoutOverview();
    assert.notEqual(updated.catalogVersion, catalogVersion);
    chosen.priceId = "price_Replaced";
    assert.equal((await f.service.createCheckout({requestKey, interval, catalogVersion: updated.catalogVersion})).code, "CONFLICT");
    assert.equal(f.attempts.size, 0);
    assert.equal(f.selections.length, 0);
    assert.equal(f.calls.includes("preflight"), false);
    const current = await f.service.checkoutOverview();
    const result = await f.service.createCheckout({ requestKey, interval, catalogVersion: current.catalogVersion });
    assert.equal(result.attempt.status, "OPEN");
    assert.equal(f.attempts.get(result.attempt.id).unitAmountMinor, chosen.unitAmountMinor);
  }
});

test("retiring an annual price leaves only definitively closed history behind and never reuses its key", async () => {
  for (const status of ["OPEN","CREATING","COMPLETE","REVIEW_REQUIRED","EXPIRED","CLOSED_NO_SESSION"]) {
    const f = fixture({ yearly: { ...annualPrice } });
    const { catalogVersion } = await f.service.checkoutOverview();
    const previous = {requestKey, interval:"year", catalogVersion};
    const result = await f.service.createCheckout(previous);
    const row = f.attempts.get(result.attempt.id);
    row.status = status;
    const history = copy(row);
    delete f.settings.yearly;
    const fresh = await f.service.checkoutOverview();
    assert.equal((await f.service.createCheckout(previous)).code, "CONFLICT");
    assert.equal((await f.service.createCheckout({requestKey})).code, "CONFLICT");
    const next = await f.service.createCheckout({requestKey:"60000000-0000-4000-8000-000000000002"});
    if (["EXPIRED","CLOSED_NO_SESSION"].includes(status)) {
      assert.deepEqual(fresh, {ok:true,plan:displayPlans[0],attempt:null});
      assert.equal(next.attempt.status, "OPEN");
      assert.equal(f.attempts.get(next.attempt.id).priceId, config.priceId);
    } else {
      assert.equal(fresh.code,"CONFLICT");
      assert.equal(next.code,"CONFLICT");
    }
    assert.deepEqual(f.attempts.get(row.id),history);
  }
});

test("annual retries reuse the same idempotency key and an expired attempt allows a new monthly selection", async () => {
  const f = fixture({ yearly: { ...annualPrice } }), original = f.provider.createSession;
  let firstKey;
  f.provider.createSession = async input => { firstKey = input.idempotencyKey; throw Error("simulated lost reply"); };
  const { catalogVersion } = await f.service.checkoutOverview();
  const input = { requestKey, interval:"year", catalogVersion };
  assert.equal((await f.service.createCheckout(input)).ok, false);
  const pending = await f.service.checkoutOverview();
  assert.equal(pending.plan.interval,"year");
  assert.equal(pending.attempt.status,"CREATING");
  f.provider.createSession = original;
  const retry = await f.service.createCheckout(input);
  assert.equal(retry.attempt.id,pending.attempt.id);
  assert.equal(f.calls.find(c => c.create).create.idempotencyKey,firstKey);
  Object.assign(f.attempts.get(retry.attempt.id), {status:"EXPIRED"});
  const monthly = await f.service.createCheckout({requestKey:"60000000-0000-4000-8000-000000000002", interval:"month", catalogVersion});
  assert.equal(monthly.attempt.status,"OPEN");
  assert.equal((await f.service.checkoutOverview()).plan.interval,"month");
});

test("an unconfigured year or a changed annual price cannot start or reinterpret checkout", async () => {
  const only = fixture();
  assert.equal((await only.service.createCheckout({requestKey,interval:"year"})).code,"INVALID_REQUEST");
  assert.equal(only.calls.length,0);
  const f = fixture({ yearly: { ...annualPrice } });
  const { catalogVersion } = await f.service.checkoutOverview();
  const first = await f.service.createCheckout({requestKey,interval:"year",catalogVersion});
  f.settings.yearly.unitAmountMinor++;
  assert.equal((await f.service.checkoutOverview()).code,"CONFLICT");
  assert.equal((await f.service.checkoutStatus({attemptId:first.attempt.id})).code,"CONFLICT");
  assert.equal((await f.service.createCheckout({requestKey,interval:"year",catalogVersion})).code,"CONFLICT");
  const event = await f.service.ingestWebhook(proof(f));
  assert.equal((await f.service.processWebhook({ eventId:event.eventId })).code,"CONFLICT");
  assert.equal(f.events.get(event.eventId).status,"PENDING");
  assert.equal(f.calls.includes("retrieve"),false);
});

test("overview exposes only the configured test plan and own saved retry key without provider work", async () => {
  const f=fixture();
  assert.deepEqual(await f.service.checkoutOverview(),{ok:true,plan:{currency:"EUR",unitAmountMinor:1500,interval:"month",testMode:true},attempt:null});
  const created=await f.service.createCheckout({requestKey});f.calls.length=0;
  const result=await f.service.checkoutOverview({});
  assert.deepEqual(result.attempt,{...created.attempt,requestKey});
  assert.deepEqual(Object.keys(result).sort(),["attempt","ok","plan"]);
  assert.doesNotMatch(JSON.stringify(result),/cus_|acct_|price_|prod_|cs_test_|sub_example|https:/);
  assert.deepEqual(f.calls,["auth","auth","auth"]);assert.equal(f.attempts.size,1);
});

test("overview prefers its active attempt and otherwise returns latest expiry without changing saved state", async () => {
  const f=fixture(),created=await f.service.createCheckout({requestKey});
  const row=f.attempts.get(created.attempt.id), prior={...copy(row),id:"old_expired",status:"EXPIRED",requestKey:"60000000-0000-4000-8000-000000000002",createdAt:new Date(at.getTime()+1000)};
  f.attempts.set(prior.id,prior);
  assert.equal((await f.service.checkoutOverview()).attempt.id,row.id);
  row.status="EXPIRED";
  assert.equal((await f.service.checkoutOverview()).attempt.id,prior.id);
  f.attempts.get(prior.id).status="CREATING";f.clock.at=new Date(at.getTime()+7_200_000);
  assert.equal((await f.service.checkoutOverview()).attempt.status,"CREATING");
  assert.equal(f.attempts.get(prior.id).status,"CREATING");
});

test("overview rejects injected identity, unprepared shopper and changed binding or plan", async () => {
  const f=fixture();assert.equal((await f.service.checkoutOverview({shopperId:"another"})).code,"INVALID_REQUEST");
  assert.equal(f.calls.length,0);f.access.shopperId="another";
  assert.equal((await f.service.checkoutOverview()).code,"UNAVAILABLE");
  f.access.shopperId="shopper_one";f.bindings.get("binding_one").accountId="acct_foreign";
  assert.equal((await f.service.checkoutOverview()).code,"UNAVAILABLE");
  f.bindings.get("binding_one").accountId=config.accountId;
  await f.service.createCheckout({requestKey});[...f.attempts.values()][0].unitAmountMinor=999;
  assert.equal((await f.service.checkoutOverview()).code,"CONFLICT");
});

test("overview rechecks persisted authority and flag closure after reading without returning the plan", async () => {
  for(const revoke of [f=>f.revoke(),f=>{f.env.RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED="false";}]){
    const f=fixture(),read=f.db.rewardShopperStripeCheckoutAttempt.findFirst;
    f.db.rewardShopperStripeCheckoutAttempt.findFirst=async args=>{const row=await read.call(f.db.rewardShopperStripeCheckoutAttempt,args);revoke(f);return row;};
    const result=await f.service.checkoutOverview();assert.equal(result.ok,false);assert.equal(result.plan,undefined);
    assert.ok(["UNAUTHENTICATED","FEATURE_DISABLED"].includes(result.code));
  }
});
test("forged webhook proof cannot enqueue", async () => {
  const f=fixture();assert.equal((await f.service.ingestWebhook({id:"evt_fake"})).code,"INVALID_REQUEST");assert.equal(f.events.size,0);
});

test("known membership events remain unchanged and pending under a missing, closed or malformed lifecycle gate", async () => {
  for (const type of SHOPPER_STRIPE_MEMBERSHIP_EVENTS) {
    for (const flag of [undefined, "false", "invalid"]) {
      let dispatched = 0;
      const f = fixture({ membershipService: { async processWebhook() { dispatched++; throw Error("must not dispatch"); } } });
      if (flag !== undefined) f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = flag;
      f.env.RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED = "true";
      const receipt = await f.service.ingestWebhook(proof(f, { type })); assert.equal(receipt.ok, true);
      const saved = copy(f.events.get(receipt.eventId)), binding = copy(f.bindings);
      assert.equal((await f.service.processWebhook({ eventId: receipt.eventId })).code, "FEATURE_DISABLED");
      assert.deepEqual(f.events.get(receipt.eventId), saved); assert.equal(saved.status, "PENDING");
      assert.deepEqual(f.bindings, binding); assert.equal(f.attempts.size, 0);
      assert.deepEqual(f.calls, []); assert.equal(dispatched, 0);
    }
  }
});

test("cancellation received while disabled resumes the same durable receipt after the gate opens", async () => {
  const dispatched = [], membershipService = { async processWebhook(input) {
    dispatched.push(copy(input)); const row = f.events.get(input.eventId);
    row.status = "PROCESSED"; row.processedAt = new Date(f.clock.at);
    return { ok: true, processed: true };
  } };
  const f = fixture({ membershipService }), signed = proof(f, { type: "customer.subscription.deleted" });
  const receipt = await f.service.ingestWebhook(signed);
  f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false";
  assert.equal((await f.service.processWebhook({ eventId: receipt.eventId })).code, "FEATURE_DISABLED");
  f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "true";
  // The authentication parent remains independently necessary.
  assert.equal((await f.service.processWebhook({ eventId: receipt.eventId })).code, "FEATURE_DISABLED");
  assert.equal(f.events.get(receipt.eventId).status, "PENDING"); assert.deepEqual(dispatched, []);
  f.env.RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED = "true";
  const replay = await f.service.ingestWebhook(signed);
  assert.equal(replay.eventId, receipt.eventId); assert.equal(replay.replayed, true);
  assert.deepEqual(await f.service.processWebhook({ eventId: receipt.eventId }), { ok: true, processed: true });
  await f.service.processWebhook({ eventId: receipt.eventId });
  assert.deepEqual(dispatched, [{ eventId: receipt.eventId }]); assert.equal(f.events.size, 1);
  assert.deepEqual(f.calls, []); assert.equal(f.attempts.size, 0);
});

test("a lifecycle service missing after enablement cannot acknowledge its pending receipt", async () => {
  const f = fixture(); f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "true";
  f.env.RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED = "true";
  const receipt = await f.service.ingestWebhook(proof(f, { type: "invoice.paid" })), saved = copy(f.events.get(receipt.eventId));
  assert.equal((await f.service.processWebhook({ eventId: receipt.eventId })).code, "UNAVAILABLE");
  assert.deepEqual(f.events.get(receipt.eventId), saved); assert.deepEqual(f.calls, []);
});

test("unsupported signed events stay ignored and manual-member Checkout still works with membership disabled", async () => {
  const f = fixture(); f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false";
  await f.service.createCheckout({ requestKey });
  const checkout = await f.service.ingestWebhook(proof(f));
  assert.equal((await f.service.processWebhook({ eventId: checkout.eventId })).ok, true);
  assert.equal([...f.attempts.values()][0].status, "COMPLETE");
  for (const flag of ["false", "true"]) {
    f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = flag;
    f.env.RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED = "true";
    const receipt = await f.service.ingestWebhook(proof(f, { id: `evt_unsupported${flag}`, type: "customer.updated" }));
    assert.equal((await f.service.processWebhook({ eventId: receipt.eventId })).ok, true);
    assert.equal(f.events.get(receipt.eventId).status, "IGNORED");
    assert.equal(f.events.get(receipt.eventId).reasonCode, "UNSUPPORTED_EVENT");
  }
});
test("binding replay keeps original authority and skips new-customer preflight", async () => {
  const f=fixture();f.provider.preflightCustomer=async()=>{throw Error("customer now subscribed");};
  const result=await f.service.bindCustomer({shopperId:"shopper_one",customerId:"cus_example"});
  assert.deepEqual(result,{ok:true,bindingId:"binding_one",replayed:true});
  assert.equal((await f.service.bindCustomer({shopperId:"shopper_one",customerId:"cus_other"})).code,"CONFLICT");
});
test("signed duplicate delivery is durable and current provider state completes once", async () => {
  const f=fixture();await f.service.createCheckout({requestKey}); const signed=proof(f);assert.ok(signed);
  const receipt=await f.service.ingestWebhook(signed), replay=await f.service.ingestWebhook(signed);
  assert.equal(receipt.ok,true);assert.equal(replay.replayed,true);assert.equal(receipt.eventId,replay.eventId);
  assert.equal((await f.service.processWebhook({eventId:receipt.eventId})).ok,true);
  assert.equal([...f.attempts.values()][0].status,"COMPLETE");assert.equal([...f.events.values()][0].status,"PROCESSED");
  const n=f.calls.filter(c=>c==="retrieve").length;await f.service.processWebhook({eventId:receipt.eventId});assert.equal(f.calls.filter(c=>c==="retrieve").length,n);
});
test("different content for the same provider event ID is refused", async () => {
  const f=fixture();assert.equal((await f.service.ingestWebhook(proof(f))).ok,true);
  assert.equal((await f.service.ingestWebhook(proof(f,{customer:"cus_foreign"}))).code,"CONFLICT"); assert.equal(f.events.size,1);
});
test("callback before create response persists the same completed session", async () => {
  const f=fixture(), create=f.provider.createSession;
  f.provider.createSession=async input=>{const open=await create(input);const receipt=await f.service.ingestWebhook(proof(f));
    assert.equal((await f.service.processWebhook({eventId:receipt.eventId})).ok,true);return open;};
  const result=await f.service.createCheckout({requestKey});assert.equal(result.attempt.status,"COMPLETE");assert.equal(result.checkoutUrl,undefined);
  assert.equal([...f.attempts.values()][0].subscriptionId,"sub_example");
});
test("out-of-order event cannot regress completed status using stale provider read", async () => {
  const f=fixture();await f.service.createCheckout({requestKey});
  const first=await f.service.ingestWebhook(proof(f)); await f.service.processWebhook({eventId:first.eventId});
  f.provider.retrieveSession=async()=>({sessionId:"cs_test_example",customerId:config.customerId,expiresAt:[...f.attempts.values()][0].expiresAt,
    status:"expired",paymentStatus:"unpaid",subscriptionId:"sub_example",url:null});
  const old=await f.service.ingestWebhook(proof(f,{id:"evt_older",type:"checkout.session.expired",status:"expired"}));
  assert.equal((await f.service.processWebhook({eventId:old.eventId})).ok,true);assert.equal([...f.attempts.values()][0].status,"COMPLETE");
});
test("provider failure leaves durable event pending for a later replay", async () => {
  const f=fixture();await f.service.createCheckout({requestKey});const receipt=await f.service.ingestWebhook(proof(f)), retrieve=f.provider.retrieveSession;
  f.provider.retrieveSession=async()=>{throw Error("private provider failure");};
  const failure=await f.service.processWebhook({eventId:receipt.eventId});assert.equal(failure.code,"UNAVAILABLE");assert.equal(JSON.stringify(failure).includes("private provider"),false);
  assert.equal([...f.events.values()][0].status,"PENDING");f.provider.retrieveSession=retrieve;
  assert.equal((await f.service.processWebhook({eventId:receipt.eventId})).ok,true);
});
test("unmapped customer's signed event cannot alter another shopper's attempt", async () => {
  const f=fixture();await f.service.createCheckout({requestKey});const receipt=await f.service.ingestWebhook(proof(f,{customer:"cus_foreign"}));
  await f.service.processWebhook({eventId:receipt.eventId});assert.equal([...f.events.values()][0].status,"IGNORED");assert.equal([...f.attempts.values()][0].status,"OPEN");
});
test("delayed expiry chooses its exact old session while another intent is pending", async () => {
  const f=fixture(), first=await f.service.createCheckout({requestKey});
  const old=f.attempts.get(first.attempt.id);old.status="EXPIRED";
  f.provider.createSession=async()=>{throw Error("unknown new outcome");};
  await f.service.createCheckout({requestKey:"60000000-0000-4000-8000-000000000002"});
  const second=[...f.attempts.values()].find(r=>r.id!==old.id);assert.equal(second.status,"CREATING");
  f.provider.retrieveSession=async input=>{assert.equal(input.attemptId,old.id);return {sessionId:old.providerSessionId,
    customerId:config.customerId,expiresAt:old.expiresAt,status:"expired",paymentStatus:"unpaid",subscriptionId:null,url:null};};
  const received=await f.service.ingestWebhook(proof(f,{type:"checkout.session.expired",status:"expired"}));
  assert.equal((await f.service.processWebhook({eventId:received.eventId})).ok,true);
  assert.equal(f.attempts.get(second.id).status,"CREATING");assert.equal([...f.events.values()][0].attemptId,old.id);
});

function catchUpFixture() {
  const dispatched = [];
  const membershipService = { async processWebhook({ eventId }) {
    dispatched.push(eventId);
    const attempt = [...f.attempts.values()][0];
    if (attempt.status !== "COMPLETE") return { ok:false,code:"CONFLICT" };
    const receipt = f.events.get(eventId);
    Object.assign(receipt, { status:"PROCESSED", attemptId:attempt.id, reasonCode:"MEMBERSHIP_TEST_APPLIED", processedAt:new Date(f.clock.at) });
    return { ok:true,processed:true };
  } };
  const f = fixture({ membershipService });
  f.env.RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED = "true";
  f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "true";
  return { ...f, dispatched, membershipService };
}
const queueInvoice = (f, id, options = {}) => f.service.ingestWebhook(proof(f, { id, type:"invoice.paid", ...options }));

test("signed Checkout completion catches an earlier pending invoice without trusting its invoice ID", async () => {
  const f=catchUpFixture(),created=await f.service.createCheckout({requestKey});
  const invoice=await queueInvoice(f,"evt_beforecheckout",{objectId:"in_WakeUpOnly"});
  assert.equal((await f.service.processWebhook({eventId:invoice.eventId})).code,"CONFLICT");
  const before=copy(f.events.get(invoice.eventId));assert.equal(before.status,"PENDING");
  const checkout=await f.service.ingestWebhook(proof(f));
  assert.deepEqual(await f.service.processWebhook({eventId:checkout.eventId}),{ok:true,processed:true});
  const after=f.events.get(invoice.eventId);assert.equal(after.status,"PROCESSED");assert.equal(after.attemptId,created.attempt.id);
  assert.equal(after.payloadDigest,before.payloadDigest);assert.deepEqual(after.receivedAt,before.receivedAt);
  assert.equal(after.objectId,"in_WakeUpOnly");assert.equal(f.events.size,2);
  assert.deepEqual(f.dispatched,[invoice.eventId,invoice.eventId]);
  const status=await f.service.checkoutStatus({attemptId:created.attempt.id});assert.equal(status.attempt.membershipChanged,false);
});

test("catch-up drains at most three oldest receipts and duplicate Checkout resumes the remainder", async () => {
  const f=catchUpFixture();await f.service.createCheckout({requestKey});const invoices=[];
  for(let i=0;i<4;i++){invoices.push(await queueInvoice(f,`evt_backlog${i}`));f.clock.at=new Date(f.clock.at.getTime()+1);}
  const checkout=await f.service.ingestWebhook(proof(f));
  assert.equal((await f.service.processWebhook({eventId:checkout.eventId})).code,"CONFLICT");
  assert.equal(f.events.get(checkout.eventId).status,"PROCESSED");
  assert.deepEqual(f.dispatched,invoices.slice(0,3).map(r=>r.eventId));
  assert.equal(f.events.get(invoices[3].eventId).status,"PENDING");
  const retrieves=f.calls.filter(c=>c==="retrieve").length;
  assert.equal((await f.service.processWebhook({eventId:checkout.eventId})).ok,true);
  assert.deepEqual(f.dispatched,invoices.map(r=>r.eventId));assert.equal(f.calls.filter(c=>c==="retrieve").length,retrieves);
  await f.service.processWebhook({eventId:checkout.eventId});assert.equal(f.dispatched.length,4);
});

test("catch-up excludes foreign scope, older intent receipts, unrelated subscription and unsupported events", async () => {
  const f=catchUpFixture();f.clock.at=new Date(at.getTime()-1);
  const old=await queueInvoice(f,"evt_olderintent");f.clock.at=new Date(at);await f.service.createCheckout({requestKey});
  const foreign=await queueInvoice(f,"evt_foreigncustomer",{customer:"cus_other"});
  const otherAccount=await queueInvoice(f,"evt_otheraccount");f.events.get(otherAccount.eventId).accountId="acct_other";
  const subscription=await f.service.ingestWebhook(proof(f,{id:"evt_othersubscription",type:"customer.subscription.updated",objectId:"sub_other"}));
  const unsupported=await f.service.ingestWebhook(proof(f,{id:"evt_unsupportedcatchup",type:"customer.updated"}));
  const exact=await queueInvoice(f,"evt_exactcatchup");
  const checkout=await f.service.ingestWebhook(proof(f));assert.equal((await f.service.processWebhook({eventId:checkout.eventId})).ok,true);
  assert.deepEqual(f.dispatched,[exact.eventId]);
  for(const [name,receipt] of Object.entries({old,foreign,otherAccount,subscription,unsupported})){assert.equal(receipt.ok,true,`${name}: ${JSON.stringify(receipt)}`);assert.equal(f.events.get(receipt.eventId).status,"PENDING");}
});

test("failed or falsely acknowledged sibling remains pending and makes duplicate Checkout retryable", async () => {
  for(const response of [{ok:false,code:"UNAVAILABLE"},{ok:true,processed:true}]){
    const f=catchUpFixture();await f.service.createCheckout({requestKey});const invoice=await queueInvoice(f,"evt_failure");
    const checkout=await f.service.ingestWebhook(proof(f)),good=f.membershipService.processWebhook;
    f.membershipService.processWebhook=async()=>response;
    const result=await f.service.processWebhook({eventId:checkout.eventId});assert.equal(result.ok,false);
    assert.equal(f.events.get(invoice.eventId).status,"PENDING");assert.equal(f.events.get(checkout.eventId).status,"PROCESSED");
    f.membershipService.processWebhook=good;assert.equal((await f.service.processWebhook({eventId:checkout.eventId})).ok,true);
    assert.equal(f.events.get(invoice.eventId).status,"PROCESSED");
  }
});

test("known pending sibling prevents Checkout acknowledgement while lifecycle gate is closed", async () => {
  const f=catchUpFixture();await f.service.createCheckout({requestKey});const invoice=await queueInvoice(f,"evt_closedgate");
  const checkout=await f.service.ingestWebhook(proof(f));f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED="false";
  assert.equal((await f.service.processWebhook({eventId:checkout.eventId})).code,"FEATURE_DISABLED");
  assert.equal(f.events.get(checkout.eventId).status,"PROCESSED");assert.equal(f.events.get(invoice.eventId).status,"PENDING");
  assert.deepEqual(f.dispatched,[]);
  f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED="true";
  assert.equal((await f.service.processWebhook({eventId:checkout.eventId})).ok,true);
  assert.deepEqual(f.dispatched,[invoice.eventId]);
});

test("policy closure or exhausted elapsed budget stops catch-up before another sibling", async () => {
  for(const stop of [f=>{f.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED="false";},f=>{f.clock.at=new Date(f.clock.at.getTime()+30001);}]){
    const f=catchUpFixture();await f.service.createCheckout({requestKey});const first=await queueInvoice(f,"evt_first"),second=await queueInvoice(f,"evt_second");
    const checkout=await f.service.ingestWebhook(proof(f)),apply=f.membershipService.processWebhook;
    f.membershipService.processWebhook=async input=>{const result=await apply(input);stop(f);return result;};
    assert.equal((await f.service.processWebhook({eventId:checkout.eventId})).ok,false);
    assert.deepEqual(f.dispatched,[first.eventId]);assert.equal(f.events.get(second.eventId).status,"PENDING");
  }
});

test("catch-up rechecks exact saved subscription and customer scope before dispatch", async () => {
  for(const change of [f=>{[...f.attempts.values()][0].subscriptionId="sub_changed";},f=>{f.bindings.get("binding_one").customerId="cus_changed";}]){
    const f=catchUpFixture();await f.service.createCheckout({requestKey});const invoice=await queueInvoice(f,"evt_scopechange");
    const checkout=await f.service.ingestWebhook(proof(f)),read=f.db.rewardShopperStripeWebhookEvent.findMany;
    f.db.rewardShopperStripeWebhookEvent.findMany=async args=>{const rows=await read(args);change(f);return rows;};
    assert.equal((await f.service.processWebhook({eventId:checkout.eventId})).ok,false);
    assert.deepEqual(f.dispatched,[]);assert.equal(f.events.get(invoice.eventId).status,"PENDING");
  }
});
