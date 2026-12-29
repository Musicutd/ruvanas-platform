import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { realpathSync, existsSync } from "node:fs";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { isIP } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createRewardsDatabaseAdapter } from "../../lib/retail-rewards/database-adapter.mjs";
import { requireRetailRewardsAccess } from "../../lib/retail-rewards/access.mjs";
import { resolveEntitlements } from "../../lib/entitlements.mjs";
import { createRewardOfferService } from "../../lib/retail-rewards/offer-service.mjs";
import { createFreeMerchantSetupService } from "../../lib/retail-rewards/free-merchant-setup-service.mjs";
import { createRewardCheckoutService } from "../../lib/retail-rewards/checkout-service.mjs";
import { createRewardReportingService } from "../../lib/retail-rewards/reporting-service.mjs";
import { requireRewardShopperAccess, hashShopperSessionToken } from "../../lib/retail-rewards/shopper-access.mjs";
import { PILOT_PREPARATION_SESSION_SELECT } from "../../lib/retail-rewards/pilot-preparation-context.mjs";
import { transitionPlayerLifecycle } from "../../lib/player-command-service.js";
import { createSubscriberPlayer } from "../../lib/subscriber-player-setup.mjs";
import { enrolPlayerCode } from "../../lib/player-enrolment.mjs";
import { claimPlayerListenerLease } from "../../lib/player-listener-lease.mjs";

