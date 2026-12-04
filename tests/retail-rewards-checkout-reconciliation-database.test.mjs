import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createCheckoutNoSessionReconciliation} from '../lib/retail-rewards/checkout-no-session-reconciliation.mjs';
import {PILOT_PREPARATION_SESSION_SELECT} from '../lib/retail-rewards/pilot-preparation-context.mjs';
import {reconciliationProviderFixture} from './fixtures/checkout-reconciliation-provider.mjs';
const requested=process.env.RUN_CHECKOUT_RECONCILIATION_DATABASE_TESTS==='1';
test('isolated PostgreSQL preserves history and enforces atomic no-session reconciliation', {skip:!requested}, async()=>{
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
  const now=new Date(),earlier=new Date(+now-3*3600000),expired=new Date(+now-2*3600000),tag=randomUUID().replaceAll('-','');
  const p=reconciliationProviderFixture({env:{RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS:'admin@example.invalid',RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL:'admin@example.invalid'}});p.setTime(now);
  const actor=await db.user.create({data:{email:'admin@example.invalid',passwordHash:'synthetic-not-a-login',role:'SUPER_ADMIN'}});
  await db.privatePreviewAccess.create({data:{userId:actor.id,enabled:true,passwordEnabled:true,pillars:[]}});
  const session=await db.session.create({data:{userId:actor.id,tokenHash:tag.repeat(2),authMethod:'PREVIEW_PASSWORD',createdAt:new Date(+now-3600000),lastSeenAt:now,expiresAt:new Date(+now+3600000)}});
  const org=await db.organisation.create({data:{name:'Synthetic reconciliation shop',slug:'reconcile-'+tag}});
  const shopper=await db.rewardShopper.create({data:{status:'ACTIVE',createdAt:earlier}});
  await db.rewardShopperSetup.create({data:{shopperId:shopper.id,emailCanonical:'synthetic-reconcile@example.invalid',organisationId:org.id,createdByUserId:actor.id,createdAt:earlier}});
  const binding=await db.rewardShopperStripeCustomerBinding.create({data:{shopperId:shopper.id,accountId:p.config.accountId,customerId:'cus_UnpaidFixture',createdByUserId:actor.id,createdAt:earlier}});
  const a=await db.rewardShopperStripeCheckoutAttempt.create({data:{bindingId:binding.id,shopperId:shopper.id,requestKey:randomUUID(),priceId:p.config.priceId,productId:p.config.productId,currency:'EUR',unitAmountMinor:1500,createdAt:earlier,expiresAt:expired,updatedAt:earlier}});
  await db.rewardShopperStripeCheckoutAttempt.update({where:{id:a.id},data:{status:'REVIEW_REQUIRED',version:1,updatedAt:new Date(+expired+1000)}});
  const before=await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:a.id}});
  const input={organisationId:org.id,shopperId:shopper.id,attemptId:a.id,expectedVersion:1,confirmClose:true};
  const audit={attemptId:a.id,attemptVersion:1,actorUserId:actor.id,actorSessionId:session.id,organisationId:org.id,accountId:p.config.accountId,customerId:binding.customerId,
   reasonCode:'NO_PROVIDER_HISTORY_AFTER_EXPIRY',evidenceDigest:'a'.repeat(64),observedAt:now,closedAt:now};
  await assert.rejects(db.rewardShopperStripeCheckoutAttempt.update({where:{id:a.id},data:{status:'CLOSED_NO_SESSION',version:2,updatedAt:now}}));checks++;
  await assert.rejects(db.rewardShopperStripeCheckoutReconciliation.create({data:audit}));checks++;
  assert.equal(await db.rewardShopperStripeCheckoutReconciliation.count(),0);checks++;
  await assert.rejects(db.$transaction(async tx=>{await tx.rewardShopperStripeCheckoutReconciliation.create({data:{...audit,attemptVersion:0}});}));checks++;
  const transact=db.$transaction.bind(db);
  db.$transaction=async(...args)=>{try{return await transact(...args);}catch(e){console.log(JSON.stringify({syntheticTransactionFailure:e.code,name:e.name,message:e.message,stack:e.stack?.split('\n').slice(0,4)}));throw e;}};
  const service=createCheckoutNoSessionReconciliation({db,env:p.env,provider:p.provider,clock:()=>now,loadScope:async(_db,id)=>{assert.equal(id,org.id);return{state:{grant:{revokedAt:null}},setups:[{shopperId:shopper.id}]};},
   loadSession:()=>db.session.findUnique({where:{id:session.id},select:PILOT_PREPARATION_SESSION_SELECT})});
  assert.equal((await service.closeNoSession(input,{dryRun:true})).dryRun,true);assert.equal(await db.rewardShopperStripeCheckoutReconciliation.count(),0);checks++;
  const results=await Promise.all([service.closeNoSession(input),service.closeNoSession(input)]);assert.ok(results.some(x=>x.ok),JSON.stringify(results));checks++;
  const saved=await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:a.id}});
  assert.equal(saved.status,'CLOSED_NO_SESSION');assert.equal(saved.version,2);assert.equal(saved.requestKey,before.requestKey);assert.equal(saved.bindingId,before.bindingId);assert.equal(saved.providerSessionId,null);checks++;
  const records=await db.rewardShopperStripeCheckoutReconciliation.findMany();assert.equal(records.length,1);const record=records[0];checks++;
  assert.equal((await service.closeNoSession(input)).replayed,true);checks++;
  for(const operation of [()=>db.rewardShopperStripeCheckoutReconciliation.update({where:{id:record.id},data:{reasonCode:'OTHER'}}),
   ()=>db.rewardShopperStripeCheckoutReconciliation.delete({where:{id:record.id}}),()=>db.$executeRawUnsafe('TRUNCATE "RewardShopperStripeCheckoutReconciliation"'),
   ()=>db.rewardShopperStripeCheckoutAttempt.delete({where:{id:a.id}}),
   ()=>db.rewardShopperStripeCheckoutAttempt.update({where:{id:a.id},data:{status:'CREATING',version:3,updatedAt:now}})]){await assert.rejects(operation());checks++;}
  const next=await db.rewardShopperStripeCheckoutAttempt.create({data:{bindingId:binding.id,shopperId:shopper.id,requestKey:randomUUID(),priceId:p.config.priceId,productId:p.config.productId,currency:'EUR',unitAmountMinor:1500,createdAt:now,expiresAt:new Date(+now+3600000),updatedAt:now}});
  assert.notEqual(next.id,a.id);assert.equal(await db.rewardShopperMembership.count({where:{shopperId:shopper.id}}),0);assert.equal((await db.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:a.id}})).status,'CLOSED_NO_SESSION');checks++;
  console.log(JSON.stringify({diagnostic:'LOCAL_RECONCILIATION_DATABASE',checks,passed:true,providerNetwork:false}));
 }finally{await db.$disconnect();}
});
