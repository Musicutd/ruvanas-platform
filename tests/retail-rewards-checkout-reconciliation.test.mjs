import test from 'node:test';
import assert from 'node:assert/strict';
import { createCheckoutNoSessionReconciliation } from '../lib/retail-rewards/checkout-no-session-reconciliation.mjs';
import { dualCheckoutFixture, reconciliationProviderFixture } from './fixtures/checkout-reconciliation-provider.mjs';
const NOW=new Date('2026-12-03T10:00:00Z');
const input={organisationId:'org-one',shopperId:'shopper-one',attemptId:'attempt-one',expectedVersion:1,confirmClose:true};
function fixture(options={}) {
 const p=reconciliationProviderFixture(options.provider), env=p.env;
 Object.assign(env,{RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS:'admin@example.invalid',RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL:'admin@example.invalid'});
 // Construct the provider after the complete policy has been fixed.
 const providerFixture=reconciliationProviderFixture({ ...options.provider,env });
 const row={id:input.attemptId,bindingId:'binding-one',shopperId:input.shopperId,requestKey:'original-request',priceId:p.config.priceId,
  productId:p.config.productId,currency:'EUR',unitAmountMinor:1500,status:'REVIEW_REQUIRED',version:1,providerSessionId:null,subscriptionId:null,paymentStatus:null,
  createdAt:new Date(+NOW-10800000),expiresAt:new Date(+NOW-7200000),updatedAt:new Date(+NOW-3600000),...options.row};
 const session={id:'session-one',userId:'admin-one',authMethod:'PREVIEW_PASSWORD',revokedAt:null,createdAt:new Date(+NOW-3600000),lastSeenAt:new Date(+NOW-1000),expiresAt:new Date(+NOW+3600000),activeOrganisation:null,
  user:{id:'admin-one',email:'admin@example.invalid',role:'SUPER_ADMIN',privatePreviewAccess:{userId:'admin-one',enabled:true,passwordEnabled:true,organisationId:null,expiresAt:null,pillars:[]}}};
 const binding={id:'binding-one',shopperId:input.shopperId,accountId:p.config.accountId,customerId:'cus_UnpaidFixture'};
 let audit=null,txCount=0,scopeCalls=0; const writes=[];
 const db={session:{findUnique:async()=>session},rewardShopperStripeCheckoutAttempt:{findUnique:async()=>structuredClone(row),updateMany:async x=>{writes.push(x);if(options.casFail)return{count:0};Object.assign(row,{status:x.data.status,updatedAt:x.data.updatedAt,version:row.version+1});return{count:1};}},
  rewardShopperStripeCustomerBinding:{findUnique:async()=>structuredClone(binding)},rewardShopperSetup:{findUnique:async()=>({shopperId:input.shopperId,organisationId:input.organisationId})},
  rewardShopperStripeCheckoutReconciliation:{findUnique:async()=>audit,create:async x=>{if(options.auditFail)throw Error('private-error');audit=structuredClone(x.data);return audit;}},$queryRaw:async()=>[],
  $transaction:async f=>{txCount++;const before=structuredClone(row),saved=audit;try{options.inTransaction?.({row,session,env:providerFixture.env,providerFixture});return await f(db);}catch(e){Object.assign(row,before);audit=saved;throw e;}}};
 for(const name of ['rewardShopperMembership','rewardShopperStripeMembership','rewardShopperPaymentEvent','rewardShopperStripeWebhookEvent'])db[name]={count:async()=>options.history===name?1:0};
 const service=createCheckoutNoSessionReconciliation({db,env:providerFixture.env,provider:options.forged?{inspectCustomer:async()=>({ok:true,evidence:{}})}:providerFixture.provider,
  clock:()=>NOW,loadSession:async()=>session,loadScope:async(_db,org,_at,deny)=>{scopeCalls++;if(options.badScope||org!==input.organisationId)deny('SCOPE_MISMATCH');return{state:{grant:{revokedAt:options.revokedGrant?NOW:null}},setups:[{shopperId:input.shopperId}]};}});
 return{service,row,binding,session,p:providerFixture,writes,env:providerFixture.env,get audit(){return audit;},get txCount(){return txCount;},get scopeCalls(){return scopeCalls;},run:patch=>service.closeNoSession({...input,...patch})};
}
test('closed reconciliation uses fresh opaque proof and atomically preserves intent and audit',async()=>{
 const f=fixture(),before=structuredClone(f.row);assert.deepEqual(await f.run(),{ok:true,attemptId:input.attemptId,status:'CLOSED_NO_SESSION',replayed:false,membershipChanged:false});
 assert.equal(f.row.version,2);assert.equal(f.row.requestKey,before.requestKey);assert.equal(f.row.providerSessionId,null);assert.equal(f.scopeCalls,2);
 assert.equal(f.audit.attemptVersion,1);assert.equal(f.audit.actorUserId,'admin-one');assert.match(f.audit.evidenceDigest,/^[a-f0-9]{64}$/);
 assert.equal(f.p.calls.length,14);assert.ok(f.p.calls.every(x=>x.init.method==='GET'));assert.doesNotMatch(JSON.stringify(f.audit),/secret|sk_test|Authorization/);
 const calls=f.p.calls.length;assert.equal((await f.run()).replayed,true);assert.equal(f.p.calls.length,calls);assert.equal(f.writes.length,1);
});
test('no-session recovery accepts either saved plan only after rechecking both prices on the unused customer', async () => {
  for (const interval of ["month", "year"]) {
    const provider = dualCheckoutFixture(interval);
    const f = fixture({ provider, row: interval === "year" ? provider.config.yearly : {} });
    const before = structuredClone(f.row);
    assert.equal((await f.run()).status, "CLOSED_NO_SESSION");
    assert.equal(f.row.priceId, before.priceId);
    assert.equal(f.row.unitAmountMinor, before.unitAmountMinor);
    assert.equal((await f.run()).replayed, true);
    assert.equal(f.writes.length, 1);
    for (const priceId of [f.p.config.priceId, f.p.config.yearly.priceId]) {
      assert.equal(f.p.calls.filter(c => new URL(c.url).pathname === "/v1/prices/" + priceId).length, 2);
    }
  }
});
test('no-session recovery rejects an annual price mismatch, a changed price proof or a changed catalog', async () => {
  const provider = dualCheckoutFixture("year"), row = provider.config.yearly;
  const f = fixture({provider, row:{...row, unitAmountMinor:1500}});
  assert.equal((await f.run()).code, "SCOPE_MISMATCH");
  assert.equal(f.p.calls.length, 0);
  const g = fixture({provider, row});
  g.p.values.annualPrice.recurring.interval = "month";
  assert.equal((await g.run()).ok, false);
  assert.equal(g.audit, null);
  const h = fixture({provider, row, inTransaction: ({env}) => { env.RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR = "15001"; }});
  assert.equal((await h.run()).ok, false);
  assert.equal(h.row.status, "REVIEW_REQUIRED");
  assert.equal(h.audit, null);
});
test('all disabled-policy violations and revoked authority stop before provider work',async()=>{
 for(const change of [f=>f.env.RUVANAS_RETAIL_REWARDS_ENABLED='true',f=>f.env.RUVANAS_RETAIL_REWARDS_FUTURE_ENABLED='true',f=>f.env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS='[]',f=>f.session.user.role='OWNER',f=>f.session.revokedAt=NOW]){
  const f=fixture();change(f);assert.equal((await f.run()).ok,false);assert.equal(f.p.calls.length,0);assert.equal(f.txCount,0);
 }
});
test('maintenance review verifies provider and authority without creating a disposition',async()=>{
 const f=fixture(),result=await f.service.closeNoSession(input,{dryRun:true});
 assert.equal(result.dryRun,true);assert.equal(result.ok,true);assert.equal(f.p.calls.length,14);assert.equal(f.audit,null);assert.equal(f.writes.length,0);
});
test('confirmation, version, scope and terminal/session outcomes cannot be bypassed',async()=>{
 for(const patch of [{confirmClose:false},{expectedVersion:0},{attemptId:'foreign'},{shopperId:'foreign'},{organisationId:'foreign'},{accountId:'acct_injected'}]){
  const f=fixture();assert.equal((await f.run(patch)).ok,false);assert.equal(f.p.calls.length,0);
 }
 for(const row of [{status:'CREATING'},{status:'COMPLETE'},{providerSessionId:'cs_test_other'},{subscriptionId:'sub_other'},{paymentStatus:'paid'},
  {expiresAt:new Date(+NOW-3599999)}]){const f=fixture({row});assert.equal((await f.run()).ok,false);assert.equal(f.p.calls.length,0);}
});
test('foreign provider customer, any billing history, or forged evidence leaves review intact',async()=>{
 for(const options of [{forged:true},{badScope:true},{revokedGrant:true},...['rewardShopperMembership','rewardShopperStripeMembership','rewardShopperPaymentEvent','rewardShopperStripeWebhookEvent'].map(history=>({history})),
  {provider:{afterRead:({values})=>{values.subscriptions.data=[{id:'sub_existing'}];}}},
  {provider:{afterRead:({values})=>{values.sessions.has_more=true;}}}]){
  const f=fixture(options);assert.equal((await f.run()).ok,false);assert.equal(f.row.status,'REVIEW_REQUIRED');assert.equal(f.audit,null);
 }
});
test('late revocation, expired proof, changed intent and transaction failures roll back',async()=>{
 for(const options of [{auditFail:true},{casFail:true},
  {inTransaction:({session})=>{session.revokedAt=NOW;}},
  {inTransaction:({env})=>{env.RUVANAS_RETAIL_REWARDS_ENABLED='true';}},
  {inTransaction:({providerFixture})=>providerFixture.setTime(new Date(+NOW+30000))},
  {inTransaction:({row})=>{row.requestKey='changed';}}]){
  const f=fixture(options);assert.equal((await f.run()).ok,false);assert.equal(f.row.status,'REVIEW_REQUIRED');assert.equal(f.audit,null);
 }
});