export function freeMerchantDatabaseRequested(env){
  // A misconfigured dedicated job must fail instead of reporting green skips.
  if(env.GITHUB_JOB==="rewards-free-merchants-database")assert.equal(env.RUVANAS_REWARDS_FREE_MERCHANT_CI_TEST,"1");
  return env.RUVANAS_REWARDS_FREE_MERCHANT_LOCAL_TEST!==undefined||env.RUVANAS_REWARDS_FREE_MERCHANT_CI_TEST!==undefined;
}
const requested = freeMerchantDatabaseRequested(process.env);
const CI_URL = "postgresql://free_merchants_ci:free_merchants_ci@127.0.0.1:5432/ruvanas_free_merchants_ci?connection_limit=6";
const NOW = new Date("2026-12-07T12:00:00.000Z"), END = new Date("2027-12-07T12:00:00.000Z");
const rollback = new Error("ROLLBACK_OWNED_FREE_MERCHANT_FIXTURE");
const samePath = (a,b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const limits = Object.freeze({activeOffers:10,locations:1,staffSeats:3,monthlyRedemptions:1000,analyticsRetentionDays:90,exportEnabled:true,brandingEnabled:false});

export function freeMerchantDatabaseTarget(env, { realpath=realpathSync, platform=process.platform }={}) {
  assert.equal(env.RUN_DATABASE_TESTS,"1");
  assert.equal(env.RUVANAS_REWARDS_CI_TEST,undefined);
  for(const [key,value] of Object.entries(env)) if(key.startsWith("RUVANAS_RETAIL_REWARDS_")&&key.endsWith("_ENABLED")) assert.equal(value,"false");
  assert.equal(env.RUVANAS_RETAIL_REWARDS_ENABLED,"false");
  const url = new URL(env.RUVANAS_REWARDS_DATABASE_URL);
  assert.equal(url.protocol,"postgresql:"); assert.equal(url.hostname,"127.0.0.1"); assert.equal(url.hash,""); assert.equal(env.DATABASE_URL,url.href);
  if(env.RUVANAS_REWARDS_FREE_MERCHANT_CI_TEST!==undefined){
    assert.equal(env.RUVANAS_REWARDS_FREE_MERCHANT_CI_TEST,"1");assert.equal(env.RUVANAS_REWARDS_FREE_MERCHANT_LOCAL_TEST,undefined);
    for(const key of ["RUVANAS_REWARDS_CLUSTER_DIR","RUVANAS_REWARDS_ROLLBACK_ROOT","RUVANAS_REWARDS_FREE_MERCHANT_BACKUP_DIR"])assert.equal(env[key],undefined);
    assert.equal(platform,"linux");
    for(const [key,value]of Object.entries({GITHUB_ACTIONS:"true",CI:"true",GITHUB_WORKFLOW:"CI",GITHUB_JOB:"rewards-free-merchants-database",RUNNER_ENVIRONMENT:"github-hosted",RUNNER_OS:"Linux"}))assert.equal(env[key],value);
    assert.match(env.GITHUB_REPOSITORY||"",/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);assert.match(env.GITHUB_RUN_ID||"",/^[1-9][0-9]*$/);assert.match(env.GITHUB_RUN_ATTEMPT||"",/^[1-9][0-9]*$/);
    assert.equal(url.href,CI_URL);assert.equal(env.PG_BINDIR,"/usr/lib/postgresql/16/bin");
    const serverHost=env.RUVANAS_FREE_MERCHANT_CI_SERVER_ADDRESS;assert.equal(isIP(serverHost??""),4);assert.match(serverHost,/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/);
    const runnerTemp=realpath(env.RUNNER_TEMP),workspace=realpath(env.GITHUB_WORKSPACE);assert.ok(path.isAbsolute(runnerTemp));assert.match(runnerTemp,/\/work\/_temp$/);assert.ok(path.isAbsolute(workspace));
    const baseline=realpath(path.join(workspace,"free-merchant-baseline"));assert.equal(baseline,path.join(workspace,"free-merchant-baseline"));
    return{mode:"CI",url,cluster:"/var/lib/postgresql/data/free-merchants-ci",database:"ruvanas_free_merchants_ci",role:"free_merchants_ci",serverHost,
      artifacts:path.join(runnerTemp,"ruvanas-free-merchants"),binaries:env.PG_BINDIR,baseline,platform};
  }
  assert.equal(env.RUVANAS_REWARDS_FREE_MERCHANT_LOCAL_TEST,"1");assert.equal(env.RUVANAS_FREE_MERCHANT_CI_SERVER_ADDRESS,undefined);
  assert.equal(url.username,"free_rewards_fixture"); assert.equal(url.password,"");
  assert.equal(url.pathname,"/rewards_free_merchants_fixture"); assert.ok(Number(url.port)>1024&&Number(url.port)<=65535); assert.equal(url.search,"?connection_limit=6");
  const cluster=realpath(env.RUVANAS_REWARDS_CLUSTER_DIR); assert.ok(path.isAbsolute(cluster));
  assert.match(cluster.replaceAll("\\","/"),/\/rewards-free-merchants-20261207\/pg-[0-9]+-[a-f0-9]{6}\/cluster$/);
  return {mode:"LOCAL",url,cluster,database:"rewards_free_merchants_fixture",role:"free_rewards_fixture",serverHost:"127.0.0.1",platform};
}
export async function openFreeMerchantDatabase(env, { createClient=async url=>{const {PrismaClient}=await import("@prisma/client");return new PrismaClient({datasourceUrl:url})},...options}={}) {
  const target=freeMerchantDatabaseTarget(env,options),db=await createClient(target.url.href);
  try {const [row]=await db.$queryRawUnsafe("SELECT current_setting('data_directory') AS directory,current_database() AS database,current_user AS role,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('server_version_num')::integer AS version");
    if(target.mode==="CI")assert.equal(row.directory,target.cluster);else assert.ok(samePath(row.directory,target.cluster));
    assert.equal(row.database,target.database);assert.equal(row.role,target.role);assert.equal(row.host,target.serverHost);assert.equal(row.port,Number(target.url.port));assert.ok(row.version>=160000&&row.version<170000);return{db,target};
  } catch(error){await db.$disconnect();throw error}
}
const sampleEnv=()=>({RUN_DATABASE_TESTS:"1",RUVANAS_REWARDS_FREE_MERCHANT_LOCAL_TEST:"1",RUVANAS_RETAIL_REWARDS_ENABLED:"false",DATABASE_URL:"postgresql://free_rewards_fixture@127.0.0.1:55445/rewards_free_merchants_fixture?connection_limit=6",RUVANAS_REWARDS_DATABASE_URL:"postgresql://free_rewards_fixture@127.0.0.1:55445/rewards_free_merchants_fixture?connection_limit=6",RUVANAS_REWARDS_CLUSTER_DIR:path.resolve("output/rewards-free-merchants-20261207/pg-1234567890-aabbcc/cluster")});
test("Free merchant database checks reject unowned and enabled targets before connecting",async()=>{
  assert.equal(freeMerchantDatabaseTarget(sampleEnv(),{realpath:v=>v}).url.hostname,"127.0.0.1");
  for(const patch of [{RUN_DATABASE_TESTS:"0"},{RUVANAS_REWARDS_FREE_MERCHANT_LOCAL_TEST:"true"},{RUVANAS_RETAIL_REWARDS_ENABLED:"true"},{RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED:"true"},{RUVANAS_REWARDS_CI_TEST:"1"},{RUVANAS_REWARDS_CLUSTER_DIR:"C:/unowned/cluster"},{DATABASE_URL:"postgresql://production.invalid/database"},{RUVANAS_REWARDS_DATABASE_URL:"postgresql://free_rewards_fixture@production.invalid:55445/rewards_free_merchants_fixture?connection_limit=6"}]){
    let constructed=0;await assert.rejects(openFreeMerchantDatabase({...sampleEnv(),...patch},{realpath:v=>v,createClient:()=>{constructed++;}}));assert.equal(constructed,0);
  }
});
const ciEnv=()=>({RUN_DATABASE_TESTS:"1",RUVANAS_REWARDS_FREE_MERCHANT_CI_TEST:"1",DATABASE_URL:CI_URL,RUVANAS_REWARDS_DATABASE_URL:CI_URL,
 RUVANAS_RETAIL_REWARDS_ENABLED:"false",PG_BINDIR:"/usr/lib/postgresql/16/bin",RUNNER_TEMP:"/home/runner/work/_temp",GITHUB_WORKSPACE:path.resolve("output/synthetic-ci-workspace"),
 GITHUB_ACTIONS:"true",CI:"true",GITHUB_WORKFLOW:"CI",GITHUB_JOB:"rewards-free-merchants-database",RUNNER_ENVIRONMENT:"github-hosted",RUNNER_OS:"Linux",
 GITHUB_REPOSITORY:"synthetic/repository",GITHUB_RUN_ID:"123",GITHUB_RUN_ATTEMPT:"1",RUVANAS_FREE_MERCHANT_CI_SERVER_ADDRESS:"172.18.0.2"});
test("Free merchant CI accepts only its exact disposable GitHub-hosted PostgreSQL target",async()=>{
 const options={platform:"linux",realpath:value=>value},env=ciEnv();assert.equal(freeMerchantDatabaseTarget(env,options).mode,"CI");
 assert.equal(freeMerchantDatabaseRequested({}),false);assert.equal(freeMerchantDatabaseRequested(env),true);
 for(const value of [undefined,"0","true"])assert.throws(()=>freeMerchantDatabaseRequested({...env,RUVANAS_REWARDS_FREE_MERCHANT_CI_TEST:value}));
 for(const patch of [{RUN_DATABASE_TESTS:"0"},{RUVANAS_REWARDS_FREE_MERCHANT_CI_TEST:"true"},{RUVANAS_REWARDS_CI_TEST:"1"},{RUVANAS_REWARDS_FREE_MERCHANT_LOCAL_TEST:"1"},
  {GITHUB_JOB:"validate"},{GITHUB_ACTIONS:undefined},{RUNNER_ENVIRONMENT:"self-hosted"},{GITHUB_RUN_ID:"0"},{RUNNER_OS:"Windows"},
  {RUVANAS_REWARDS_CLUSTER_DIR:"/production"},{RUVANAS_REWARDS_ROLLBACK_ROOT:"/foreign/client"},{RUVANAS_REWARDS_FREE_MERCHANT_BACKUP_DIR:"/foreign/backup"},
  {PG_BINDIR:"/tmp/bin"},{RUVANAS_RETAIL_REWARDS_ENABLED:"true"},{RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED:"true"},
  ...[undefined,"127.0.0.1","1.1.1.1","172.32.0.2","172.18.0.2\n10.0.0.1"].map(value=>({RUVANAS_FREE_MERCHANT_CI_SERVER_ADDRESS:value})),
  ...[CI_URL.replace("127.0.0.1","production.invalid"),CI_URL.replace("ruvanas_free_merchants_ci?","production?"),CI_URL.replace(":5432/",":5433/"),`${CI_URL}&sslmode=require`]
    .map(value=>({DATABASE_URL:value,RUVANAS_REWARDS_DATABASE_URL:value}))]){
   let constructed=0;await assert.rejects(openFreeMerchantDatabase({...env,...patch},{...options,createClient:()=>{constructed++}}));assert.equal(constructed,0);
 }
 assert.throws(()=>freeMerchantDatabaseTarget(env,{...options,platform:"win32"}));
 assert.throws(()=>freeMerchantDatabaseTarget(env,{...options,realpath:value=>value.endsWith("free-merchant-baseline")?"/foreign/baseline":value}));
});
test("Free merchant CI verifies server identity and disconnects before any write on mismatch",async()=>{
 const env=ciEnv(),options={platform:"linux",realpath:value=>value};
 const identity={directory:"/var/lib/postgresql/data/free-merchants-ci",database:"ruvanas_free_merchants_ci",role:"free_merchants_ci",host:"172.18.0.2",port:5432,version:160016};
 let disconnected=0;
 const opened=await openFreeMerchantDatabase(env,{...options,createClient:()=>({$queryRawUnsafe:async()=>[identity],$disconnect:async()=>{disconnected++}})});await opened.db.$disconnect();assert.equal(disconnected,1);
 for(const patch of [{directory:"/production"},{database:"production"},{role:"postgres"},{host:"10.0.0.1"},{port:5433},{version:150000},{version:170000}]){
  const before=disconnected;await assert.rejects(openFreeMerchantDatabase(env,{...options,createClient:()=>({$queryRawUnsafe:async()=>[{...identity,...patch}],$disconnect:async()=>{disconnected++}})}));assert.equal(disconnected,before+1);
 }
});

const on={RUVANAS_RETAIL_REWARDS_ENABLED:"true",RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED:"false",RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED:"true",RUVANAS_RETAIL_REWARDS_CHECKOUT_ENABLED:"true",RUVANAS_RETAIL_REWARDS_REPORTS_ENABLED:"true",SESSION_SECRET:"synthetic-local-free-merchant-test-secret-only"};
const allowed=result=>{assert.equal(result?.ok,true,`Expected allowed synthetic operation: ${JSON.stringify(result)}`);return result};
const refused=(result,codes)=>{assert.equal(result?.ok,false);if(codes)assert.ok([codes].flat().includes(result.code),`Unexpected safe denial ${JSON.stringify(result)}`);return result};
async function setupServiceFixture(db){
 const admin=await baseFixture(db,"superadmin");await db.user.update({where:{id:admin.user.id},data:{role:"SUPER_ADMIN"}});
 await db.session.update({where:{id:admin.session.id},data:{createdAt:new Date(NOW.getTime()-60000),lastSeenAt:NOW}});
 const loadSession=()=>db.session.findUnique({where:{id:admin.session.id},select:PILOT_PREPARATION_SESSION_SELECT});
 const setup=createFreeMerchantSetupService({db,loadSession,clock:()=>NOW,env:{RUVANAS_RETAIL_REWARDS_ENABLED:"false",RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED:"false",RUVANAS_PUBLIC_REGISTRATION_ENABLED:"false"},hashPassword:async()=>`$2b$12$${"a".repeat(53)}`});
 const suffix=randomUUID().replaceAll("-","");
 const input={operation:"create",name:`Synthetic free Rewards ${suffix}`,ownerName:"Synthetic merchant",ownerEmail:`free-${suffix}@example.invalid`,password:`local-fixture-${randomUUID()}`,confirmCreate:true,locationName:"Synthetic main shop",timezone:"Europe/Malta",city:"Hamrun",countryCode:"MT"};
 const saved=allowed(await setup.run(input));
 const organisation=await db.organisation.findUnique({where:{id:saved.merchant.organisationId}}),user=await db.user.findUnique({where:{id:saved.ownerId}}),location=await db.location.findUnique({where:{id:saved.locationId}}),program=await db.rewardProgram.findUnique({where:{organisationId:organisation.id}});
 const member=await db.organisationMember.findUnique({where:{userId_organisationId:{organisationId:organisation.id,userId:user.id}}});
 const session=await db.session.create({data:{userId:user.id,activeOrganisationId:organisation.id,tokenHash:`free-session-${suffix}`,authMethod:"PASSWORD",expiresAt:END,createdAt:new Date(NOW.getTime()-60000),lastSeenAt:NOW}});
 return{admin,setup,input,saved,f:{prefix:`free_${suffix}`,organisation,user,member,location,program,session}};
}
async function shopperFixture(db){
 const shopper=await db.rewardShopper.create({data:{status:"ACTIVE",displayName:"Synthetic free merchant shopper"}});
 const membership=await db.rewardShopperMembership.create({data:{shopperId:shopper.id,status:"ACTIVE",startsAt:NOW,expiresAt:END}});
 const token=createHash("sha256").update(randomUUID()).digest("hex");
 const session=await db.rewardShopperSession.create({data:{shopperId:shopper.id,authVersion:1,tokenHash:hashShopperSessionToken(token,on.SESSION_SECRET),createdAt:new Date(NOW.getTime()-60000),expiresAt:new Date(NOW.getTime()+3600000)}});
 return{shopper,membership,session,token};
}
function checkout(db,f,shopper){return createRewardCheckoutService({db,env:on,clock:()=>NOW,loadContext:contextFor(db,f),loadShopper:tx=>requireRewardShopperAccess({db:tx,env:on,token:shopper.token,clock:()=>NOW})})}
async function suspendWhileQueued(db,f,operation){
 let unlock,locked;const barrier=new Promise(resolve=>locked=resolve),release=new Promise(resolve=>unlock=resolve);
 const blocker=db.$transaction(async tx=>{await tx.$queryRaw`SELECT "id" FROM "RewardProgram" WHERE "id"=${f.program.id} FOR UPDATE`;locked();await release;const current=await tx.rewardMerchantParticipation.findUnique({where:{organisationId:f.organisation.id}});await transition(tx,f,current,"SUSPENDED");await tx.rewardProgram.update({where:{id:f.program.id},data:{status:"PAUSED"}})},{timeout:20000});
 await barrier;let pending;
 try{
  pending=operation();const deadline=Date.now()+10000;
  while(true){const[wait]=await db.$queryRawUnsafe("SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%RewardProgram%FOR UPDATE%'");if(wait.waiting>0)break;assert.ok(Date.now()<deadline,"Operation did not wait for the real programme lock");await new Promise(resolve=>setTimeout(resolve,20))}
 }finally{unlock();await blocker}
 return pending;
}

async function prepareWhilePlayerQueued(db,admin,f,operation){
 let unlock,locked;const barrier=new Promise(resolve=>locked=resolve),release=new Promise(resolve=>unlock=resolve);
 const wrapped=new Proxy(db,{get(target,key){if(key==="$transaction")return(callback,options)=>target.$transaction(tx=>callback(new Proxy(tx,{get(client,field){
  if(field==="$queryRaw")return async(strings,...values)=>{const rows=await client.$queryRaw(strings,...values);if(/FROM "Organisation".*FOR UPDATE/s.test(strings.join("?"))){locked();await release}return rows};
  const value=client[field];return typeof value==="function"?value.bind(client):value;
 }})),options);const value=target[key];return typeof value==="function"?value.bind(target):value}});
 const setup=createFreeMerchantSetupService({db:wrapped,loadSession:()=>db.session.findUnique({where:{id:admin.session.id},select:PILOT_PREPARATION_SESSION_SELECT}),clock:()=>NOW,env:{RUVANAS_RETAIL_REWARDS_ENABLED:"false"}});
 const preparation=setup.run({operation:"prepareExisting",organisationId:f.organisation.id,locationId:f.location.id,confirm:true});
 await barrier;let pending;
 try{pending=operation().then(value=>({value}),error=>({error}));const deadline=Date.now()+10000;
  while(true){const[wait]=await db.$queryRawUnsafe("SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%Organisation%FOR SHARE%'");if(wait.waiting>0)break;assert.ok(Date.now()<deadline,"Player operation did not wait for the real organisation lock");await new Promise(resolve=>setTimeout(resolve,20))}
 }finally{unlock();allowed(await preparation)}
 return pending;
}

async function prepareWhileRewardQueued(db,admin,f,operation){
 let unlock,locked;const barrier=new Promise(resolve=>locked=resolve),release=new Promise(resolve=>unlock=resolve);
 const wrapped=new Proxy(db,{get(target,key){if(key==="$transaction")return(callback,options)=>target.$transaction(tx=>callback(new Proxy(tx,{get(client,field){
  if(field==="$queryRaw")return async(strings,...values)=>{const rows=await client.$queryRaw(strings,...values);if(/FROM "RewardProgram".*FOR UPDATE/s.test(strings.join("?"))){locked();await release}return rows};
  const value=client[field];return typeof value==="function"?value.bind(client):value;
 }})),options);const value=target[key];return typeof value==="function"?value.bind(target):value}});
 const setup=createFreeMerchantSetupService({db:wrapped,loadSession:()=>db.session.findUnique({where:{id:admin.session.id},select:PILOT_PREPARATION_SESSION_SELECT}),clock:()=>NOW,env:{RUVANAS_RETAIL_REWARDS_ENABLED:"false"}});
 const preparation=setup.run({operation:"prepareExisting",organisationId:f.organisation.id,locationId:f.location.id,confirm:true});
 await barrier;let pending;
 try{pending=operation().then(value=>({value}),error=>({error}));const deadline=Date.now()+10000;
  while(true){const[wait]=await db.$queryRawUnsafe("SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%RewardProgram%FOR UPDATE%'");if(wait.waiting>0)break;assert.ok(Date.now()<deadline,"Legacy Rewards operation did not wait for the real programme lock");await new Promise(resolve=>setTimeout(resolve,20))}
 }finally{unlock();allowed(await preparation)}
 return pending;
}

test("Independent free shop onboarding from an empty workspace through approved offer and scoped checkout", {
  skip: !requested && "Requires the owned PostgreSQL 16 free merchant fixture."
}, async t => {
  const { createPilotCashierService } = await import("../../lib/retail-rewards/pilot-cashier-provisioning.mjs");
  const { createDormantShopperService } = await import("../../lib/dormant-shopper-provisioning.mjs");
  const { createRewardPilotAdminService } = await import("../../lib/retail-rewards/pilot-admin-service.mjs");
  const { safePilotAdminResult } = await import("../../lib/retail-rewards/pilot-admin-dtos.mjs");
  const { pilotPublishingReady } = await import("../../lib/retail-rewards/pilot-admin-ui.mjs");
  const { createRewardStaffAdminService } = await import("../../lib/retail-rewards/staff-admin-service.mjs");
  const { createPilotLoginService } = await import("../../lib/retail-rewards/pilot-login-service.mjs");
  const { createRewardsContextLoader } = await import("../../lib/retail-rewards/context-loader.mjs");
  const { getSessionFromToken, hashSessionToken } = await import("../../lib/session-lookup.js");
  const { createShopperAuthService } = await import("../../lib/retail-rewards/shopper-auth-service.mjs");
  const { pilotPreviewEnvironment } = await import("../fixtures/rewards-pilot-preview.mjs");
  const { db } = await openFreeMerchantDatabase(process.env);
  const unique = randomUUID(), email = role => `${role}-${unique}@example.invalid`;
  const adminToken = randomUUID(), password = randomUUID(), cashierPassword = randomUUID();
  const closed = {
    RUVANAS_PRIVATE_PREVIEW_ENABLED: "1", RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: email("admin"),
    RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: email("admin"), RUVANAS_PUBLIC_URL: "https://preview.example.invalid",
    RUVANAS_PUBLIC_COMING_SOON_URL: "https://public.example.invalid/", RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false",
    RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false",
    RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "false", SESSION_SECRET: randomUUID()
  };
  const expectOk = (value, step) => { assert.equal(value.ok, true, `${step} declined (${value.code})`); return value; };
  const later = minutes => new Date(Date.now() + minutes * 60_000);
  try {
    // Only the platform administrator exists initially. No merchant, member,
    // location, staff grant, offer, profile or shopper is inserted by this fixture.
    const admin = await db.user.create({ data: { email: email("admin"), role: "SUPER_ADMIN", passwordHash: "fixture-only" } });
    await db.privatePreviewAccess.create({ data: { userId: admin.id, enabled: true, passwordEnabled: true, pillars: [] } });
    const adminSession = await db.session.create({ data: { userId: admin.id, authMethod: "PREVIEW_PASSWORD",
      tokenHash: hashSessionToken(adminToken, closed.SESSION_SECRET), expiresAt: later(60) } });
    const loadSession = (client = db) => client.session.findUnique({ where: { id: adminSession.id }, select: PILOT_PREPARATION_SESSION_SELECT });
    const setup = createFreeMerchantSetupService({ db, env: closed, loadSession });
    const plans = await db.plan.count();
    const created = expectOk(await setup.run({ operation: "create", name: `Independent shop ${unique}`,
      ownerName: "Local shop owner", ownerEmail: email("owner"), password, locationName: "Independent branch",
      city: "Hamrun", timezone: "Europe/Malta", countryCode: "MT", confirmCreate: true }), "create shop");
    const { organisationId } = created.merchant, { locationId } = created;
    const cashierSetup = createPilotCashierService({ db, env: closed, loadSession });
    const listing = async () => expectOk(await setup.list(), "setup list").merchants.find(row => row.organisationId === organisationId);
    const noMediaOrBilling = async () => {
      assert.equal(await db.plan.count(), plans);
      for (const model of ["subscription", "billingAccount", "rewardEntitlementGrant", "station", "channel", "player"])
        assert.equal(await db[model].count({ where: { organisationId } }), 0, model);
      assert.equal(await db.zone.count({ where: { locationId } }), 0);
    };
    assert.equal(created.merchant.status, "PENDING");
    refused(await cashierSetup.inspect({ organisationId }));
    expectOk(await setup.run({ operation: "transition", organisationId, expectedVersion: 1, status: "ACTIVE", confirm: true }), "activate shop");
    assert.equal((await listing()).onboarding.prepareCashier, false);
    refused(await cashierSetup.inspect({ organisationId }));
    closed.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = JSON.stringify([organisationId]);
    assert.deepEqual((await listing()).onboarding, { prepareCashier: true, prepareShopper: true, reviewPilot: false, manageComplimentary: true });
    assert.equal(expectOk(await cashierSetup.inspect({ organisationId }), "cashier setup").freeMerchant, true);
    const cashier = expectOk(await cashierSetup.create({ organisationId, email: email("cashier"),
      password: cashierPassword, name: "Local cashier", confirmCreate: true }), "create cashier");
    assert.equal(cashier.accessGranted, false);
    assert.equal(cashier.cashier.role, "VIEWER");
    assert.equal(await db.rewardStaffGrant.count({ where: { organisationId } }), 0);
    assert.equal(await db.rewardShopperSetup.count({ where: { organisationId } }), 0);
    const prepared = expectOk(await createDormantShopperService({ db, env: closed, loadSession }).create({
      organisationId, displayName: "Prepared shopper", email: email("shopper"), confirmCreate: true }), "prepare shopper");
    assert.equal(prepared.shopper.status, "DISABLED");
    await noMediaOrBilling();
    refused(await createPilotLoginService({ db, env: closed }).login({ email: email("owner"), password }), "FEATURE_DISABLED");
    t.diagnostic("Closed setup created a shop, owner and separate Viewer without radio, billing or checkout access.");

    // Use an expiring service fixture only. No process settings, provider or website changes.
    const env = { ...closed, ...pilotPreviewEnvironment([organisationId]), RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: admin.email,
      RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: admin.email, RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
      RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STAFF_ADMIN_ENABLED: "true",
      RUVANAS_RETAIL_REWARDS_CHECKOUT_ENABLED: "true" };
    const business = async (role, secret, landing) => {
      const login = expectOk(await createPilotLoginService({ db, env }).login({ email: email(role), password: secret }), role);
      assert.equal(login.landing, landing);
      return { db, env, loadContext: createRewardsContextLoader({ db, env, token: login.rawSessionToken,
        authenticate: (token, options) => getSessionFromToken(token, { ...options, secret: env.SESSION_SECRET }) }) };
    };
    const owner = await business("owner", password, "/dashboard/retail/rewards");
    const clerk = await business("cashier", cashierPassword, "/dashboard/retail/rewards/redeem");
    const staff = createRewardStaffAdminService(owner), checkout = createRewardCheckoutService(clerk);
    const offers = createRewardOfferService(owner);
    const dashboard = expectOk(await offers.list({}), "owner dashboard");
    assert.deepEqual(dashboard.capabilities, { manage: true, publish: true });
    assert.deepEqual(dashboard.locations.map(row => row.id), [locationId]);
    refused(await createRewardOfferService({ ...owner, env: closed }).list({}), "FEATURE_DISABLED");
    const pilot = createRewardPilotAdminService({ db, env, loadContext: async tx => {
      const session = await loadSession(tx);
      return { session, user: session.user };
    } });
    const shopSlug = `shop-${unique}`, offerSlug = `offer-${unique}`;
    assert.deepEqual(expectOk(await pilot.organisations(), "admin workspace picker").organisations.map(row => row.id), [organisationId]);
    const profile = { organisationId, locationId, publicSlug: shopSlug, displayName: "Independent shop",
      description: "Local shop", locality: "Hamrun", countryCode: "MT", confirm: true };
    refused(await pilot.publishShop(profile), "NOT_ENTITLED");
    expectOk(await setup.run({ operation: "setDiscoveryConsent", organisationId, expectedVersion: 2,
      expectedNetworkOptIn: false, networkOptIn: true, confirm: true }), "record consent");
    const terms = { ...offerTerms(locationId), startsAt: later(-1).toISOString(), endsAt: later(1440).toISOString() };
    refused(await createRewardOfferService(clerk).create({ terms }));
    refused(await offers.create({ terms: { ...terms, legalTerms: "" } }));
    refused(await offers.create({ terms: { ...terms, endsAt: null } }));
    const draft = expectOk(await offers.create({ terms }), "save draft").offer;
    const edited = expectOk(await offers.update(draft.id, { expectedVersion: draft.version,
      terms: { ...terms, title: "10% off a purchase of EUR 50" } }), "edit offer").offer;
    const offer = expectOk(await offers.transition(edited.id, "PUBLISH", { expectedVersion: edited.version }), "publish").offer;
    assert.equal(offer.publishedRevision, 1);
    const approval = { organisationId, offerId: offer.id, revision: 1, publicSlug: offerSlug, confirm: true };
    refused(await pilot.approveOffer(approval), "LOCATION_UNAVAILABLE");
    expectOk(await pilot.publishShop(profile), "publish shop");
    refused(await pilot.approveOffer({ ...approval, revision: 2 }), "CONFLICT");
    expectOk(await pilot.approveOffer(approval), "approve published revision");
    t.diagnostic("Owner sign-in, offer terms, edit, publish, consent, profile and revision approval verified.");

    const snapshot = expectOk(await pilot.overview({ organisationId }), "pilot overview");
    assert.ok(pilotPublishingReady(safePilotAdminResult("overview", snapshot)));
    assert.equal(snapshot.grant, null);
    assert.equal(snapshot.preparedShoppers.length, 1);
    const { shopperId, authVersion, preparedAt } = snapshot.preparedShoppers[0];
    assert.equal(shopperId, prepared.shopper.id);
    const invitation = expectOk(await pilot.invitePrepared({ organisationId, shopperId, authVersion, preparedAt,
      email: email("shopper"), expiresAt: later(50).toISOString(), confirm: true }), "prepared invitation");
    const replacement = expectOk(await pilot.reissue({ organisationId, shopperId, confirm: true }), "reissue");
    const auth = createShopperAuthService({ db, env });
    refused(await auth.acceptInvite({ token: invitation.invitationToken, password: randomUUID() }));
    const shopperPassword = randomUUID();
    const accepted = expectOk(await auth.acceptInvite({ token: replacement.invitationToken, password: shopperPassword }), "accept invitation");
    const shopper = expectOk(await auth.login({ email: email("shopper"), password: shopperPassword }), "separate shopper sign-in");
    assert.notEqual(shopper.rawSessionToken, accepted.rawSessionToken);
    const shopping = createRewardCheckoutService({ db, env,
      loadShopper: tx => requireRewardShopperAccess({ db: tx, env, token: shopper.rawSessionToken }) });
    const claim = expectOk(await shopping.claim({ shopSlug, offerSlug, expectedRevision: 1, idempotencyKey: randomUUID() }), "claim").claim;
    const { token } = expectOk(await shopping.credential(claim.id), "checkout credential");
    refused(await checkout.validate({ locationId, token }));
    refused(await createRewardStaffAdminService(clerk).overview());
    const roster = expectOk(await staff.overview(), "staff overview");
    assert.equal(roster.grantExpiresAt, null);
    assert.equal(roster.seatUsage.used, 0);
    const member = roster.members.find(row => row.id === cashier.cashier.id);
    const grant = { memberId: member.id, expectedVersion: member.version, locationIds: [locationId],
      capabilities: ["REDEEM"], expiresAt: later(40).toISOString(), confirm: true };
    refused(await staff.save({ ...grant, capabilities: ["PUBLISH_OFFERS"] }));
    refused(await staff.save({ ...grant, locationIds: ["wrong-location"] }));
    const granted = expectOk(await staff.save(grant), "scoped cashier access");
    assert.equal(expectOk(await staff.overview(), "allocated seat").seatUsage.used, 1);
    assert.deepEqual(expectOk(await checkout.staffLocations(), "checkout locations").locations.map(row => row.id), [locationId]);
    assert.equal(expectOk(await checkout.validate({ locationId, token }), "review").review.offerTitle, edited.draft.title);
    refused(await checkout.validate({ locationId: "wrong-location", token }));
    refused(await createRewardOfferService(clerk).create({ terms }));
    expectOk(await staff.revoke({ memberId: member.id, expectedVersion: granted.version, confirm: true }), "revoke cashier");
    refused(await checkout.validate({ locationId, token }));
    assert.equal(expectOk(await staff.overview(), "recheck").seatUsage.used, 0);
    const history = await db.rewardAuditEvent.findMany({ where: { organisationId, targetType: "STAFF_GRANT" },
      select: { action: true, actorUserId: true, targetId: true } });
    assert.deepEqual(history.map(row => row.action).sort(), ["STAFF_GRANT_CREATED", "STAFF_GRANT_REVOKED"]);
    assert.ok(history.every(row => row.actorUserId === created.ownerId && row.targetId === history[0].targetId));
    assert.equal(await db.rewardRedemption.count({ where: { organisationId } }), 0);
    assert.equal(await db.rewardShopperStripeCustomerBinding.count({ where: { shopperId } }), 0);
    assert.equal(await db.rewardShopperPaymentEvent.count({ where: { shopperId } }), 0);
    expectOk(await setup.run({ operation: "transition", organisationId, expectedVersion: 2, status: "SUSPENDED", confirm: true }), "suspend");
    refused(await cashierSetup.inspect({ organisationId }));
    refused(await offers.list({}), "NOT_ENTITLED");
    assert.equal((await listing()).onboarding.prepareCashier, false);
    await noMediaOrBilling();
    t.diagnostic("Prepared shopper accepted a replacement invitation and signed in again. Cashier review required a scoped grant and failed again after revocation. No sale recorded.");
  } finally { await db.$disconnect(); }
});

test("Free-only merchant service journey retains tenant, quota and replay protections",{skip:!requested&&"Requires owned local PostgreSQL16 fixture."},async t=>{
 const{db}=await openFreeMerchantDatabase(process.env);let setup,f,saved,offer,profile,listing,shopper,service,admin;
 try{
  await t.test("Super Admin prepares and activates a normal merchant with no Retail plan or audio",async()=>{
   ({setup,f,saved,admin}=await setupServiceFixture(db));assert.equal(saved.merchant.status,"PENDING");assert.equal(f.program.status,"DISABLED");assert.equal((await guard(db,f)).ok,false);
   const activeResult=allowed(await setup.run({operation:"transition",organisationId:f.organisation.id,expectedVersion:1,status:"ACTIVE",confirm:true}));assert.equal(activeResult.merchant.version,2);assert.equal((await guard(db,f)).ok,true);
   assert.equal(await db.subscription.count({where:{organisationId:f.organisation.id}}),0);assert.equal(await db.rewardEntitlementGrant.count({where:{organisationId:f.organisation.id}}),0);assert.equal(await db.zone.count({where:{locationId:f.location.id}}),0);assert.equal(resolveEntitlements(null,NOW).retailRadioEnabled,false);
   refused(await setup.run({operation:"transition",organisationId:f.organisation.id,expectedVersion:1,status:"SUSPENDED",confirm:true}),"CONFLICT");
  });
  if(!f)return;
  await t.test("free-only owner creates, edits and publishes an offer through the guarded service",async()=>{
   const offers=createRewardOfferService({db,env:on,loadContext:contextFor(db,f),clock:()=>NOW});
   offer=allowed(await offers.create({terms:offerTerms(f.location.id)})).offer;
   offer=allowed(await offers.update(offer.id,{expectedVersion:offer.version,terms:offerTerms(f.location.id,"Synthetic free shop verified 10%")})).offer;
   offer=allowed(await offers.transition(offer.id,"PUBLISH",{expectedVersion:offer.version})).offer;assert.equal(offer.state,"PUBLISHED");
   const listed=allowed(await offers.list({}));assert.ok(listed.offers.some(x=>x.id===offer.id));
   await db.rewardProgram.update({where:{id:f.program.id},data:{networkOptIn:true}});
   profile=await db.rewardPublicShopProfile.create({data:{organisationId:f.organisation.id,locationId:f.location.id,publicSlug:`shop-${randomUUID()}`,displayName:"Synthetic public free shop",description:"Local database fixture only",locality:"Hamrun",countryCode:"MT",status:"PUBLISHED",networkOptIn:true,publishedAt:NOW}});
   listing=await db.rewardOfferDiscovery.create({data:{organisationId:f.organisation.id,offerId:offer.id,revision:1,publicSlug:`offer-${randomUUID()}`,discoverable:true,approvedAt:NOW}});
   shopper=await shopperFixture(db);service=checkout(db,f,shopper);
  });
  if(!service)return;
  await t.test("claim, cross-shop rejection, exact-once concurrent redemption and repeat-use quota",async()=>{
   const claimInput=()=>({shopSlug:profile.publicSlug,offerSlug:listing.publicSlug,expectedRevision:1,idempotencyKey:randomUUID()});
   const first=allowed(await service.claim(claimInput())).claim,code=allowed(await service.credential(first.id));
   const foreign=await db.$transaction(async tx=>{const x=await baseFixture(tx,"other-shop");await active(tx,x);return x});
   refused(await checkout(db,foreign,shopper).redeem({token:code.token,locationId:foreign.location.id,idempotencyKey:randomUUID(),eligibleSpendMinor:5001,currency:"EUR",termsConfirmed:true}),"CLAIM_UNAVAILABLE");
   const input={token:code.token,locationId:f.location.id,idempotencyKey:randomUUID(),eligibleSpendMinor:5001,currency:"EUR",termsConfirmed:true};
   const [a,b]=await Promise.all([service.redeem(input),service.redeem(input)]);allowed(a);allowed(b);assert.deepEqual(a.receipt,b.receipt);assert.equal(a.receipt.discountMinor,500);assert.equal(await db.rewardRedemption.count({where:{claimId:first.id}}),1);
   const second=allowed(await service.claim(claimInput())).claim,secondCode=allowed(await service.credential(second.id));
   assert.notEqual(second.id,first.id);allowed(await service.redeem({...input,token:secondCode.token,idempotencyKey:randomUUID()}));refused(await service.claim(claimInput()),"LIMIT_REACHED");
   assert.equal(await db.rewardRedemption.count({where:{organisationId:f.organisation.id}}),2);
  });
  await t.test("free-only report matches immutable receipts without an audio subscription",async()=>{
   const reports=createRewardReportingService({db,env:on,loadContext:contextFor(db,f),clock:()=>NOW});
   const result=allowed(await reports.report({locationId:f.location.id,fromDate:"2026-12-07",toDate:"2026-12-07",view:"REDEMPTIONS"}));assert.equal(result.summary.successfulUses,2);assert.equal(result.summary.netUses,2);
   assert.equal(await db.subscription.count({where:{organisationId:f.organisation.id}}),0);
  });
  await t.test("suspension blocks merchant, shopper and reports; resumption keeps all immutable history",async()=>{
   const before=await db.rewardRedemption.findMany({where:{organisationId:f.organisation.id},orderBy:{id:"asc"}});
   const suspended=allowed(await setup.run({operation:"transition",organisationId:f.organisation.id,expectedVersion:2,status:"SUSPENDED",confirm:true}));assert.equal(suspended.merchant.version,3);refused(await guard(db,f),"NOT_ENTITLED");
   refused(await service.claim({shopSlug:profile.publicSlug,offerSlug:listing.publicSlug,expectedRevision:1,idempotencyKey:randomUUID()}));
   refused(await createRewardReportingService({db,env:on,loadContext:contextFor(db,f),clock:()=>NOW}).locations({}),"NOT_ENTITLED");
   allowed(await setup.run({operation:"transition",organisationId:f.organisation.id,expectedVersion:3,status:"ACTIVE",confirm:true}));allowed(await guard(db,f));
   assert.deepEqual(await db.rewardRedemption.findMany({where:{organisationId:f.organisation.id},orderBy:{id:"asc"}}),before);assert.equal(await db.rewardMerchantParticipationAudit.count({where:{organisationId:f.organisation.id}}),4);
  });
  await t.test("queued offer, claim and redemption recheck a committed merchant suspension after the actual programme lock",async()=>{
   for(const kind of ["offer","claim","redemption"]){
    const freshShopper=await shopperFixture(db),checkoutService=checkout(db,f,freshShopper),claimInput={shopSlug:profile.publicSlug,offerSlug:listing.publicSlug,expectedRevision:1,idempotencyKey:randomUUID()};
    let credential;if(kind==="redemption"){const issued=allowed(await checkoutService.claim(claimInput)).claim;credential=allowed(await checkoutService.credential(issued.id))}
    const before={offers:await db.rewardOffer.count({where:{organisationId:f.organisation.id}}),claims:await db.rewardClaim.count({where:{shopperId:freshShopper.shopper.id}}),receipts:await db.rewardRedemption.count({where:{organisationId:f.organisation.id}})};
    const operation=()=>kind==="offer"?createRewardOfferService({db,env:on,loadContext:contextFor(db,f),clock:()=>NOW}).create({terms:offerTerms(f.location.id)}):kind==="claim"?checkoutService.claim(claimInput):checkoutService.redeem({token:credential.token,locationId:f.location.id,idempotencyKey:randomUUID(),eligibleSpendMinor:5001,currency:"EUR",termsConfirmed:true});
    refused(await suspendWhileQueued(db,f,operation));assert.equal(await db.rewardOffer.count({where:{organisationId:f.organisation.id}}),before.offers);assert.equal(await db.rewardClaim.count({where:{shopperId:freshShopper.shopper.id}}),before.claims);assert.equal(await db.rewardRedemption.count({where:{organisationId:f.organisation.id}}),before.receipts);
    const row=await db.rewardMerchantParticipation.findUnique({where:{organisationId:f.organisation.id}});allowed(await setup.run({operation:"transition",organisationId:f.organisation.id,expectedVersion:row.version,status:"ACTIVE",confirm:true}));
   }
  });
  await t.test("preparing an existing Retail organisation preserves its subscription, plan and historic grant exactly",async()=>{
   const legacyFixture=await baseFixture(db,"existing-retail"),legacy=await addLegacy(db,legacyFixture);
   const before={subscription:await db.subscription.findUnique({where:{id:legacy.subscription.id}}),plan:await db.plan.findUnique({where:{id:legacy.plan.id}}),grant:await db.rewardEntitlementGrant.findUnique({where:{id:legacy.grant.id}})};
   const prepared=allowed(await setup.run({operation:"prepareExisting",organisationId:legacyFixture.organisation.id,locationId:legacyFixture.location.id,confirm:true}));assert.equal(prepared.merchant.status,"PENDING");
   allowed(await setup.run({operation:"transition",organisationId:legacyFixture.organisation.id,expectedVersion:1,status:"ACTIVE",confirm:true}));assert.equal((await guard(db,legacyFixture)).tier,"FREE_REWARDS");
   assert.deepEqual({subscription:await db.subscription.findUnique({where:{id:legacy.subscription.id}}),plan:await db.plan.findUnique({where:{id:legacy.plan.id}}),grant:await db.rewardEntitlementGrant.findUnique({where:{id:legacy.grant.id}})},before);
   refused(await setup.run({operation:"prepareExisting",organisationId:legacyFixture.organisation.id,locationId:legacyFixture.location.id,confirm:true}),"CONFLICT");
  });
  await t.test("queued legacy replacement cannot retire a player or issue credentials after free participation is prepared",async()=>{
   const legacy=await baseFixture(db,"historical-player");
   const zone=await db.zone.create({data:{locationId:legacy.location.id,name:"Historical zone",slug:"historical-zone"}});
   const player=await db.player.create({data:{organisationId:legacy.organisation.id,zoneId:zone.id,name:"Historical player",status:"ONLINE"}});
   const before=await db.player.findUnique({where:{id:player.id}});
   const result=await prepareWhilePlayerQueued(db,admin,legacy,()=>transitionPlayerLifecycle(db,{playerId:player.id,organisationId:legacy.organisation.id,
    action:"CREATE_REPLACEMENT",note:"Synthetic queued replacement",actorUserId:legacy.user.id,enrolmentTokenHash:`replacement-${randomUUID()}`,enrolmentExpiresAt:END,now:NOW}));
   assert.match(result.error?.message||"",/Rewards-only shop/);assert.equal(result.value,undefined);
   assert.deepEqual(await db.player.findUnique({where:{id:player.id}}),before);
   assert.equal(await db.player.count({where:{organisationId:legacy.organisation.id}}),1);
   assert.equal(await db.auditLog.count({where:{organisationId:legacy.organisation.id,action:"PLAYER_REPLACEMENT_CREATED"}}),0);
  });
  await t.test("queued legacy player creation rechecks first free participation before creating any device",async()=>{
   const legacy=await baseFixture(db,"historical-zone");
   const zone=await db.zone.create({data:{locationId:legacy.location.id,name:"Historical zone",slug:"historical-zone"}});
   const result=await prepareWhilePlayerQueued(db,admin,legacy,()=>createSubscriberPlayer(db,{organisationId:legacy.organisation.id,actorUserId:legacy.user.id,
    input:{name:"Synthetic queued player",zoneId:zone.id},enrolmentTokenHash:`replacement-${randomUUID()}`,enrolmentExpiresAt:END,instant:NOW}));
   assert.equal(result.error,undefined);assert.equal(result.value?.status,403);
   assert.equal(await db.player.count({where:{organisationId:legacy.organisation.id}}),0);
   assert.equal(await db.auditLog.count({where:{organisationId:legacy.organisation.id,action:"SUBSCRIBER_PLAYER_CREATED"}}),0);
  });
  await t.test("queued legacy enrolment and listening leases cannot use stale absence after first free participation",async()=>{
   for(const kind of ["enrolment","listener"]){
    const legacy=await baseFixture(db,`historical-${kind}`);
    const zone=await db.zone.create({data:{locationId:legacy.location.id,name:"Historical zone",slug:"historical-zone"}});
    const code=createHash("sha256").update(randomUUID()).digest("hex"),sessionHash=createHash("sha256").update(randomUUID()).digest("hex");
    const player=await db.player.create({data:{organisationId:legacy.organisation.id,zoneId:zone.id,name:"Historical player",status:"PENDING_ENROLMENT",enrolmentTokenHash:code,enrolmentExpiresAt:END}});
    const before=await db.player.findUnique({where:{id:player.id}});
    const operation=()=>kind==="enrolment"?enrolPlayerCode(db,{enrolmentTokenHash:code,sessionTokenHash:sessionHash,now:NOW,env:{}}):
      claimPlayerListenerLease(db,{player:{...player,organisation:{subscription:null}},instanceId:randomUUID(),instant:NOW,secret:"synthetic-local-player-lease-test-secret"});
    const result=await prepareWhilePlayerQueued(db,admin,legacy,operation);assert.equal(result.error,undefined);
    if(kind==="enrolment")assert.equal(result.value,null);else assert.equal(result.value?.status,403);
    assert.deepEqual(await db.player.findUnique({where:{id:player.id}}),before);
    assert.equal(await db.playerListenerLease.count({where:{organisationId:legacy.organisation.id}}),0);
    assert.equal(await db.auditLog.count({where:{organisationId:legacy.organisation.id,action:"PLAYER_ENROLLED"}}),0);
   }
  });
  await t.test("queued legacy offer cannot bypass a newly prepared PENDING participation override",async()=>{
   const legacy=await baseFixture(db,"first-participation-legacy"),billing=await addLegacy(db,legacy);
   await db.rewardProgram.update({where:{id:legacy.program.id},data:{status:"ACTIVE"}});allowed(await guard(db,legacy,"MANAGE_OFFERS"));
   const before={subscription:await db.subscription.findUnique({where:{id:billing.subscription.id}}),plan:await db.plan.findUnique({where:{id:billing.plan.id}}),grant:await db.rewardEntitlementGrant.findUnique({where:{id:billing.grant.id}})};
   const offers=createRewardOfferService({db,env:on,loadContext:contextFor(db,legacy),clock:()=>NOW});
   const result=await prepareWhileRewardQueued(db,admin,legacy,()=>offers.create({terms:offerTerms(legacy.location.id)}));
   assert.equal(result.error,undefined);refused(result.value,["NOT_ENTITLED","FORBIDDEN"]);
   assert.equal(await db.rewardOffer.count({where:{organisationId:legacy.organisation.id}}),0);
   assert.equal(await db.rewardAuditEvent.count({where:{organisationId:legacy.organisation.id,action:"OFFER_CREATED"}}),0);
   const participation=await db.rewardMerchantParticipation.findUnique({where:{organisationId:legacy.organisation.id}});
   assert.equal(participation.status,"PENDING");assert.equal(participation.version,1);
   assert.equal(await db.rewardMerchantParticipationAudit.count({where:{organisationId:legacy.organisation.id,action:"PREPARED"}}),1);
   assert.deepEqual({subscription:await db.subscription.findUnique({where:{id:billing.subscription.id}}),plan:await db.plan.findUnique({where:{id:billing.plan.id}}),grant:await db.rewardEntitlementGrant.findUnique({where:{id:billing.grant.id}})},before);
  });
 }finally{await db.$disconnect()}
});
async function synthetic(db,operation){try{await db.$transaction(async tx=>{await operation(tx);await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");throw rollback},{timeout:120000});assert.fail("Expected rollback")}catch(error){if(error!==rollback)throw error}}
async function rejectedSql(tx,sql,params=[],codes=["23514"]){
  await tx.$executeRawUnsafe("SAVEPOINT free_merchant_reject");let failure;
  try{await tx.$executeRawUnsafe(sql,...params);await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE")}catch(error){failure=error}
  await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT free_merchant_reject");await tx.$executeRawUnsafe("RELEASE SAVEPOINT free_merchant_reject");
  assert.ok(failure,"Forbidden write unexpectedly succeeded");assert.ok(codes.includes(failure.meta?.code),`Unexpected database code ${failure.meta?.code}`);
}
async function baseFixture(db,label="owner"){
  const prefix=`free_${randomUUID().replaceAll("-","")}`;
  const organisation=await db.organisation.create({data:{name:`Synthetic free ${label}`,slug:prefix}});
  const user=await db.user.create({data:{email:`${prefix}@example.invalid`,passwordHash:"synthetic-not-an-authentication-credential",role:"OWNER"}});
  const member=await db.organisationMember.create({data:{organisationId:organisation.id,userId:user.id,role:"OWNER"}});
  const program=await db.rewardProgram.create({data:{organisationId:organisation.id,status:"DISABLED"}});
  const location=await db.location.create({data:{organisationId:organisation.id,name:"Synthetic Test Shop",slug:"test-shop",status:"ACTIVE"}});
  const session=await db.session.create({data:{userId:user.id,activeOrganisationId:organisation.id,tokenHash:`${prefix}-synthetic-session`,authMethod:"PASSWORD",expiresAt:END}});
  return{prefix,organisation,user,member,program,location,session};
}
async function prepare(db,f){
  const row=await db.rewardMerchantParticipation.create({data:{organisationId:f.organisation.id,status:"PENDING",policyVersion:1,version:1,startsAt:NOW,expiresAt:null,revokedAt:null,...limits}});
  await db.rewardMerchantParticipationAudit.create({data:{organisationId:f.organisation.id,participationId:row.id,actorUserId:f.user.id,action:"PREPARED",fromStatus:null,toStatus:"PENDING",version:1}});
  return row;
}
async function transition(db,f,row,status){
  const updated=await db.rewardMerchantParticipation.update({where:{id:row.id},data:{status,version:row.version+1,revokedAt:["SUSPENDED","CLOSED"].includes(status)?NOW:null}});
  await db.rewardMerchantParticipationAudit.create({data:{organisationId:f.organisation.id,participationId:row.id,actorUserId:f.user.id,action:status==="ACTIVE"?"ACTIVATED":status,fromStatus:row.status,toStatus:status,version:updated.version}});
  return updated;
}
async function active(db,f){const row=await transition(db,f,await prepare(db,f),"ACTIVE");await db.rewardProgram.update({where:{id:f.program.id},data:{status:"ACTIVE"}});return row}
function contextFor(db,f){return async(tx=db)=>{
 const session=await tx.session.findUnique({where:{id:f.session.id}}),user=await tx.user.findUnique({where:{id:f.user.id},include:{privatePreviewAccess:true}});
 const memberships=await tx.organisationMember.findMany({where:{userId:f.user.id},include:{organisation:{include:{subscription:{include:{plan:true,billingContract:true}}}}}});
 return{session,user,memberships,membership:memberships.find(m=>m.organisationId===session?.activeOrganisationId)||null};
}}
function guard(db,f,action="READ",env={RUVANAS_RETAIL_REWARDS_ENABLED:"true"},locationId){return requireRetailRewardsAccess({action,...(locationId?{locationId}:{})},{env,clock:()=>NOW,loadContext:contextFor(db,f),...createRewardsDatabaseAdapter(db)})}
async function addLegacy(db,f,status="ACTIVE"){
 const plan=await db.plan.create({data:{name:f.prefix,code:f.prefix.toUpperCase(),productFamily:"RETAIL",active:true,monthlyPriceCents:1000,storageLimitGb:1,listenerLimit:1,maxBitrateKbps:128,retailRadioEnabled:true}});
 const subscription=await db.subscription.create({data:{organisationId:f.organisation.id,planId:plan.id,status,currentPeriodEnd:END}});
 const grant=await db.rewardEntitlementGrant.create({data:{organisationId:f.organisation.id,subscriptionId:subscription.id,tier:"REWARDS_STARTER",status:"ACTIVE",startsAt:NOW,expiresAt:END,...limits}});
 return{plan,subscription,grant};
}
function offerTerms(locationId,title="Free shop 10% reusable offer"){return{schemaVersion:1,title,description:"Synthetic coupon",category:"HOME",type:"PERCENT_OFF",percentBps:1000,amountMinor:null,buyQuantity:null,getQuantity:null,currency:"EUR",minimumSpendMinor:5000,exclusions:"Gift cards",legalTerms:"Synthetic test terms only.",combinable:false,startsAt:NOW.toISOString(),endsAt:END.toISOString(),timezone:"Europe/Malta",locationIds:[locationId],usage:"REUSABLE",totalLimit:100,perShopperLimit:10,perShopperDailyLimit:2,pausedClaimsPolicy:"HONOUR_ISSUED"}}

test("Free Rewards merchant PostgreSQL constraints and independent authority",{skip:!requested&&"Requires the owned loopback PostgreSQL16 free-merchant fixture."},async t=>{
 const{db}=await openFreeMerchantDatabase(process.env);
 try{
  await t.test("new ordinary organisation receives no automatic participation or radio subscription",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx);assert.equal(await tx.rewardMerchantParticipation.findUnique({where:{organisationId:f.organisation.id}}),null);assert.equal(await tx.subscription.findUnique({where:{organisationId:f.organisation.id}}),null);assert.equal((await guard(tx,f)).code,"NOT_ENTITLED");
  }));
  await t.test("prepared participation is unusable until explicit activation and does not create audio records",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx);let row=await prepare(tx,f);assert.equal((await guard(tx,f)).code,"NOT_ENTITLED");
   row=await transition(tx,f,row,"ACTIVE");assert.equal((await guard(tx,f)).code,"NOT_ENTITLED");await tx.rewardProgram.update({where:{id:f.program.id},data:{status:"ACTIVE"}});
   const access=await guard(tx,f,"MANAGE_OFFERS");assert.equal(access.ok,true);assert.equal(access.tier,"FREE_REWARDS");assert.deepEqual(access.limits,limits);
   assert.equal(await tx.subscription.count({where:{organisationId:f.organisation.id}}),0);assert.equal(await tx.zone.count({where:{locationId:f.location.id}}),0);
   assert.equal(resolveEntitlements(null,NOW).serviceEnabled,false);
  }));
  await t.test("global Rewards gate stays closed and no context is loaded while disabled",async()=>{
   let reads=0;const result=await requireRetailRewardsAccess({action:"READ"},{env:{RUVANAS_RETAIL_REWARDS_ENABLED:"false"},loadContext:()=>{reads++;throw Error("Must not read")}});assert.equal(result.code,"FEATURE_DISABLED");assert.equal(reads,0);
  });
  await t.test("free access survives cancelled radio subscription and expired legacy Rewards grant",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx);await active(tx,f);const legacy=await addLegacy(tx,f,"CANCELLED");assert.equal((await guard(tx,f)).ok,true);
   await tx.rewardEntitlementGrant.update({where:{id:legacy.grant.id},data:{startsAt:new Date(NOW.getTime()-2000),expiresAt:new Date(NOW.getTime()-1000)}});
   assert.equal((await guard(tx,f)).ok,true);const sub=await tx.subscription.findUnique({where:{id:legacy.subscription.id},include:{plan:true}});assert.equal(resolveEntitlements(sub,NOW).serviceEnabled,false);
  }));
  await t.test("current suspended participation never falls back to old active radio grants; resume retains history",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx);const legacy=await addLegacy(tx,f);let row=await active(tx,f);const oldGrant=await tx.rewardEntitlementGrant.findUnique({where:{id:legacy.grant.id}});
   row=await transition(tx,f,row,"SUSPENDED");assert.equal((await guard(tx,f)).code,"NOT_ENTITLED");assert.deepEqual(await tx.rewardEntitlementGrant.findUnique({where:{id:legacy.grant.id}}),oldGrant);
   row=await transition(tx,f,row,"ACTIVE");assert.equal((await guard(tx,f)).ok,true);assert.equal(row.version,4);
   const events=await tx.rewardMerchantParticipationAudit.findMany({where:{participationId:row.id},orderBy:{version:"asc"}});assert.deepEqual(events.map(x=>[x.version,x.action]),[[1,"PREPARED"],[2,"ACTIVATED"],[3,"SUSPENDED"],[4,"ACTIVATED"]]);assert.deepEqual(await tx.rewardEntitlementGrant.findUnique({where:{id:legacy.grant.id}}),oldGrant);
  }));
  await t.test("membership role, staff scope and expired business sessions stay enforced",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx);await active(tx,f);await tx.organisationMember.update({where:{id:f.member.id},data:{role:"VIEWER"}});
   assert.equal((await guard(tx,f,"MANAGE_OFFERS")).code,"FORBIDDEN");assert.equal((await guard(tx,f,"READ")).code,"FORBIDDEN");
   await tx.rewardStaffGrant.create({data:{organisationId:f.organisation.id,organisationMemberId:f.member.id,scope:"LOCATIONS",locationId:f.location.id,capabilities:["READ","REDEEM"],startsAt:NOW,expiresAt:END}});
   assert.equal((await guard(tx,f,"READ")).ok,true);const foreign=await baseFixture(tx,"foreign");assert.equal((await guard(tx,f,"REDEEM",undefined,foreign.location.id)).code,"LOCATION_UNAVAILABLE");
   await tx.session.update({where:{id:f.session.id},data:{expiresAt:new Date(NOW.getTime()-1)}});assert.equal((await guard(tx,f)).code,"UNAUTHENTICATED");
  }));
  await t.test("participation requires exact same-transaction preparation and transition audit",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx);const row=await prepare(tx,f);await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");await tx.$executeRawUnsafe("SET CONSTRAINTS ALL DEFERRED");
   await rejectedSql(tx,'UPDATE "RewardMerchantParticipation" SET status=\'ACTIVE\',version=2 WHERE id=$1',[row.id]);
   await rejectedSql(tx,'INSERT INTO "RewardMerchantParticipationAudit" (id,"organisationId","participationId","actorUserId",action,"fromStatus","toStatus",version) VALUES ($1,$2,$3,$4,\'ACTIVATED\',\'PENDING\',\'ACTIVE\',2)',[randomUUID(),f.organisation.id,row.id,f.user.id]);
   const other=await baseFixture(tx,"missing-prepared-audit");
   await rejectedSql(tx,'INSERT INTO "RewardMerchantParticipation" SELECT $1,$2,status,"policyVersion",version,"startsAt","expiresAt","revokedAt","activeOffers",locations,"staffSeats","monthlyRedemptions","analyticsRetentionDays","exportEnabled","brandingEnabled","createdAt","updatedAt" FROM "RewardMerchantParticipation" WHERE id=$3',[randomUUID(),other.organisation.id,row.id]);
  }));
  await t.test("direct ACTIVE creation, invalid limits and duplicate tenant rows are rejected",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx);const row=await prepare(tx,f);await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
   for(const patch of ['"activeOffers"=-1','"locations"=1000000001','"policyVersion"=2','"version"=0','"startsAt"=\'infinity\'','"expiresAt"="startsAt"','"revokedAt"=now()','"activeOffers"=9','"expiresAt"=\'2027-01-01\'','"brandingEnabled"=true'])await rejectedSql(tx,`UPDATE "RewardMerchantParticipation" SET ${patch} WHERE id=$1`,[row.id]);
   await rejectedSql(tx,'UPDATE "RewardMerchantParticipation" SET status=\'ACTIVE\',version=2,"activeOffers"=9 WHERE id=$1',[row.id]);
   await rejectedSql(tx,'INSERT INTO "RewardMerchantParticipation" SELECT $1,"organisationId",status,"policyVersion",version,"startsAt","expiresAt","revokedAt","activeOffers",locations,"staffSeats","monthlyRedemptions","analyticsRetentionDays","exportEnabled","brandingEnabled","createdAt","updatedAt" FROM "RewardMerchantParticipation" WHERE id=$2',[randomUUID(),row.id],["23505"]);
   const other=await baseFixture(tx,"other");await rejectedSql(tx,'INSERT INTO "RewardMerchantParticipation" SELECT $1,$2,\'ACTIVE\',"policyVersion",version,"startsAt","expiresAt","revokedAt","activeOffers",locations,"staffSeats","monthlyRedemptions","analyticsRetentionDays","exportEnabled","brandingEnabled","createdAt","updatedAt" FROM "RewardMerchantParticipation" WHERE id=$3',[randomUUID(),other.organisation.id,row.id]);
  }));
  await t.test("cross-organisation audit foreign keys and invalid actor identifiers fail",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx),other=await baseFixture(tx,"foreign");const row=await prepare(tx,f);await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
   await rejectedSql(tx,'INSERT INTO "RewardMerchantParticipationAudit" (id,"organisationId","participationId","actorUserId",action,"fromStatus","toStatus",version) VALUES ($1,$2,$3,$4,\'ACTIVATED\',\'PENDING\',\'ACTIVE\',2)',[randomUUID(),other.organisation.id,row.id,f.user.id],["23503"]);
   await rejectedSql(tx,'INSERT INTO "RewardMerchantParticipationAudit" (id,"organisationId","participationId","actorUserId",action,"fromStatus","toStatus",version) VALUES ($1,$2,$3,$4,\'ACTIVATED\',\'PENDING\',\'ACTIVE\',2)',[randomUUID(),f.organisation.id,row.id,"unsafe@example.invalid"]);
  }));
  await t.test("audit and participation cannot be deleted, truncated or rewritten",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx),row=await active(tx,f);await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
   for(const query of ['UPDATE "RewardMerchantParticipationAudit" SET "actorUserId"="actorUserId" WHERE "participationId"=$1','DELETE FROM "RewardMerchantParticipationAudit" WHERE "participationId"=$1','DELETE FROM "RewardMerchantParticipation" WHERE id=$1'])await rejectedSql(tx,query,[row.id]);
   await rejectedSql(tx,'TRUNCATE "RewardMerchantParticipationAudit"');await rejectedSql(tx,'TRUNCATE "RewardMerchantParticipation" CASCADE');
  }));
  await t.test("CLOSED participation is terminal and history survives closure",()=>synthetic(db,async tx=>{
   const f=await baseFixture(tx);let row=await active(tx,f);row=await transition(tx,f,row,"CLOSED");await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");assert.equal((await guard(tx,f)).code,"NOT_ENTITLED");
   await rejectedSql(tx,'UPDATE "RewardMerchantParticipation" SET status=\'ACTIVE\',version=version+1,"revokedAt"=NULL WHERE id=$1',[row.id]);assert.equal(await tx.rewardMerchantParticipationAudit.count({where:{participationId:row.id}}),3);
  }));
 } finally {await db.$disconnect()}
});

