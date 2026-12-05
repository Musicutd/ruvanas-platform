import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createExpiredCheckoutRecovery} from '../lib/retail-rewards/checkout-expired-recovery.mjs';
import {PILOT_PREPARATION_SESSION_SELECT} from '../lib/retail-rewards/pilot-preparation-context.mjs';
import {expiredRecoveryProviderFixture} from './fixtures/checkout-expired-recovery-provider.mjs';
const requested=process.env.RUN_EXPIRED_CHECKOUT_RECOVERY_DATABASE_TESTS==='1';
test('isolated PostgreSQL preserves both attempts and atomically recovers only the verified expired session', {skip:!requested}, async()=>{
 const url=new URL(process.env.DATABASE_URL);assert.equal(url.hostname,'127.0.0.1');assert.equal(url.username,'local_fixture');assert.equal(url.password,'');
 assert.equal(url.pathname,'/checkout_reconciliation_fixture');assert.ok(Number(url.port)>1024);
 const cluster=realpathSync(process.env.CHECKOUT_RECONCILIATION_CLUSTER),client=realpathSync(process.env.CHECKOUT_RECONCILIATION_CLIENT);
 assert.match(cluster.replaceAll('\\','/'),/\/work\/reconciliation-postgres\/pg-[0-9]+-[a-f0-9]+\/cluster$/);
 assert.equal(client.toLowerCase(),path.join(path.dirname(cluster),'generated-client','index.js').toLowerCase());
 const {PrismaClient}=await import(pathToFileURL(client).href),db=new PrismaClient({datasourceUrl:url.href,log:[]});
 let checks=0;
 try{
  const [identity]=await db.$queryRaw`SELECT current_setting('data_directory') AS directory,current_database() AS database,current_user AS role,host(inet_server_addr()) AS host,current_setting('server_version_num')::integer AS version`;
  assert.equal(realpathSync(identity.directory).toLowerCase(),cluster.toLowerCase());assert.equal(identity.database,'checkout_reconciliation_fixture');assert.equal(identity.role,'local_fixture');assert.equal(identity.host,'127.0.0.1');assert.ok(identity.version>=160000&&identity.version<170000);checks++;
  const now=new Date(),earlier=new Date(Math.floor((+now-3*3600000)/1000)*1000),expired=new Date(Math.floor((+now-2*3600000)/1000)*1000),tag=randomUUID().replaceAll('-','');
  const p=expiredRecoveryProviderFixture({config:{accountId:'acct_ExpiredRecoveryFixture'},env:{RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID:'acct_ExpiredRecoveryFixture',RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS:'expired-admin@example.invalid',RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL:'expired-admin@example.invalid'}});p.setTime(now);p.values.account.id=p.config.accountId;
  const actor=await db.user.create({data:{email:'expired-admin@example.invalid',passwordHash:'synthetic-not-a-login',role:'SUPER_ADMIN'}});
  await db.privatePreviewAccess.create({data:{userId:actor.id,enabled:true,passwordEnabled:true,pillars:[]}});
  const session=await db.session.create({data:{userId:actor.id,tokenHash:tag.repeat(2),authMethod:'PREVIEW_PASSWORD',createdAt:new Date(+now-3600000),lastSeenAt:now,expiresAt:new Date(+now+3600000)}});
  const org=await db.organisation.create({data:{name:'Synthetic reconciliation shop',slug:'reconcile-'+tag}});
  const shopper=await db.rewardShopper.create({data:{status:'ACTIVE',createdAt:earlier}});
  await db.rewardShopperSetup.create({data:{shopperId:shopper.id,emailCanonical:'synthetic-expired-recovery@example.invalid',organisationId:org.id,createdByUserId:actor.id,createdAt:earlier}});
  const binding=await db.rewardShopperStripeCustomerBinding.create({data:{shopperId:shopper.id,accountId:p.config.accountId,customerId:'cus_UnpaidFixture',createdByUserId:actor.id,createdAt:earlier}});

  const sibling=await db.rewardShopperStripeCheckoutAttempt.create({data:{bindingId:binding.id,shopperId:shopper.id,requestKey:randomUUID(),priceId:p.config.priceId,productId:p.config.productId,currency:'EUR',unitAmountMinor:1500,createdAt:earlier,expiresAt:expired,updatedAt:earlier}});
  await db.rewardShopperStripeCheckoutAttempt.update({where:{id:sibling.id},data:{status:'REVIEW_REQUIRED',version:1,updatedAt:expired}});
  await db.$transaction(async tx=>{
   await tx.rewardShopperStripeCheckoutReconciliation.create({data:{attemptId:sibling.id,attemptVersion:1,actorUserId:actor.id,actorSessionId:session.id,organisationId:org.id,accountId:p.config.accountId,customerId:binding.customerId,reasonCode:'NO_PROVIDER_HISTORY_AFTER_EXPIRY',evidenceDigest:'c'.repeat(64),observedAt:now,closedAt:now}});
   await tx.rewardShopperStripeCheckoutAttempt.update({where:{id:sibling.id},data:{status:'CLOSED_NO_SESSION',version:2,updatedAt:now}});
  });
  const siblingAuditBefore=await db.rewardShopperStripeCheckoutReconciliation.findUnique({where:{attemptId:sibling.id}});
  const a=await db.rewardShopperStripeCheckoutAttempt.create({data:{bindingId:binding.id,shopperId:shopper.id,requestKey:randomUUID(),priceId:p.config.priceId,productId:p.config.productId,currency:'EUR',unitAmountMinor:1500,createdAt:earlier,expiresAt:expired,updatedAt:earlier}});
  const siblingBefore=await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:sibling.id}});
  Object.assign(p.target,{attemptId:a.id,createdAt:earlier,expiresAt:expired});
  Object.assign(p.values.session,{client_reference_id:a.id,metadata:{ruvanasCheckoutAttempt:a.id},created:+earlier/1000,expires_at:+expired/1000});
  const before=await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:a.id}});
  const input={organisationId:org.id,shopperId:shopper.id,attemptId:a.id,sessionId:p.target.sessionId,expectedVersion:0,confirmClose:true};
  const audit={attemptId:a.id,attemptVersion:0,providerSessionId:p.target.sessionId,intentDigest:'b'.repeat(64),actorUserId:actor.id,actorSessionId:session.id,organisationId:org.id,accountId:p.config.accountId,customerId:binding.customerId,
   reasonCode:'VERIFIED_EXPIRED_UNPAID_SESSION',evidenceDigest:'a'.repeat(64),observedAt:now,closedAt:now};
  await assert.rejects(db.rewardShopperStripeCheckoutAttempt.update({where:{id:sibling.id},data:{status:'EXPIRED',providerSessionId:p.target.sessionId,paymentStatus:'unpaid',version:3,updatedAt:now}}));checks++;
  await assert.rejects(db.rewardShopperStripeExpiredCheckoutRecovery.create({data:audit}));checks++;
  assert.equal(await db.rewardShopperStripeExpiredCheckoutRecovery.count({where:{attemptId:a.id}}),0);checks++;
  await assert.rejects(db.$transaction(async tx=>{await tx.rewardShopperStripeExpiredCheckoutRecovery.create({data:{...audit,attemptVersion:1}});}));checks++;
  await assert.rejects(db.$transaction(async tx=>{
    await tx.rewardShopperStripeExpiredCheckoutRecovery.create({data:audit});
    await tx.rewardShopperStripeCheckoutAttempt.update({where:{id:a.id},data:{status:'EXPIRED',providerSessionId:p.target.sessionId,paymentStatus:'unpaid',version:1,updatedAt:now}});
    throw Error('Synthetic post-update failure');
  }));
  assert.deepEqual(await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:a.id}}),before);
  assert.equal(await db.rewardShopperStripeExpiredCheckoutRecovery.count({where:{attemptId:a.id}}),0);checks++;
  const transact=db.$transaction.bind(db);
  db.$transaction=async(...args)=>{try{return await transact(...args);}catch(e){console.log(JSON.stringify({syntheticTransactionFailure:e.code,name:e.name,message:e.message,stack:e.stack?.split('\n').slice(0,4)}));throw e;}};
  const service=createExpiredCheckoutRecovery({db,env:p.env,provider:p.provider,clock:()=>now,loadScope:async(_db,id)=>{assert.equal(id,org.id);return{state:{grant:{revokedAt:null}},setups:[{shopperId:shopper.id}]};},
   loadSession:()=>db.session.findUnique({where:{id:session.id},select:PILOT_PREPARATION_SESSION_SELECT})});
  assert.equal((await service.recoverExpired(input,{dryRun:true})).dryRun,true);assert.equal(await db.rewardShopperStripeExpiredCheckoutRecovery.count({where:{attemptId:a.id}}),0);checks++;
  const results=await Promise.all([service.recoverExpired(input),service.recoverExpired(input)]);assert.ok(results.some(x=>x.ok),JSON.stringify(results));checks++;
  const saved=await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:a.id}});
  assert.equal(saved.status,'EXPIRED');assert.equal(saved.version,1);assert.equal(saved.requestKey,before.requestKey);assert.equal(saved.bindingId,before.bindingId);assert.equal(saved.providerSessionId,p.target.sessionId);checks++;
  assert.deepEqual(await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:sibling.id}}),siblingBefore);checks++;
  assert.deepEqual(await db.rewardShopperStripeCheckoutReconciliation.findUnique({where:{attemptId:sibling.id}}),siblingAuditBefore);checks++;
  const records=await db.rewardShopperStripeExpiredCheckoutRecovery.findMany({where:{attemptId:a.id}});assert.equal(records.length,1);const record=records[0];checks++;
  assert.equal((await service.recoverExpired(input)).replayed,true);checks++;
  for(const operation of [()=>db.rewardShopperStripeExpiredCheckoutRecovery.update({where:{id:record.id},data:{reasonCode:'OTHER'}}),
   ()=>db.rewardShopperStripeExpiredCheckoutRecovery.delete({where:{id:record.id}}),()=>db.$executeRawUnsafe('TRUNCATE "RewardShopperStripeExpiredCheckoutRecovery"'),
   ()=>db.rewardShopperStripeCheckoutAttempt.delete({where:{id:a.id}}),
   ()=>db.rewardShopperStripeCheckoutAttempt.update({where:{id:a.id},data:{status:'CREATING',version:2,updatedAt:now}}),
   ()=>db.rewardShopperStripeCheckoutAttempt.update({where:{id:a.id},data:{paymentStatus:'paid',version:2,updatedAt:now}})]){await assert.rejects(operation());checks++;}
  const next=await db.rewardShopperStripeCheckoutAttempt.create({data:{bindingId:binding.id,shopperId:shopper.id,requestKey:randomUUID(),priceId:p.config.priceId,productId:p.config.productId,currency:'EUR',unitAmountMinor:1500,createdAt:earlier,expiresAt:expired,updatedAt:earlier}});
  assert.notEqual(next.id,a.id);assert.equal(await db.rewardShopperMembership.count({where:{shopperId:shopper.id}}),0);assert.equal((await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:a.id}})).status,'EXPIRED');checks++;
  await db.rewardShopperStripeCheckoutAttempt.update({where:{id:next.id},data:{status:'REVIEW_REQUIRED',version:1,updatedAt:expired}});
  Object.assign(p.target,{sessionId:'cs_test_ReviewedFixture',attemptId:next.id});Object.assign(p.values.session,{id:p.target.sessionId,client_reference_id:next.id,metadata:{ruvanasCheckoutAttempt:next.id}});
  const reviewed=await service.recoverExpired({...input,attemptId:next.id,sessionId:p.target.sessionId,expectedVersion:1});assert.equal(reviewed.ok,true,JSON.stringify(reviewed));
  const reviewedSaved=await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:next.id}});assert.equal(reviewedSaved.status,'EXPIRED');assert.equal(reviewedSaved.version,2);checks++;
  assert.deepEqual(await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:sibling.id}}),siblingBefore);assert.deepEqual(await db.rewardShopperStripeCheckoutReconciliation.findUnique({where:{attemptId:sibling.id}}),siblingAuditBefore);checks++;
  console.log(JSON.stringify({diagnostic:'LOCAL_EXPIRED_RECOVERY_DATABASE',checks,passed:true,providerNetwork:false}));
 }finally{await db.$disconnect();}
});
