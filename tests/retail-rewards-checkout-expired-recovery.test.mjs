import test from 'node:test';
import assert from 'node:assert/strict';
import { createExpiredCheckoutRecovery } from '../lib/retail-rewards/checkout-expired-recovery.mjs';
import { expiredRecoveryProviderFixture } from './fixtures/checkout-expired-recovery-provider.mjs';
import { dualCheckoutFixture } from './fixtures/checkout-reconciliation-provider.mjs';
const NOW=new Date('2026-12-03T10:00:00Z');
const input={organisationId:'org-one',shopperId:'shopper-one',attemptId:'attempt-one',sessionId:"cs_test_ExpiredFixture",expectedVersion:0,confirmClose:true};
function fixture(options={}) {
 const p=expiredRecoveryProviderFixture(options.provider), env=p.env;
 Object.assign(env,{RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS:'admin@example.invalid',RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL:'admin@example.invalid'});
 // Construct the provider after the complete policy has been fixed.
 const providerFixture=expiredRecoveryProviderFixture({ ...options.provider,env });
 const row={id:input.attemptId,bindingId:'binding-one',shopperId:input.shopperId,requestKey:'original-request',priceId:p.config.priceId,
  productId:p.config.productId,currency:'EUR',unitAmountMinor:1500,status:'CREATING',version:0,providerSessionId:null,subscriptionId:null,paymentStatus:null,
  createdAt:new Date(+NOW-10800000),expiresAt:new Date(+NOW-7200000),updatedAt:new Date(+NOW-3600000),...options.row};
 const session={id:'session-one',userId:'admin-one',authMethod:'PREVIEW_PASSWORD',revokedAt:null,createdAt:new Date(+NOW-3600000),lastSeenAt:new Date(+NOW-1000),expiresAt:new Date(+NOW+3600000),activeOrganisation:null,
  user:{id:'admin-one',email:'admin@example.invalid',role:'SUPER_ADMIN',privatePreviewAccess:{userId:'admin-one',enabled:true,passwordEnabled:true,organisationId:null,expiresAt:null,pillars:[]}}};
 const binding={id:'binding-one',shopperId:input.shopperId,accountId:p.config.accountId,customerId:'cus_UnpaidFixture'};
 let audit=null,txCount=0,scopeCalls=0; const writes=[];
 const db={session:{findUnique:async()=>session},rewardShopperStripeCheckoutAttempt:{findUnique:async()=>structuredClone(row),updateMany:async x=>{writes.push(x);if(options.casFail)return{count:0};Object.assign(row,{...x.data,version:row.version+1});options.afterUpdate?.({row,session,env:providerFixture.env,providerFixture});return{count:1};}},
  rewardShopperStripeCustomerBinding:{findUnique:async()=>structuredClone(binding)},rewardShopperSetup:{findUnique:async()=>({shopperId:input.shopperId,organisationId:input.organisationId})},
  rewardShopperStripeExpiredCheckoutRecovery:{findUnique:async()=>audit,create:async x=>{if(options.auditFail)throw Error('private-error');audit=structuredClone(x.data);return audit;}},$queryRaw:async()=>[],
  $transaction:async f=>{txCount++;const before=structuredClone(row),saved=audit;try{options.inTransaction?.({row,session,env:providerFixture.env,providerFixture});return await f(db);}catch(e){Object.assign(row,before);audit=saved;throw e;}}};
 for(const name of ['rewardShopperMembership','rewardShopperStripeMembership','rewardShopperPaymentEvent','rewardShopperStripeWebhookEvent'])db[name]={count:async()=>options.history===name?1:0};
 const service=createExpiredCheckoutRecovery({db,env:providerFixture.env,provider:options.forged?{inspectExpiredSession:async()=>({ok:true,evidence:{}})}:providerFixture.provider,
  clock:()=>NOW,loadSession:async()=>session,loadScope:async(_db,org,_at,deny)=>{scopeCalls++;if(options.badScope||org!==input.organisationId)deny('SCOPE_MISMATCH');return{state:{grant:{revokedAt:options.revokedGrant?NOW:null}},setups:[{shopperId:input.shopperId}]};}});
 return{service,row,binding,session,p:providerFixture,writes,env:providerFixture.env,get audit(){return audit;},get txCount(){return txCount;},get scopeCalls(){return scopeCalls;},run:patch=>service.recoverExpired({...input,...patch})};
}
test('closed reconciliation uses fresh opaque proof and atomically preserves intent and audit',async()=>{
 const f=fixture(),before=structuredClone(f.row);assert.deepEqual(await f.run(),{ok:true,attemptId:input.attemptId,status:'EXPIRED',replayed:false,membershipChanged:false});
 assert.equal(f.row.version,1);assert.equal(f.row.requestKey,before.requestKey);assert.equal(f.row.providerSessionId,input.sessionId);assert.equal(f.scopeCalls,2);
 assert.equal(f.audit.attemptVersion,0);assert.equal(f.audit.actorUserId,'admin-one');assert.match(f.audit.evidenceDigest,/^[a-f0-9]{64}$/);
 assert.equal(f.p.calls.length,18);assert.ok(f.p.calls.every(x=>x.init.method==='GET'));assert.doesNotMatch(JSON.stringify(f.audit),/secret|sk_test|Authorization/);
 const calls=f.p.calls.length;assert.equal((await f.run()).replayed,true);assert.equal(f.p.calls.length,calls);assert.equal(f.writes.length,1);
});
test('expired session recovery selects the saved monthly or annual price and keeps the original intent on replay', async () => {
  for (const interval of ["month", "year"]) {
    const provider = dualCheckoutFixture(interval);
    const f = fixture({ provider, row: interval === "year" ? provider.config.yearly : {} });
    const before = structuredClone(f.row);
    assert.equal((await f.run()).status, "EXPIRED");
    assert.equal(f.row.priceId, before.priceId);
    assert.equal(f.row.unitAmountMinor, before.unitAmountMinor);
    assert.equal((await f.run()).replayed, true);
    assert.equal(f.p.calls.length, 18);
    assert.equal(f.writes.length, 1);
  }
});
test('expired session recovery rejects price swaps, client interval overrides and configuration changes', async () => {
  const provider = dualCheckoutFixture("year"), row = provider.config.yearly;
  for (const invalidRow of [{...row, unitAmountMinor:1500}, {...row, priceId:"price_MonthlyFixture"}]) {
    const f = fixture({provider, row:invalidRow});
    assert.equal((await f.run()).code, "SCOPE_MISMATCH");
    assert.equal(f.p.calls.length, 0);
  }
  const f = fixture({provider, row});
  assert.equal((await f.run({interval:"month"})).code, "INVALID_REQUEST");
  assert.equal(f.p.calls.length, 0);
  const g = fixture({provider, row, afterUpdate: ({env}) => { env.RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID = "price_Changed"; }});
  assert.equal((await g.run()).ok, false);
  assert.equal(g.row.status, "CREATING");
  assert.equal(g.audit, null);
});
test('all disabled-policy violations and revoked authority stop before provider work',async()=>{
 for(const change of [f=>f.env.RUVANAS_RETAIL_REWARDS_ENABLED='true',f=>f.env.RUVANAS_RETAIL_REWARDS_FUTURE_ENABLED='true',f=>f.env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS='[]',f=>f.session.user.role='OWNER',f=>f.session.revokedAt=NOW]){
  const f=fixture();change(f);assert.equal((await f.run()).ok,false);assert.equal(f.p.calls.length,0);assert.equal(f.txCount,0);
 }
});
test('maintenance review verifies provider and authority without creating a disposition',async()=>{
 const f=fixture(),result=await f.service.recoverExpired(input,{dryRun:true});
 assert.equal(result.dryRun,true);assert.equal(result.ok,true);assert.equal(f.p.calls.length,18);assert.equal(f.audit,null);assert.equal(f.writes.length,0);
});
test('confirmation, version, scope and terminal/session outcomes cannot be bypassed',async()=>{
 for(const patch of [{confirmClose:false},{expectedVersion:1},{attemptId:'foreign'},{shopperId:'foreign'},{organisationId:'foreign'},{accountId:'acct_injected'}]){
  const f=fixture();assert.equal((await f.run(patch)).ok,false);assert.equal(f.p.calls.length,0);
 }
 for(const row of [{status:'OPEN'},{status:'COMPLETE'},{providerSessionId:'cs_test_other'},{subscriptionId:'sub_other'},{paymentStatus:'paid'},
  {expiresAt:new Date(+NOW-3599999)}]){const f=fixture({row});assert.equal((await f.run()).ok,false);assert.equal(f.p.calls.length,0);}
});
test('foreign provider customer, any billing history, or forged evidence leaves review intact',async()=>{
 for(const options of [{forged:true},{badScope:true},{revokedGrant:true},...['rewardShopperMembership','rewardShopperStripeMembership','rewardShopperPaymentEvent','rewardShopperStripeWebhookEvent'].map(history=>({history})),
  {provider:{afterRead:({values})=>{values.subscriptions.data=[{id:'sub_existing'}];}}},
  {provider:{afterRead:({values})=>{values.sessions.has_more=true;}}}]){
  const f=fixture(options);assert.equal((await f.run()).ok,false);assert.equal(f.row.status,'CREATING');assert.equal(f.audit,null);
 }
});
test('late revocation, expired proof, changed intent and transaction failures roll back',async()=>{
 for(const options of [{auditFail:true},{casFail:true},
  {inTransaction:({session})=>{session.revokedAt=NOW;}},
  {inTransaction:({env})=>{env.RUVANAS_RETAIL_REWARDS_ENABLED='true';}},
  {inTransaction:({providerFixture})=>providerFixture.setTime(new Date(+NOW+30000))},
  {inTransaction:({row})=>{row.requestKey='changed';}}]){
  const f=fixture(options);assert.equal((await f.run()).ok,false);assert.equal(f.row.status,'CREATING');assert.equal(f.audit,null);
 }
});