const identifier=value=>{assert.match(value,/^[A-Za-z_][A-Za-z0-9_]*$/);return `"${value}"`};
async function databaseSnapshot(db){
 const tables=(await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).map(x=>x.tablename);
 const rows=await db.$queryRawUnsafe(tables.map(name=>`SELECT '${name}' AS name,count(*)::text AS rows,md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'[]')) AS digest FROM public.${identifier(name)} t`).join(" UNION ALL ")+" ORDER BY name");
 const constraints=await db.$queryRawUnsafe("SELECT c.relname AS relation,k.conname AS name,k.contype AS type,k.condeferrable AS deferrable,k.condeferred AS deferred,pg_get_constraintdef(k.oid) AS definition FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY relation,name");
 const triggers=await db.$queryRawUnsafe("SELECT c.relname AS relation,t.tgname AS name,t.tgenabled AS enabled,pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY relation,name");
 const functions=await db.$queryRawUnsafe("SELECT p.proname AS name,pg_get_function_identity_arguments(p.oid) AS arguments,pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind='f' ORDER BY name,arguments");
 const merchantIndexes=await db.$queryRawUnsafe("SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND tablename IN ('RewardMerchantParticipation','RewardMerchantParticipationAudit') ORDER BY tablename,indexname");
 return{rows,constraints,triggers,functions,merchantIndexes};
}
async function compareRestoredSnapshot(db,before,after){
 assert.deepEqual(after.rows,before.rows,"Every restored table must have the same row digest");assert.deepEqual(after.triggers,before.triggers,"Trigger definitions must match");assert.deepEqual(after.functions,before.functions,"Database function definitions must match");assert.deepEqual(after.merchantIndexes,before.merchantIndexes,"New merchant index definitions must match");assert.equal(after.constraints.length,before.constraints.length);let reparsedChecks=0;
 for(let i=0;i<before.constraints.length;i++){
  const a=before.constraints[i],b=after.constraints[i];if(JSON.stringify(a)===JSON.stringify(b))continue;
  const{definition:sourceDefinition,...sourceIdentity}=a,{definition:restoredDefinition,...restoredIdentity}=b;
  assert.deepEqual(restoredIdentity,sourceIdentity);assert.equal(a.type,"c","Only PostgreSQL CHECK deparser formatting may differ");
  for(const definition of [sourceDefinition,restoredDefinition])assert.match(definition,/^CHECK \([\s\S]*\)(?: NOT VALID)?$/);
  await synthetic(db,async tx=>{
   await tx.$queryRawUnsafe("SELECT set_config('search_path','pg_catalog, public, pg_temp',true)");const name=`free_restore_check_${i}`;
   await tx.$executeRawUnsafe(`CREATE TEMP TABLE ${identifier(name)} (LIKE public.${identifier(a.relation)}) ON COMMIT DROP`);
   await tx.$executeRawUnsafe(`ALTER TABLE pg_temp.${identifier(name)} ADD CONSTRAINT restore_source ${sourceDefinition}`);
   await tx.$executeRawUnsafe(`ALTER TABLE pg_temp.${identifier(name)} ADD CONSTRAINT restore_target ${restoredDefinition}`);
   const definitions=await tx.$queryRawUnsafe("SELECT conname,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=$1::regclass AND conname IN ('restore_source','restore_target') ORDER BY conname",`pg_temp.${identifier(name)}`);assert.equal(definitions.length,2);assert.equal(definitions[0].definition,definitions[1].definition,`CHECK semantics changed: ${a.name}`);
  });reparsedChecks++;
 }return reparsedChecks;
}
function localPgCommand(exe,args,target,artifactDirectory){
 const env={};for(const key of ["SystemRoot","SYSTEMROOT","WINDIR","TEMP","TMP","COMSPEC","PATHEXT"])if(process.env[key])env[key]=process.env[key];
 const configDirectory=target.mode==="CI"?artifactDirectory:path.dirname(target.cluster);
 Object.assign(env,{PGCONNECT_TIMEOUT:"10",PGPASSFILE:path.join(configDirectory,"empty.pgpass"),PGSERVICEFILE:path.join(configDirectory,"empty.pg_service.conf"),PGSYSCONFDIR:configDirectory});
 if(target.mode==="CI")env.PGPASSWORD=decodeURIComponent(target.url.password);
 return new Promise((resolve,reject)=>{const child=spawn(exe,args,{env,cwd:artifactDirectory,windowsHide:true,shell:false,stdio:["ignore","pipe","pipe"]});let output="";const timer=setTimeout(()=>{child.kill();reject(Error("Owned PostgreSQL backup operation timed out"))},120000);child.on("error",()=>{clearTimeout(timer);reject(Error("Owned PostgreSQL backup executable failed"))});for(const stream of [child.stdout,child.stderr])stream.on("data",x=>{output+=x;if(output.length>1000000)child.kill()});child.once("close",async code=>{clearTimeout(timer);await writeFile(path.join(artifactDirectory,`${path.basename(exe)}.log`),output.replace(/postgres(?:ql)?:\/\/\S+/gi,"[OWNED_DATABASE]"));if(code===0)resolve();else reject(Error(`Owned PostgreSQL backup operation failed (${code}); see local fixture log`))})});
}

