import test from 'node:test';
import assert from 'node:assert/strict';
import {expiredRecoveryProviderFixture as fixture} from './fixtures/checkout-expired-recovery-provider.mjs';
import {dualCheckoutFixture} from './fixtures/checkout-reconciliation-provider.mjs';
import {validateExpiredCheckoutRecoveryEvidence} from '../lib/retail-rewards/checkout-expired-recovery-provider.mjs';
import {validateUnpaidShopperStripePreparationEvidence} from '../lib/retail-rewards/unpaid-shopper-stripe-preparation-provider.mjs';

test('closed provider verifies one exact expired session with bounded fixed-host GETs and opaque proof',async()=>{
 const f=fixture(),r=await f.inspect();assert.equal(r.ok,true);const p=f.validate(r.evidence);assert.equal(p.sessionId,f.target.sessionId);assert.equal(p.sessionExpiresAt,f.target.expiresAt.toISOString());
 assert.equal(f.calls.length,18);for(const c of f.calls){assert.equal(c.init.method,'GET');assert.equal(new URL(c.url).origin,'https://api.stripe.com');assert.equal(c.init.redirect,'manual');assert.equal(c.init.headers['Stripe-Version'],'2026-11-18.endive');assert.equal(c.init.body,undefined);}
 assert.equal(validateUnpaidShopperStripePreparationEvidence(r.evidence,{env:f.env,config:f.config,customerId:f.target.customerId}),null);
 assert.equal(f.validate({}),null);assert.equal(f.validate(r.evidence,{sessionId:'cs_test_Other'}),null);
 assert.doesNotMatch(JSON.stringify(r),/cs_test|sk_test|https:|Authorization/);
});
test('dual-price recovery requires explicit cadence and binds the proof to both prices and the selected interval', async () => {
  for (const interval of [undefined, null, "week"]) {
    const f = fixture(dualCheckoutFixture(interval));
    assert.equal((await f.inspect()).ok, false);
    assert.equal(f.calls.length, 0);
  }
  for (const interval of ["month", "year"]) {
    for (const changed of [undefined, interval === "month" ? "year" : "month"]) {
      const f = fixture(dualCheckoutFixture(interval, 1500));
      const r = await f.inspect();
      assert.equal(r.ok, true);
      const plan = interval === "month" ? f.config : f.config.yearly;
      const priceReads = f.calls.map(c => new URL(c.url).pathname).filter(path => path.startsWith("/v1/prices/"));
      assert.deepEqual(priceReads, Array(2).fill("/v1/prices/" + plan.priceId));
      const proof = f.validate(r.evidence);
      assert.equal(proof.priceId, plan.priceId);
      assert.equal(proof.interval, interval);
      assert.equal(f.validate(r.evidence, { interval: changed }), null);
      assert.equal(f.validate(r.evidence), null);
    }
  }
  const f = fixture(dualCheckoutFixture("month")), r = await f.inspect();
  assert.equal(r.ok, true);
  f.config.yearly.unitAmountMinor++;
  assert.equal(f.validate(r.evidence), null);
});
test('annual recovery verifies the expanded Stripe price and the exact annual session line', async () => {
  for (const mutate of [
    v => v.price.recurring.interval = "month",
    v => v.price.recurring.interval_count = 2,
    v => v.price.recurring.trial_period_days = 7,
    v => v.line_items.data[0].price.recurring.interval = "month",
    v => v.line_items.data[0].price.id = "price_MonthlyFixture",
    v => v.line_items.data[0].amount_total = 1500,
    v => v.session.amount_subtotal = 1500
  ]) {
    const f = fixture(dualCheckoutFixture("year"));
    f.values.line_items.data[0].price = structuredClone(f.values.price);
    mutate(f.values);
    assert.equal((await f.inspect()).ok, false);
  }
});
test('ownership, state, expiry, exact amount and return URL changes fail closed',async()=>{
 const mutations=[v=>v.customer='cus_Other',v=>v.id='cs_test_Other',v=>v.client_reference_id='other',v=>v.metadata.ruvanasCheckoutAttempt='other',v=>v.livemode=true,
 v=>v.status='open',v=>v.status='complete',v=>v.payment_status='paid',v=>v.subscription='sub_Existing',v=>v.payment_intent='pi_Existing',v=>v.invoice='in_Existing',
 v=>v.expires_at++,v=>v.created+=31,v=>v.created--,v=>v.amount_total++,v=>v.amount_subtotal++,v=>v.currency='usd',v=>v.mode='payment',v=>v.success_url='https://attacker.invalid',
 v=>v.cancel_url='https://attacker.invalid',v=>v.payment_method_types=['card','cashapp'],v=>v.automatic_tax.enabled=true,v=>v.total_details.amount_discount=1,v=>v.url='https://checkout.stripe.com/',
 v=>v.application='ca_Other',v=>v.recovered_from='cs_test_Other'];
 for(const mutate of mutations){const f=fixture();mutate(f.values.session);assert.equal((await f.inspect()).ok,false);}
});
test('additional, partial and changed inventory or line items cannot supply proof',async()=>{
 for(const mutate of [v=>v.sessions.has_more=true,v=>v.sessions.data=[],v=>v.sessions.data.push({...v.session,id:'cs_test_Other'}),
 v=>v.line_items.has_more=true,v=>v.line_items.data.push(v.line_items.data[0]),v=>v.line_items.data[0].quantity=2,v=>v.line_items.data[0].price.id='price_Other',
 v=>v.line_items.data[0].price.product='prod_Other',v=>v.line_items.data[0].amount_total++,
 ...['subscriptions','subscription_schedules','invoices','invoiceitems','charges','payment_intents'].map(k=>v=>v[k].data=[{id:'unexpected'}])]){
  const f=fixture();mutate(f.values);const r=await f.inspect();assert.equal(r.ok,false);
 }
 const f=fixture({afterRead:({key,calls,values})=>{if(key==='session'&&calls.length>15)values.session.payment_status='paid';}});assert.equal((await f.inspect()).ok,false);
});
test('policy, base URL, key, clock, config or credit change invalidates in-process evidence',async()=>{
 const mutations=[f=>f.env.RUVANAS_RETAIL_REWARDS_ENABLED='true',f=>f.env.APP_BASE_URL='https://other.invalid',f=>f.env.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY+='b',
 f=>f.env.RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID='price_Other',f=>f.setTime(new Date('2026-12-03T10:00:30Z')),f=>f.setTime(new Date('2026-12-03T09:59:59Z'))];
 for(const mutate of mutations){const f=fixture(),r=await f.inspect();assert.equal(r.ok,true);mutate(f);assert.equal(f.validate(r.evidence),null);}
 for(const mutate of [v=>v.customer.balance=1,v=>v.customer.invoice_credit_balance={eur:1},v=>v.cash.available={eur:1},v=>v.price.active=false]){const f=fixture();mutate(f.values);assert.equal((await f.inspect()).ok,false);}
});
test('network, redirects, oversized and malformed responses are redacted and bounded',async()=>{
 for(const response of [()=>{throw Error('private credential error');},()=>new Response('{}',{status:302,headers:{location:'https://other.invalid','content-type':'application/json'}}),
 ()=>new Response('{bad',{headers:{'content-type':'application/json'}}),()=>new Response('{}',{headers:{'content-type':'text/plain'}}),
 ()=>new Response('x'.repeat(131073),{headers:{'content-type':'application/json'}}),()=>new Response('{}',{headers:{'content-type':'application/json','content-length':'9999999'}})]){
  const f=fixture({response}),r=await f.inspect();assert.deepEqual(r,{ok:false,code:'STRIPE_PREPARATION_UNAVAILABLE'});assert.equal(f.calls.length,1);
 }
});

test('line item may omit includable currency options only after the configured expanded price is verified',async()=>{
 const f=fixture();f.values.line_items.data[0].price=structuredClone(f.values.price);delete f.values.line_items.data[0].price.currency_options;assert.equal((await f.inspect()).ok,true);
 const bad=fixture();delete bad.values.price.currency_options;assert.equal((await bad.inspect()).ok,false);
});
test('a stalled response body is bounded even when stream cancellation never settles',async()=>{
 const f=fixture({response:()=>new Response(new ReadableStream({pull:()=>new Promise(()=>{}),cancel:()=>new Promise(()=>{})}),{headers:{'content-type':'application/json'}})});
 const started=performance.now();assert.equal((await f.inspect()).ok,false);assert.ok(performance.now()-started<8000);assert.equal(f.calls.length,1);
});