test('review-required recovery retains the same immutable intent and accepts only its exact audit replay',async()=>{
 const f=fixture({row:{status:'REVIEW_REQUIRED',version:1}}),result=await f.run({expectedVersion:1});assert.equal(result.ok,true);assert.equal(f.row.version,2);assert.equal(f.row.paymentStatus,'unpaid');
 const count=f.p.calls.length;assert.equal((await f.run({expectedVersion:1})).replayed,true);assert.equal(f.p.calls.length,count);
 assert.equal((await f.run({expectedVersion:1,sessionId:'cs_test_Other'})).ok,false);
 f.audit.intentDigest='0'.repeat(64);assert.equal((await f.run({expectedVersion:1})).ok,false);
});
test('a no-session terminal attempt can never be reclassified as expired-session recovery',async()=>{
 const f=fixture({row:{status:'CLOSED_NO_SESSION',version:2}});assert.equal((await f.run({expectedVersion:2})).ok,false);assert.equal(f.p.calls.length,0);assert.equal(f.writes.length,0);
});

test('authority or policy lost after the attempt update rolls back the paired audit',async()=>{
 for(const afterUpdate of [({session})=>{session.revokedAt=NOW;},({env})=>{env.RUVANAS_RETAIL_REWARDS_ENABLED='true';},({providerFixture})=>providerFixture.setTime(new Date(+NOW+30000))]){
  const f=fixture({afterUpdate});assert.equal((await f.run()).ok,false);assert.equal(f.row.status,'CREATING');assert.equal(f.row.version,0);assert.equal(f.audit,null);
 }
});