test("Free merchant additive schema preserves legacy reads and exact full-database restore",{skip:!requested&&"Requires owned local PostgreSQL16 fixture."},async t=>{
 const{db,target}=await openFreeMerchantDatabase(process.env);let restored,restoreName,created=false;
 try{
  await t.test("baseline generated client and disabled old guard remain compatible with migrated database",async()=>{
   const baseline=target.mode==="CI"?target.baseline:realpathSync(process.env.RUVANAS_REWARDS_ROLLBACK_ROOT);
   if(target.mode!=="CI")assert.match(baseline.replaceAll("\\","/"),/\/\.codex\/worktrees\/rewards-homepage-20261207\/ruvanas-platform$/);
   const module=await import(pathToFileURL(path.join(baseline,"node_modules/@prisma/client/index.js")).href),oldPrisma=module.default??module;
   assert.equal(oldPrisma.Prisma.dmmf.datamodel.models.some(x=>x.name==="RewardMerchantParticipation"),false);
   const previous=new oldPrisma.PrismaClient({datasourceUrl:target.url.href});
   try{
    const row=await db.rewardMerchantParticipation.findFirst({where:{status:"ACTIVE",organisation:{subscription:{is:null}}},include:{organisation:{include:{members:{include:{user:true}},locations:true}}}});assert.ok(row);
    const organisation=await previous.organisation.findUnique({where:{id:row.organisationId},include:{subscription:{include:{plan:true}}}});assert.equal(organisation.subscription,null);
    const user=row.organisation.members.find(x=>x.role==="OWNER").user,session=await previous.session.findFirst({where:{userId:user.id,activeOrganisationId:organisation.id}});assert.ok(session);
    const oldAccess=await import(pathToFileURL(path.join(baseline,"lib/retail-rewards/access.mjs")).href),oldAdapter=await import(pathToFileURL(path.join(baseline,"lib/retail-rewards/database-adapter.mjs")).href);
    const f={organisation,user,session};const args={clock:()=>NOW,loadContext:contextFor(previous,f),...oldAdapter.createRewardsDatabaseAdapter(previous)};
    assert.equal((await oldAccess.requireRetailRewardsAccess({action:"READ"},{...args,env:{RUVANAS_RETAIL_REWARDS_ENABLED:"false"}})).code,"FEATURE_DISABLED");
    refused(await oldAccess.requireRetailRewardsAccess({action:"READ"},{...args,env:{RUVANAS_RETAIL_REWARDS_ENABLED:"true"}}),"NOT_ENTITLED");
    const oldGrant=await db.$transaction(async tx=>{const f=await baseFixture(tx,"rollback-legacy");const legacy=await addLegacy(tx,f);return legacy.grant});
    assert.equal((await previous.rewardEntitlementGrant.findUnique({where:{id:oldGrant.id}})).id,oldGrant.id);
   }finally{await previous.$disconnect()}
  });
  await t.test("pg_dump and pg_restore retain every table digest, constraint, trigger and free merchant history",async()=>{
   const directory=target.mode==="CI"?target.artifacts:realpathSync(process.env.RUVANAS_REWARDS_FREE_MERCHANT_BACKUP_DIR);
   if(target.mode==="CI")await mkdir(directory,{recursive:true});else assert.ok(samePath(directory,path.dirname(target.cluster)));
   const pgBin=realpathSync(process.env.PG_BINDIR);
   if(target.mode==="CI")assert.equal(pgBin,target.binaries);else assert.match(pgBin.replaceAll("\\","/"),/\/retail-rewards-rr07u-pilot-admin-20261117\/toolchain\/postgresql-16\.16\/pgsql\/bin$/);
   const binary=name=>path.join(pgBin,`${name}${target.platform==="win32"?".exe":""}`);
   const suffix=randomUUID().replaceAll("-","").slice(0,12),artifacts=path.join(directory,`restore-${suffix}`);await mkdir(artifacts);
   const backup=path.join(artifacts,"synthetic-free-merchants.dump"),connection=["-h","127.0.0.1","-p",target.url.port,"-U",target.role];
   const before=await databaseSnapshot(db);assert.ok(before.rows.find(x=>x.name==="RewardMerchantParticipationAudit"&&Number(x.rows)>0));
   await localPgCommand(binary("pg_dump"),[...connection,"-d",target.database,"--format=custom","--no-owner","--no-acl","--file",backup],target,artifacts);
   restoreName=`rewards_free_merchants_restore_${suffix}`;assert.match(restoreName,/^rewards_free_merchants_restore_[a-f0-9]{12}$/);await db.$executeRawUnsafe(`CREATE DATABASE ${identifier(restoreName)}`);created=true;
   await localPgCommand(binary("pg_restore"),[...connection,"-d",restoreName,"--no-owner","--no-acl","--exit-on-error",backup],target,artifacts);
   const restoredUrl=new URL(target.url);restoredUrl.pathname=`/${restoreName}`;const{PrismaClient}=await import("@prisma/client");restored=new PrismaClient({datasourceUrl:restoredUrl.href});
   const[identity]=await restored.$queryRawUnsafe("SELECT current_database() AS database,current_user AS role,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('data_directory') AS directory");assert.equal(identity.database,restoreName);assert.equal(identity.role,target.role);assert.equal(identity.host,target.serverHost);assert.equal(identity.port,Number(target.url.port));
   if(target.mode==="CI")assert.equal(identity.directory,target.cluster);else assert.ok(samePath(identity.directory,target.cluster));
   const reparsedChecks=await compareRestoredSnapshot(restored,before,await databaseSnapshot(restored));assert.deepEqual(await databaseSnapshot(db),before);
   await synthetic(restored,async tx=>{const row=await tx.rewardMerchantParticipation.findFirst();assert.ok(row);await rejectedSql(tx,'DELETE FROM "RewardMerchantParticipationAudit" WHERE "participationId"=$1',[row.id]);await rejectedSql(tx,'UPDATE "RewardMerchantParticipation" SET "activeOffers"="activeOffers"+1 WHERE id=$1',[row.id])});
   await writeFile(path.join(artifacts,"restore-evidence.json"),JSON.stringify({localOnly:true,postgres:16,tableCount:before.rows.length,rowDigestsMatched:true,constraintsMatched:before.constraints.length,reparsedChecks,triggersMatched:before.triggers.length,functionsMatched:before.functions.length,merchantIndexesMatched:before.merchantIndexes.length,sourceUnchanged:true,restoredAuditImmutable:true,backupSha256:createHash("sha256").update(await readFile(backup)).digest("hex")},null,2)+"\n");
  });
 }finally{if(restored)await restored.$disconnect();if(created){assert.match(restoreName,/^rewards_free_merchants_restore_[a-f0-9]{12}$/);await db.$executeRawUnsafe(`DROP DATABASE ${identifier(restoreName)}`)}await db.$disconnect()}
});
