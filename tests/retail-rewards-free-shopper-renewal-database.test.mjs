import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import test from "node:test";
import { pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";

const CI_JOB = "rewards-free-shopper-renewal-database";
const CI_URL = "postgresql://free_shopper_renewal_ci:free_shopper_renewal_ci@127.0.0.1:5432/ruvanas_free_shopper_renewal_ci?schema=public&connection_limit=6&pool_timeout=10";
export function freeShopperRenewalDatabaseRequested(env) {
  // The dedicated job must fail if its opt-in disappears, rather than pass with skips.
  if (env.GITHUB_JOB === CI_JOB) assert.equal(env.RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_CI_TEST, "1");
  return env.RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_LOCAL_TEST !== undefined || env.RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_CI_TEST !== undefined;
}
const requested = freeShopperRenewalDatabaseRequested(process.env);
// Stay ahead of Prisma's wall-clock @updatedAt while keeping the service clock
// fixed throughout each run. Historical fixture dates remain one day earlier.
const NOW = new Date(Date.now() + 3600000), END = new Date(+NOW + 3600000);
const BEFORE = new Date(+NOW - 86400000), EXPIRED = new Date(+BEFORE + 3600000);
const HASH = `$2b$12$${"a".repeat(53)}`, SECRET = "synthetic-free-renewal-fixture-secret-only-never-a-live-secret";
const ACTION = "FREE_SHOPPER_ACCESS_RENEWED";
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const limits = { activeOffers: 10, locations: 1, staffSeats: 3, monthlyRedemptions: 1000, analyticsRetentionDays: 90, exportEnabled: true, brandingEnabled: false };

// Dedicated owned local or GitHub-hosted CI target only. Ambient application/CI
// URLs cannot opt into write-bearing tests; server identity is checked before writes.
export function freeShopperRenewalDatabaseTarget(env, { realpath = realpathSync, platform = process.platform } = {}) {
  assert.equal(env.RUN_DATABASE_TESTS, "1");
  assert.equal(env.RUVANAS_REWARDS_CI_TEST, undefined);
  assert.equal(env.RUVANAS_RETAIL_REWARDS_ENABLED, "false");
  assert.equal(env.RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED, "false");
  assert.equal(env.RUVANAS_PUBLIC_REGISTRATION_ENABLED, "false");
  for (const [key, value] of Object.entries(env)) if (key.startsWith("RUVANAS_RETAIL_REWARDS_") && key.endsWith("_ENABLED")) assert.equal(value, "false");
  const url = new URL(env.RUVANAS_REWARDS_DATABASE_URL);
  assert.equal(url.protocol, "postgresql:"); assert.equal(url.hostname, "127.0.0.1");
  assert.equal(env.DATABASE_URL, url.href);
  if (env.RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_CI_TEST !== undefined) {
    assert.equal(env.RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_CI_TEST, "1");
    assert.equal(env.RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_LOCAL_TEST, undefined);
    assert.equal(env.RUVANAS_REWARDS_CLUSTER_DIR, undefined);
    assert.equal(platform, "linux"); assert.equal(env.CI, "true"); assert.equal(env.GITHUB_ACTIONS, "true");
    assert.equal(env.RUNNER_OS, "Linux"); assert.equal(env.RUNNER_ENVIRONMENT, "github-hosted");
    assert.equal(env.GITHUB_JOB, CI_JOB); assert.match(env.GITHUB_RUN_ID ?? "", /^[1-9][0-9]*$/);
    const serverHost = env.RUVANAS_FREE_SHOPPER_RENEWAL_CI_SERVER_ADDRESS;
    assert.equal(isIP(serverHost ?? ""), 4);
    assert.match(serverHost, /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/);
    assert.equal(url.href, CI_URL);
    return { mode: "CI", url, cluster: "/var/lib/postgresql/data/free-shopper-renewal-ci",
      database: "ruvanas_free_shopper_renewal_ci", role: "free_shopper_renewal_ci", serverHost };
  }
  assert.equal(env.RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_LOCAL_TEST, "1");
  assert.equal(env.RUVANAS_FREE_SHOPPER_RENEWAL_CI_SERVER_ADDRESS, undefined);
  assert.equal(url.username, "local_fixture"); assert.equal(url.password, ""); assert.equal(url.hash, "");
  assert.ok(Number(url.port) > 1024 && Number(url.port) <= 65535);
  assert.equal(url.pathname, "/rewards_free_shopper_renewal_fixture");
  assert.equal(url.search, "?schema=public&connection_limit=6&pool_timeout=10");
  const cluster = realpath(env.RUVANAS_REWARDS_CLUSTER_DIR); assert.ok(path.isAbsolute(cluster));
  assert.match(cluster.replaceAll("\\", "/"), /\/retail-rewards-free-shopper-renewal-20261211\/pg-[0-9]+-[a-f0-9]{6}\/cluster$/);
  return { mode: "LOCAL", url, cluster, database: "rewards_free_shopper_renewal_fixture", role: "local_fixture", serverHost: "127.0.0.1" };
}
export async function openFreeShopperRenewalDatabase(env, { createClient = async url => {
  const { PrismaClient } = await import("@prisma/client"); return new PrismaClient({ datasourceUrl: url });
}, ...options } = {}) {
  const target = freeShopperRenewalDatabaseTarget(env, options), db = await createClient(target.url.href);
  try {
    const rows = await db.$queryRawUnsafe("SELECT current_setting('data_directory') AS directory,current_database() AS database,current_user AS role,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('server_version_num')::integer AS version");
    assert.equal(rows.length, 1); const [identity] = rows;
    if (target.mode === "CI") assert.equal(identity.directory, target.cluster);
    else assert.ok(samePath(identity.directory, target.cluster));
    assert.equal(identity.database, target.database); assert.equal(identity.port, Number(target.url.port));
    assert.equal(identity.role, target.role); assert.equal(identity.host, target.serverHost);
    assert.ok(identity.version >= 160000 && identity.version < 170000, "This suite requires PostgreSQL 16.");
    return { db, target };
  } catch (error) { await db.$disconnect(); throw error; }
}
const sampleEnv = () => {
  const url = "postgresql://local_fixture@127.0.0.1:55432/rewards_free_shopper_renewal_fixture?schema=public&connection_limit=6&pool_timeout=10";
  return { RUN_DATABASE_TESTS: "1", RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_LOCAL_TEST: "1", DATABASE_URL: url,
    RUVANAS_REWARDS_DATABASE_URL: url, RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false",
    RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false", RUVANAS_REWARDS_CLUSTER_DIR: path.resolve("output/retail-rewards-free-shopper-renewal-20261211/pg-123-abcdef/cluster") };
};
test("free shopper renewal database guard rejects unowned or enabled targets before constructing a client", async () => {
  const env = sampleEnv(); assert.equal(freeShopperRenewalDatabaseTarget(env, { realpath: v => v }).url.hostname, "127.0.0.1");
  for (const patch of [{ RUN_DATABASE_TESTS: "0" }, { RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_LOCAL_TEST: "true" },
    { RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_CI_TEST: "1" }, { RUVANAS_FREE_SHOPPER_RENEWAL_CI_SERVER_ADDRESS: "172.18.0.2" },
    { RUVANAS_REWARDS_CI_TEST: "1" }, { RUVANAS_REWARDS_CLUSTER_DIR: path.resolve("output/foreign/cluster") },
    { RUVANAS_RETAIL_REWARDS_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "true" },
    { RUVANAS_PUBLIC_REGISTRATION_ENABLED: "true" }, { DATABASE_URL: undefined },
    ...[env.DATABASE_URL.replace("127.0.0.1", "localhost"), env.DATABASE_URL.replace("127.0.0.1", "production.invalid"),
      env.DATABASE_URL.replace("local_fixture@", "local_fixture:secret@"), env.DATABASE_URL.replace("renewal_fixture", "production"),
      `${env.DATABASE_URL}&sslmode=require`].map(url => ({ DATABASE_URL: url, RUVANAS_REWARDS_DATABASE_URL: url }))]) {
    let clients = 0;
    await assert.rejects(openFreeShopperRenewalDatabase({ ...env, ...patch }, { realpath: v => v, createClient: () => { clients++; } }));
    assert.equal(clients, 0);
  }
  const identity = { directory: env.RUVANAS_REWARDS_CLUSTER_DIR, database: "rewards_free_shopper_renewal_fixture", role: "local_fixture", host: "127.0.0.1", port: 55432, version: 160016 };
  for (const patch of [{ directory: "C:/foreign" }, { database: "production" }, { role: "postgres" }, { host: "::1" }, { port: 5432 }, { version: 150000 }, { version: 170000 }]) {
    let disconnected = 0;
    await assert.rejects(openFreeShopperRenewalDatabase(env, { realpath: v => v, createClient: () => ({
      $queryRawUnsafe: async () => [{ ...identity, ...patch }], $disconnect: async () => { disconnected++; }
    }) })); assert.equal(disconnected, 1);
  }
});

const ciEnv = () => ({ RUN_DATABASE_TESTS: "1", RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_CI_TEST: "1",
  CI: "true", GITHUB_ACTIONS: "true", GITHUB_JOB: CI_JOB, GITHUB_RUN_ID: "12345", RUNNER_OS: "Linux", RUNNER_ENVIRONMENT: "github-hosted",
  DATABASE_URL: CI_URL, RUVANAS_REWARDS_DATABASE_URL: CI_URL, RUVANAS_FREE_SHOPPER_RENEWAL_CI_SERVER_ADDRESS: "172.18.0.2",
  RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false", RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false" });

test("free shopper renewal dedicated CI cannot silently skip and accepts only its isolated runner target", async () => {
  const env = ciEnv(), options = { platform: "linux" };
  assert.equal(freeShopperRenewalDatabaseRequested({}), false);
  assert.equal(freeShopperRenewalDatabaseRequested(sampleEnv()), true);
  assert.equal(freeShopperRenewalDatabaseRequested(env), true);
  for (const flag of [undefined, "0", "true"]) assert.throws(() => freeShopperRenewalDatabaseRequested({ ...env, RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_CI_TEST: flag }));
  assert.equal(freeShopperRenewalDatabaseTarget(env, options).mode, "CI");
  for (const patch of [{ RUN_DATABASE_TESTS: "0" }, { RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_CI_TEST: "true" },
    { RUVANAS_REWARDS_CI_TEST: "1" }, { RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_LOCAL_TEST: "1" }, { RUVANAS_REWARDS_CLUSTER_DIR: "/foreign/cluster" },
    { CI: undefined }, { GITHUB_ACTIONS: undefined }, { GITHUB_JOB: "validate" }, { GITHUB_RUN_ID: "0" },
    { RUNNER_OS: "Windows" }, { RUNNER_ENVIRONMENT: "self-hosted" }, { DATABASE_URL: undefined },
    { RUVANAS_RETAIL_REWARDS_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "true" },
    { RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "true" }, { RUVANAS_PUBLIC_REGISTRATION_ENABLED: "true" },
    ...[undefined, "", "127.0.0.1", "1.1.1.1", "172.32.0.2", "::1", "172.18.0.2\n10.0.0.1"].map(value => ({ RUVANAS_FREE_SHOPPER_RENEWAL_CI_SERVER_ADDRESS: value })),
    ...[CI_URL.replace("127.0.0.1", "localhost"), CI_URL.replace("127.0.0.1", "production.invalid"),
      CI_URL.replace("free_shopper_renewal_ci:free_shopper_renewal_ci@", "postgres:postgres@"), CI_URL.replace("/ruvanas_free_shopper_renewal_ci?", "/production?"),
      CI_URL.replace(":5432/", ":5433/"), `${CI_URL}&sslmode=require`, `${CI_URL}#fragment`].map(url => ({ DATABASE_URL: url, RUVANAS_REWARDS_DATABASE_URL: url }))]) {
    let constructed = 0;
    await assert.rejects(openFreeShopperRenewalDatabase({ ...env, ...patch }, { ...options, createClient: () => { constructed++; } }));
    assert.equal(constructed, 0);
  }
  assert.throws(() => freeShopperRenewalDatabaseTarget(env, { platform: "win32" }));
});

test("free shopper renewal CI checks every server identity field and disconnects before writes on mismatch", async () => {
  const env = ciEnv(), options = { platform: "linux" };
  const identity = { directory: "/var/lib/postgresql/data/free-shopper-renewal-ci", database: "ruvanas_free_shopper_renewal_ci",
    role: "free_shopper_renewal_ci", host: "172.18.0.2", port: 5432, version: 160016 };
  let disconnected = 0;
  const client = { $queryRawUnsafe: async () => [identity], $disconnect: async () => { disconnected++; } };
  assert.equal((await openFreeShopperRenewalDatabase(env, { ...options, createClient: () => client })).db, client);
  await client.$disconnect(); assert.equal(disconnected, 1);
  for (const patch of [{ directory: "/foreign" }, { database: "production" }, { role: "postgres" }, { host: "10.0.0.1" },
    { port: 5433 }, { version: 150000 }, { version: 170000 }]) {
    const before = disconnected;
    await assert.rejects(openFreeShopperRenewalDatabase(env, { ...options, createClient: () => ({
      $queryRawUnsafe: async () => [{ ...identity, ...patch }], $disconnect: async () => { disconnected++; }
    }) })); assert.equal(disconnected, before + 1);
  }
  for (const rows of [[], [identity, identity]]) {
    const before = disconnected;
    await assert.rejects(openFreeShopperRenewalDatabase(env, { ...options, createClient: () => ({
      $queryRawUnsafe: async () => rows, $disconnect: async () => { disconnected++; }
    }) })); assert.equal(disconnected, before + 1);
  }
});

const allowed = value => { assert.equal(value?.ok, true, JSON.stringify(value)); return value; };
const denied = value => { assert.equal(value?.ok, false, JSON.stringify(value)); return value; };
const without = (obj, ...keys) => Object.fromEntries(Object.entries(obj).filter(([key]) => !keys.includes(key)));
const sessionInclude = { user: { include: { privatePreviewAccess: true } }, activeOrganisation: { include: { enterpriseSecurityPolicy: true } } };
async function service(db, f, overrides = {}) {
  const { createFreeShopperRenewalService } = await import("../lib/retail-rewards/free-shopper-renewal-service.mjs");
  return createFreeShopperRenewalService({ db, env: f.env, loadContext: f.loadContext, clock: () => NOW, ...overrides });
}
async function transition(tx, f, current, status) {
  const row = await tx.rewardMerchantParticipation.update({ where: { id: current.id }, data: {
    status, version: { increment: 1 }, revokedAt: status === "ACTIVE" ? null : NOW, updatedAt: NOW } });
  await tx.rewardMerchantParticipationAudit.create({ data: { organisationId: f.organisation.id, participationId: row.id,
    actorUserId: f.user.id, action: status === "ACTIVE" ? "ACTIVATED" : status, fromStatus: current.status, toStatus: status, version: row.version, createdAt: NOW } });
  return row;
}
async function fixture(db, { media = true, participationExpiresAt = null } = {}) {
  const prefix = `freerenew-${randomUUID().replaceAll("-", "")}`;
  const organisation = await db.organisation.create({ data: { name: "Synthetic free renewal shop", slug: prefix } });
  const user = await db.user.create({ data: { name: "Synthetic Super Admin", email: `${prefix}-admin@example.invalid`, passwordHash: HASH, role: "SUPER_ADMIN" } });
  await db.privatePreviewAccess.create({ data: { userId: user.id, enabled: true, passwordEnabled: true, organisationId: null, expiresAt: null, pillars: [] } });
  const session = await db.session.create({ data: { userId: user.id, tokenHash: randomBytes(32).toString("hex"), authMethod: "PREVIEW_PASSWORD",
    createdAt: BEFORE, lastSeenAt: NOW, expiresAt: new Date(+NOW + 4 * 3600000) } });
  const owner = await db.user.create({ data: { email: `${prefix}-owner@example.invalid`, passwordHash: HASH, role: "OWNER" } });
  const member = await db.organisationMember.create({ data: { organisationId: organisation.id, userId: owner.id, role: "OWNER" } });
  let subscription = null, grant = null;
  if (media) {
    const plan = await db.plan.create({ data: { name: `Synthetic plan ${prefix}`, code: prefix.toUpperCase(), productFamily: "RETAIL",
      active: true, monthlyPriceCents: 0, stationLimit: 1, storageLimitGb: 1, listenerLimit: 1, maxBitrateKbps: 128, retailRadioEnabled: true } });
    subscription = await db.subscription.create({ data: { organisationId: organisation.id, planId: plan.id, status: "TRIAL", currentPeriodEnd: EXPIRED } });
    grant = await db.rewardEntitlementGrant.create({ data: { organisationId: organisation.id, subscriptionId: subscription.id,
      tier: "REWARDS_STARTER", status: "TRIAL", startsAt: BEFORE, expiresAt: EXPIRED,
      activeOffers: 3, locations: 1, staffSeats: 1, monthlyRedemptions: 4, analyticsRetentionDays: 7, exportEnabled: false, brandingEnabled: false } });
  }
  const program = await db.rewardProgram.create({ data: { organisationId: organisation.id, status: "ACTIVE", networkOptIn: true,
    timezone: "Europe/Malta", createdAt: BEFORE, updatedAt: BEFORE } });
  const f = { prefix, organisation, user, owner, member, session, subscription, grant, program };
  const participation = await db.$transaction(async tx => {
    const row = await tx.rewardMerchantParticipation.create({ data: { organisationId: organisation.id, startsAt: BEFORE,
      expiresAt: participationExpiresAt, createdAt: BEFORE, updatedAt: BEFORE, ...limits } });
    await tx.rewardMerchantParticipationAudit.create({ data: { organisationId: organisation.id, participationId: row.id,
      actorUserId: user.id, action: "PREPARED", toStatus: "PENDING", version: 1, createdAt: BEFORE } });
    return transition(tx, f, row, "ACTIVE");
  });
  const location = await db.location.create({ data: { organisationId: organisation.id, name: "Synthetic free shop", slug: prefix,
    timezone: "Europe/Malta", countryCode: "MT", status: "ACTIVE" } });
  const email = `${prefix}-shopper@example.invalid`, oldInvitationToken = randomBytes(32).toString("hex"), password = "Only a synthetic local passphrase!";
  const { hashShopperInvitationToken, createShopperAuthService } = await import("../lib/retail-rewards/shopper-auth-service.mjs");
  // These synthetic records reproduce the existing original preparation and
  // invitation evidence. Acceptance itself uses the actual authentication service.
  const shopper = await db.rewardShopper.create({ data: { displayName: "Synthetic accepted shopper", status: "DISABLED", authVersion: 1, createdAt: BEFORE, updatedAt: BEFORE } });
  await db.rewardShopperSetup.create({ data: { shopperId: shopper.id, emailCanonical: email, organisationId: organisation.id, createdByUserId: user.id, createdAt: BEFORE } });
  await db.auditLog.create({ data: { organisationId: organisation.id, actorUserId: user.id, action: "DORMANT_SHOPPER_PREPARED",
    entityType: "RewardShopper", entityId: shopper.id, details: { shopperId: shopper.id, status: "DISABLED", accessGranted: false }, createdAt: BEFORE } });
  await db.rewardShopperMembership.create({ data: { shopperId: shopper.id, status: "ACTIVE", source: "MANUAL_INTERNAL", startsAt: BEFORE,
    expiresAt: EXPIRED, version: 1, createdAt: BEFORE, updatedAt: BEFORE } });
  await db.rewardShopperInvitation.create({ data: { shopperId: shopper.id, emailCanonical: email, tokenHash: hashShopperInvitationToken(oldInvitationToken, SECRET),
    authVersion: 1, createdAt: BEFORE, expiresAt: EXPIRED } });
  await db.rewardPilotShopperEnrollment.create({ data: { shopperId: shopper.id, organisationId: organisation.id, createdByUserId: user.id, createdAt: BEFORE } });
  await db.rewardPilotAuditEvent.create({ data: { organisationId: organisation.id, actorUserId: user.id, action: "SHOPPER_INVITED", targetType: "SHOPPER",
    targetId: shopper.id, metadataJson: { status: "INVITED", expiresAt: EXPIRED.toISOString() }, createdAt: BEFORE } });
  const env = { RUVANAS_PRIVATE_PREVIEW_ENABLED: "1", RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: user.email,
    RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: user.email, RUVANAS_PUBLIC_URL: "http://127.0.0.1:3999",
    RUVANAS_PUBLIC_COMING_SOON_URL: "https://public.example.invalid/", RUVANAS_ENVIRONMENT: "LOCAL_SYNTHETIC_PRIVATE_PREVIEW",
    RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false", RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false",
    RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: JSON.stringify([organisation.id]), SESSION_SECRET: SECRET };
  const authEnv = { ...pilotWindowFixture(), ...env, RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED: "true", RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED: "true" };
  const accepted = allowed(await createShopperAuthService({ db, env: authEnv, clock: () => BEFORE }).acceptInvite({ token: oldInvitationToken, password }));
  // Prisma @updatedAt uses wall time, so pin the owned fixture's timestamps to
  // the explicitly historical test clock. No application database is involved.
  await db.rewardShopper.update({ where: { id: shopper.id }, data: { updatedAt: BEFORE } });
  await db.rewardShopperCredential.update({ where: { shopperId: shopper.id }, data: { createdAt: BEFORE, updatedAt: BEFORE } });
  const loadContext = client => client.session.findUnique({ where: { id: session.id }, include: sessionInclude });
  return { ...f, participation, location, shopperId: shopper.id, email, password, oldInvitationToken, acceptedSessionToken: accepted.rawSessionToken, env, authEnv, loadContext };
}
const ids = f => ({ organisationId: f.organisation.id, shopperId: f.shopperId });
async function inputFor(api, f, patch = {}) {
  const review = allowed(await api.review({ ...ids(f), expiresAt: patch.expiresAt ?? END.toISOString() }));
  assert.match(review.expectedState, /^[a-f0-9]{64}$/);
  return { ...ids(f), expectedState: review.expectedState, expiresAt: END.toISOString(), requestId: randomUUID(), confirm: true, ...patch };
}
async function state(db, f) {
  const organisationId = f.organisation.id, shopperId = f.shopperId;
  const entries = {
    participation: () => db.rewardMerchantParticipation.findUnique({ where: { organisationId } }),
    participationAudits: () => db.rewardMerchantParticipationAudit.findMany({ where: { organisationId }, orderBy: { id: "asc" } }),
    program: () => db.rewardProgram.findUnique({ where: { organisationId } }),
    subscription: () => db.subscription.findUnique({ where: { organisationId } }),
    grant: () => db.rewardEntitlementGrant.findUnique({ where: { organisationId } }),
    membership: () => db.rewardShopperMembership.findUnique({ where: { shopperId } }),
    shopper: () => db.rewardShopper.findUnique({ where: { id: shopperId } }),
    setup: () => db.rewardShopperSetup.findUnique({ where: { shopperId } }),
    enrollment: () => db.rewardPilotShopperEnrollment.findUnique({ where: { shopperId } }),
    invitation: () => db.rewardShopperInvitation.findUnique({ where: { shopperId } }),
    credential: () => db.rewardShopperCredential.findUnique({ where: { shopperId } }),
    paymentBindings: () => db.rewardShopperStripeCustomerBinding.findMany({ where: { shopperId }, orderBy: { id: "asc" } }),
    sessions: () => db.rewardShopperSession.findMany({ where: { shopperId }, orderBy: { id: "asc" } }),
    claimTokens: () => db.rewardClaimToken.findMany({ where: { claim: { organisationId, shopperId } }, orderBy: { claimId: "asc" } }),
    claimRequests: () => db.rewardClaimRequest.findMany({ where: { shopperId }, orderBy: { id: "asc" } }),
    audits: () => db.rewardPilotAuditEvent.findMany({ where: { organisationId }, orderBy: { id: "asc" } }),
    staff: () => db.rewardStaffGrant.findMany({ where: { organisationId }, orderBy: { id: "asc" } }),
    members: () => db.organisationMember.findMany({ where: { organisationId }, orderBy: { id: "asc" } }),
    history: () => Promise.all(["rewardOffer", "rewardOfferRevision", "rewardSavedVoucher", "rewardClaim", "rewardRedemption", "rewardRedemptionReversal", "rewardOfferUsagePolicy", "rewardAuditEvent", "auditLog"].map(model => db[model].findMany({ where: { organisationId }, orderBy: { [model === "rewardOfferUsagePolicy" ? "offerId" : "id"]: "asc" } })))
  };
  return Object.fromEntries(await Promise.all(Object.entries(entries).map(async ([name, read]) => [name, await read()])));
}
async function assertDeniedUnchanged(db, f, operation) { const before = await state(db, f); denied(await operation()); assert.deepEqual(await state(db, f), before); }
async function history(db, f, { live = false, receipts = 2 } = {}) {
  const { owner, member } = f;
  const cashier = await db.user.create({ data: { email: `${f.prefix}-cashier@example.invalid`, passwordHash: HASH, role: "VIEWER" } });
  const cashierMember = await db.organisationMember.create({ data: { organisationId: f.organisation.id, userId: cashier.id, role: "VIEWER" } });
  await db.rewardStaffGrant.create({ data: { organisationId: f.organisation.id, organisationMemberId: cashierMember.id,
    scope: "LOCATIONS", locationId: f.location.id, capabilities: ["REDEEM"], startsAt: BEFORE, expiresAt: live ? END : EXPIRED } });
  const terms = { schemaVersion: 1, title: "Synthetic coupon", description: "Free renewal regression", category: "HOME", type: "PERCENT_OFF",
    percentBps: 1000, amountMinor: null, buyQuantity: null, getQuantity: null, currency: "EUR", minimumSpendMinor: 5000,
    exclusions: "None", legalTerms: "Synthetic", combinable: false, startsAt: BEFORE.toISOString(), endsAt: (live ? END : EXPIRED).toISOString(),
    timezone: "Europe/Malta", locationIds: [f.location.id], usage: "REUSABLE", totalLimit: 2, perShopperLimit: 2, perShopperDailyLimit: 2, pausedClaimsPolicy: "HONOUR_ISSUED" };
  const offer = await db.rewardOffer.create({ data: { organisationId: f.organisation.id, programId: f.program.id, draft: terms, createdByUserId: f.user.id, updatedByUserId: f.user.id } });
  await db.rewardOfferRevision.create({ data: { organisationId: f.organisation.id, offerId: offer.id, revision: 1, terms, actorUserId: f.user.id } });
  await db.rewardOffer.update({ where: { id: offer.id }, data: { state: "PUBLISHED", lastRevision: 1, publishedRevision: 1, publishedStartsAt: BEFORE, publishedEndsAt: live ? END : EXPIRED } });
  await db.rewardOfferLocation.createMany({ data: ["DRAFT", "PUBLISHED"].map(scope => ({ organisationId: f.organisation.id, offerId: offer.id, locationId: f.location.id, scope })) });
  await db.rewardOfferUsagePolicy.create({ data: { organisationId: f.organisation.id, offerId: offer.id, timezone: "Europe/Malta" } });
  const profile = await db.rewardPublicShopProfile.create({ data: { organisationId: f.organisation.id, locationId: f.location.id, publicSlug: f.prefix,
    displayName: "Synthetic saved shop", description: "Local renewal fixture", locality: "Hamrun", countryCode: "MT", status: "PUBLISHED", networkOptIn: true, publishedAt: BEFORE } });
  await db.rewardSavedVoucher.create({ data: { shopperId: f.shopperId, shopProfileId: profile.id, offerId: offer.id, organisationId: f.organisation.id, createdAt: BEFORE } });
  const claims = [];
  for (let use = 0; use < receipts; use++) {
    const claim = await db.rewardClaim.create({ data: { organisationId: f.organisation.id, offerId: offer.id, revision: 1, shopperId: f.shopperId,
      shopperAuthVersion: 1, locationId: f.location.id, publicShopName: "Synthetic shop", publicShopSlug: f.prefix, createdAt: BEFORE, expiresAt: EXPIRED } });
    const token = randomBytes(32).toString("hex");
    await db.rewardClaimToken.create({ data: { claimId: claim.id, tokenHash: token, createdAt: BEFORE, expiresAt: new Date(+BEFORE + 300000) } });
    await db.rewardClaimRequest.create({ data: { shopperId: f.shopperId, claimId: claim.id, idempotencyKeyHash: randomBytes(32).toString("hex"), requestHash: randomBytes(32).toString("hex"), createdAt: BEFORE } });
    await db.rewardRedemption.create({ data: { organisationId: f.organisation.id, offerId: offer.id, shopperId: f.shopperId, locationId: f.location.id,
      claimId: claim.id, actorUserId: owner.id, actorOrganisationMemberId: member.id, idempotencyKeyHash: randomBytes(32).toString("hex"),
      requestHash: randomBytes(32).toString("hex"), eligibleSpendMinor: 6000, currency: "EUR", discountMinor: 600, occurredAt: new Date(+BEFORE + use * 1000) } });
    claims.push(claim);
  }
  const listing = await db.rewardOfferDiscovery.create({ data: { organisationId: f.organisation.id, offerId: offer.id, revision: 1, publicSlug: `offer-${randomUUID()}`, discoverable: true, approvedAt: BEFORE } });
  return { offer, profile, listing, claims };
}
async function checkoutOwner(db, f) {
  const session = await db.session.create({ data: { userId: f.owner.id, activeOrganisationId: f.organisation.id,
    tokenHash: randomBytes(32).toString("hex"), authMethod: "PASSWORD", createdAt: BEFORE, lastSeenAt: BEFORE, expiresAt: END } });
  return async client => {
    const stored = await client.session.findUnique({ where: { id: session.id } });
    const user = await client.user.findUnique({ where: { id: f.owner.id }, include: { privatePreviewAccess: true } });
    const memberships = await client.organisationMember.findMany({ where: { userId: f.owner.id },
      include: { organisation: { include: { subscription: { include: { plan: true, billingContract: true } } } } } });
    return { session: stored, user, memberships, membership: memberships.find(row => row.organisationId === stored?.activeOrganisationId) || null };
  };
}
async function checkout(db, f, token, loadContext, now = NOW) {
  const { createRewardCheckoutService } = await import("../lib/retail-rewards/checkout-service.mjs");
  const { requireRewardShopperAccess } = await import("../lib/retail-rewards/shopper-access.mjs");
  const env = { ...f.authEnv, RUVANAS_RETAIL_REWARDS_CHECKOUT_ENABLED: "true" }, clock = () => now;
  return createRewardCheckoutService({ db, env, clock, loadContext, loadShopper: client => requireRewardShopperAccess({ db: client, env, token, clock }) });
}
const claimInput = scope => ({ shopSlug: scope.profile.publicSlug, offerSlug: scope.listing.publicSlug, expectedRevision: 1, idempotencyKey: randomUUID() });
async function insertLiveSession(client, f) {
  return client.rewardShopperSession.create({ data: { shopperId: f.shopperId, tokenHash: randomBytes(32).toString("hex"), authVersion: 1, createdAt: NOW, expiresAt: END } });
}
async function insertLiveClaim(client, f) {
  return client.rewardClaim.create({ data: { organisationId: f.organisation.id, offerId: f.liveOffer.id, revision: 1, shopperId: f.shopperId,
    shopperAuthVersion: 1, locationId: f.location.id, publicShopName: "Synthetic shop", publicShopSlug: f.prefix, createdAt: NOW, expiresAt: END } });
}
// Hold the actual conflicting row, observe the renewal waiting in PostgreSQL,
// then commit. This exercises Serializable retries, not a mocked call order.
async function whileWaiting(db, f, api, input, change) {
  let unlock, acquired; const held = new Promise(resolve => { acquired = resolve; }), gate = new Promise(resolve => { unlock = resolve; });
  const writer = db.$transaction(async tx => {
    if (change === "participation") {
      await tx.$queryRaw`SELECT "id" FROM "RewardProgram" WHERE "id" = ${f.program.id} FOR UPDATE`;
      await transition(tx, f, f.participation, "SUSPENDED");
    } else if (change === "admin-session") await tx.session.update({ where: { id: f.session.id }, data: { revokedAt: NOW } });
    else if (change === "credential") await tx.rewardShopperCredential.update({ where: { shopperId: f.shopperId }, data: { passwordHash: HASH, updatedAt: NOW } });
    else if (["new-shopper-session", "new-shopper-claim", "new-stripe-binding"].includes(change)) {
      if (change === "new-stripe-binding") {
        // Match the existing operator bindCustomer transaction: its parent
        // SHARE lock protects identity but does not update the membership.
        await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${f.shopperId} FOR SHARE`;
        await tx.rewardShopperStripeCustomerBinding.create({ data: { shopperId: f.shopperId,
          accountId: "acct_syntheticOnly", customerId: `cus_${randomUUID().replaceAll("-", "")}`,
          createdByUserId: f.user.id, createdAt: NOW } });
      } else await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${f.shopperId} FOR UPDATE`;
      if (change === "new-shopper-session") await insertLiveSession(tx, f);
      else if (change === "new-shopper-claim") await insertLiveClaim(tx, f);
    } else throw new Error("Unknown fixture race");
    acquired(); await gate;
  }, { isolationLevel: "ReadCommitted", timeout: 20000 });
  let operation;
  try {
    await Promise.race([held, writer.then(() => { throw new Error("Writer ended before lock acquisition"); })]);
    operation = api.renew(input); const deadline = Date.now() + 8000;
    while (true) {
      const [row] = await db.$queryRawUnsafe("SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR %'");
      if (row.waiting > 0) break;
      assert.ok(Date.now() < deadline, "Renewal did not wait for the real authority lock");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  } finally { unlock(); await writer; }
  return operation;
}

test("owned PostgreSQL 16 free shopper renewal migration, preservation and race checks", { skip: !requested }, async t => {
  assert.match(process.version, /^v20\./, "This integration check requires Node 20.");
  const { db } = await openFreeShopperRenewalDatabase(process.env);
  try {
    await t.test("read-only review then membership-only renewal preserves live free merchant/staff and all accepted history", async () => {
      const f = await fixture(db), saved = await history(db, f, { live: true }), api = await service(db, f), before = await state(db, f);
      const input = await inputFor(api, f); assert.deepEqual(await state(db, f), before);
      const result = allowed(await api.renew(input)), after = await state(db, f);
      assert.equal(after.membership.version, before.membership.version + 1); assert.equal(after.membership.expiresAt.toISOString(), input.expiresAt);
      assert.deepEqual(without(after.membership, "version", "expiresAt", "updatedAt"), without(before.membership, "version", "expiresAt", "updatedAt"));
      assert.deepEqual(without(after, "membership", "audits"), without(before, "membership", "audits"));
      const added = after.audits.filter(row => !before.audits.some(old => old.id === row.id)); assert.equal(added.length, 1);
      assert.equal(added[0].action, ACTION); assert.equal(added[0].targetType, "SHOPPER"); assert.equal(added[0].targetId, f.shopperId);
      assert.equal(added[0].metadataJson.participationId, f.participation.id); assert.equal(added[0].metadataJson.membershipVersion, after.membership.version);
      assert.equal(Object.keys(added[0].metadataJson).length, 10); assert.equal(added[0].requestId, input.requestId);
      assert.ok(!JSON.stringify(result).includes(f.password)); assert.ok(!JSON.stringify(added[0]).includes(after.credential.passwordHash));
      allowed(await api.renew(input)); assert.deepEqual(await state(db, f), after);
      const { createShopperAuthService } = await import("../lib/retail-rewards/shopper-auth-service.mjs");
      const auth = createShopperAuthService({ db, env: f.authEnv, clock: () => NOW });
      denied(await auth.acceptInvite({ token: f.oldInvitationToken, password: "Another synthetic passphrase!" }));
      const { requireRewardShopperAccess } = await import("../lib/retail-rewards/shopper-access.mjs");
      denied(await requireRewardShopperAccess({ db, env: f.authEnv, token: f.acceptedSessionToken, clock: () => NOW }));
      const login = allowed(await auth.login({ email: f.email, password: f.password }));
      const signedIn = await state(db, f); allowed(await api.renew(input)); assert.deepEqual(await state(db, f), signedIn);
      assert.equal(signedIn.shopper.authVersion, before.shopper.authVersion); assert.deepEqual(signedIn.credential, before.credential);
      assert.equal(await db.rewardRedemption.count({ where: { offerId: saved.offer.id, shopperId: f.shopperId } }), 2);
      assert.equal((await db.rewardOffer.findUnique({ where: { id: saved.offer.id } })).draft.perShopperLimit, 2);
      const current = await checkout(db, f, login.rawSessionToken, await checkoutOwner(db, f));
      assert.equal((await current.claim(claimInput(saved))).code, "LIMIT_REACHED");
      await assertDeniedUnchanged(db, f, () => api.renew({ ...input, expiresAt: new Date(+END + 1000).toISOString() }));
      await assertDeniedUnchanged(db, f, () => api.renew({ ...input, requestId: randomUUID() }));
    });
    await t.test("renewal never revives a genuinely issued expired checkout credential while fresh checkout works", async () => {
      const f = await fixture(db, { media: false }), scope = await history(db, f, { live: true, receipts: 0 }), owner = await checkoutOwner(db, f);
      const original = await checkout(db, f, f.acceptedSessionToken, owner, BEFORE);
      const issued = allowed(await original.claim(claimInput(scope))), credential = allowed(await original.credential(issued.claim.id));
      allowed(await original.validate({ token: credential.token, locationId: f.location.id }));
      const before = await state(db, f), api = await service(db, f), input = await inputFor(api, f);
      allowed(await api.renew(input));
      const renewed = await state(db, f); assert.deepEqual(renewed.claimTokens, before.claimTokens); assert.deepEqual(renewed.claimRequests, before.claimRequests); assert.deepEqual(renewed.history, before.history);
      const { createShopperAuthService } = await import("../lib/retail-rewards/shopper-auth-service.mjs");
      const login = allowed(await createShopperAuthService({ db, env: f.authEnv, clock: () => NOW }).login({ email: f.email, password: f.password }));
      const current = await checkout(db, f, login.rawSessionToken, owner), fresh = allowed(await current.claim(claimInput(scope)));
      const freshCredential = allowed(await current.credential(fresh.claim.id));
      allowed(await current.validate({ token: freshCredential.token, locationId: f.location.id }));
      const beforeDenied = await state(db, f);
      assert.equal((await current.validate({ token: credential.token, locationId: f.location.id })).code, "CLAIM_EXPIRED");
      assert.equal((await current.credential(issued.claim.id)).code, "CLAIM_EXPIRED");
      assert.equal((await current.redeem({ token: credential.token, locationId: f.location.id, idempotencyKey: randomUUID(), eligibleSpendMinor: 6000, currency: "EUR", termsConfirmed: true })).code, "CLAIM_EXPIRED");
      assert.deepEqual(await state(db, f), beforeDenied);
    });
    await t.test("a short pilot caps stored sessions and checkout tokens, then refuses redemption with history intact", async sub => {
      const f = await fixture(db, { media: false }), scope = await history(db, f, { live: true, receipts: 0 });
      const api = await service(db, f), owner = await checkoutOwner(db, f);
      allowed(await api.renew(await inputFor(api, f)));
      const end = +NOW + 15_000;
      let at = +NOW;
      sub.mock.method(Date, "now", () => at);
      Object.assign(f.authEnv, pilotWindowFixture(+NOW, end - NOW));
      const { createShopperAuthService } = await import("../lib/retail-rewards/shopper-auth-service.mjs");
      const login = allowed(await createShopperAuthService({ db, env: f.authEnv, clock: () => NOW })
        .login({ email: f.email, password: f.password }));
      assert.equal(+login.expiresAt, end);
      const current = await checkout(db, f, login.rawSessionToken, owner);
      const claim = allowed(await current.claim(claimInput(scope))).claim;
      assert.equal(Date.parse(claim.expiresAt), end);
      assert.equal(+(await db.rewardClaim.findUnique({ where: { id: claim.id } })).expiresAt, end);
      const credential = allowed(await current.credential(claim.id));
      assert.equal(Date.parse(credential.tokenExpiresAt), end);
      assert.equal(+(await db.rewardClaimToken.findUnique({ where: { claimId: claim.id } })).expiresAt, end);
      assert.equal(await db.rewardShopperSession.count({ where: { shopperId: f.shopperId, expiresAt: new Date(end) } }), 1);
      const input = { token: credential.token, locationId: f.location.id };
      allowed(await current.validate(input));
      const before = await state(db, f);
      at = end;
      assert.equal((await current.redeem({ ...input, idempotencyKey: randomUUID(), eligibleSpendMinor: 6000,
        currency: "EUR", termsConfirmed: true })).code, "FEATURE_DISABLED");
      assert.equal((await current.credential(claim.id)).code, "FEATURE_DISABLED");
      assert.deepEqual(await state(db, f), before);
      Object.assign(f.authEnv, pilotWindowFixture(end));
      const reopened = await checkout(db, f, login.rawSessionToken, owner, new Date(end));
      denied(await reopened.wallet());
      denied(await reopened.validate(input));
      const newSession = allowed(await createShopperAuthService({ db, env: f.authEnv, clock: () => new Date(end) })
        .login({ email: f.email, password: f.password }));
      const next = await checkout(db, f, newSession.rawSessionToken, owner, new Date(end));
      assert.equal((await next.credential(claim.id)).code, "CLAIM_EXPIRED");
      const after = await state(db, f);
      assert.deepEqual(after.history, before.history);
      assert.deepEqual(after.claimTokens, before.claimTokens);
    });
    await t.test("free authority works without media and applies exact two-hour and finite merchant bounds", async () => {
      const f = await fixture(db, { media: false }), api = await service(db, f), input = await inputFor(api, f, { expiresAt: new Date(+NOW + 7200000).toISOString() });
      allowed(await api.renew(input));
      const after = await state(db, f); assert.equal(after.subscription, null); assert.equal(after.grant, null);
      for (const deadline of [NOW, new Date(+NOW + 7200001)]) {
        const other = await fixture(db, { media: false }), otherApi = await service(db, other), request = await inputFor(otherApi, other);
        await assertDeniedUnchanged(db, other, () => otherApi.renew({ ...request, expiresAt: deadline.toISOString() }));
      }
      const finite = await fixture(db, { participationExpiresAt: END }), finiteApi = await service(db, finite), finiteInput = await inputFor(finiteApi, finite);
      await assertDeniedUnchanged(db, finite, () => finiteApi.renew({ ...finiteInput, expiresAt: new Date(+END + 1).toISOString() }));
      allowed(await finiteApi.renew(finiteInput));
    });
    await t.test("same-request and competing-request concurrency create exactly one extension and audit", async () => {
      for (const competing of [false, true]) {
        const f = await fixture(db), api = await service(db, f), input = await inputFor(api, f);
        const results = await Promise.all([api.renew(input), api.renew({ ...input, ...(competing ? { requestId: randomUUID() } : {}) })]);
        assert.equal(results.filter(row => row.ok).length, competing ? 1 : 2, JSON.stringify(results));
        assert.equal((await db.rewardShopperMembership.findUnique({ where: { shopperId: f.shopperId } })).version, 2);
        assert.equal(await db.rewardPilotAuditEvent.count({ where: { organisationId: f.organisation.id, action: ACTION } }), 1);
      }
    });
    await t.test("stale membership, credential and participation scope cannot confirm", async () => {
      for (const mutation of ["membership", "credential", "participation"]) {
        const f = await fixture(db), api = await service(db, f), input = await inputFor(api, f);
        if (mutation === "membership") await db.rewardShopperMembership.update({ where: { shopperId: f.shopperId }, data: { version: { increment: 1 }, updatedAt: NOW } });
        if (mutation === "credential") await db.rewardShopperCredential.update({ where: { shopperId: f.shopperId }, data: { passwordHash: HASH, updatedAt: NOW } });
        if (mutation === "participation") await db.$transaction(tx => transition(tx, f, f.participation, "SUSPENDED"));
        await assertDeniedUnchanged(db, f, () => api.renew(input));
      }
    });
    await t.test("source is immutable and payment-bound, suspended, revoked, current or live shopper authority is rejected", async () => {
      for (const mutation of ["source", "shopper", "invitation", "current", "session", "claim"]) {
        const f = await fixture(db), api = await service(db, f), input = await inputFor(api, f);
        if (mutation === "source") {
          await assert.rejects(db.rewardShopperMembership.update({ where: { shopperId: f.shopperId }, data: { source: "STRIPE_TEST", updatedAt: NOW } }));
          await db.rewardShopperStripeCustomerBinding.create({ data: { shopperId: f.shopperId, accountId: "acct_syntheticOnly",
            customerId: `cus_${randomUUID().replaceAll("-", "")}`, createdByUserId: f.user.id, createdAt: BEFORE } });
        }
        if (mutation === "shopper") await db.rewardShopper.update({ where: { id: f.shopperId }, data: { status: "SUSPENDED", updatedAt: NOW } });
        if (mutation === "invitation") await db.rewardShopperInvitation.update({ where: { shopperId: f.shopperId }, data: { revokedAt: NOW } });
        if (mutation === "current") await db.rewardShopperMembership.update({ where: { shopperId: f.shopperId }, data: { expiresAt: END, updatedAt: NOW } });
        if (mutation === "session") await insertLiveSession(db, f);
        if (mutation === "claim") { f.liveOffer = (await history(db, f, { live: true })).offer; await insertLiveClaim(db, f); }
        await assertDeniedUnchanged(db, f, () => api.renew(input));
      }
    });
    await t.test("committed participation/admin-session/credential changes and inserted sessions, claims or payment bindings win against queued renewal", async () => {
      for (const change of ["participation", "admin-session", "credential", "new-shopper-session", "new-shopper-claim", "new-stripe-binding"]) {
        const f = await fixture(db), api = await service(db, f);
        if (change === "new-shopper-claim") f.liveOffer = (await history(db, f, { live: true })).offer;
        const input = await inputFor(api, f), before = await state(db, f);
        denied(await whileWaiting(db, f, api, input, change));
        const after = await state(db, f); assert.deepEqual(after.membership, before.membership); assert.deepEqual(after.audits, before.audits);
        assert.deepEqual(after.grant, before.grant); assert.deepEqual(after.invitation, before.invitation);
      }
    });
    await t.test("a payment binding committed while exact replay waits cannot return stale manual authority", async () => {
      const f = await fixture(db), api = await service(db, f), input = await inputFor(api, f);
      allowed(await api.renew(input));
      const before = await state(db, f);
      denied(await whileWaiting(db, f, api, input, "new-stripe-binding"));
      const after = await state(db, f);
      assert.deepEqual(after.membership, before.membership); assert.deepEqual(after.audits, before.audits);
      assert.equal(after.audits.filter(row => row.action === ACTION).length, 1);
    });
    await t.test("new audit validation is strict, append-only and unique while old events remain accepted", async () => {
      const f = await fixture(db), api = await service(db, f), input = await inputFor(api, f); allowed(await api.renew(input));
      const audit = await db.rewardPilotAuditEvent.findFirst({ where: { organisationId: f.organisation.id, action: ACTION } });
      const data = without(audit, "id", "createdAt");
      await assert.rejects(db.rewardPilotAuditEvent.create({ data }));
      await assert.rejects(db.rewardPilotAuditEvent.update({ where: { id: audit.id }, data: { actorUserId: "changed" } }));
      await assert.rejects(db.rewardPilotAuditEvent.delete({ where: { id: audit.id } }));
      await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE public."RewardPilotAuditEvent"'));
      for (const patch of [{ status: "INVITED" }, { token: "forbidden" }, { membershipVersion: 1 }, { participationVersion: 0 },
        { participationVersion: 2147483647 }, { membershipVersion: 2147483648 },
        { participationVersion: 2.5 }, { membershipVersion: "2" }, { shopperId: "../other" }, { expiresAt: "2026-02-31T12:00:00.000Z" },
        { expiresAt: audit.metadataJson.previousMembershipExpiry }, { previousMembershipExpiry: null }, { requestHash: "bad" }, { afterStateHash: "A".repeat(64) }]) {
        await assert.rejects(db.rewardPilotAuditEvent.create({ data: { ...data, requestId: randomUUID(), metadataJson: { ...audit.metadataJson, ...patch } } }));
      }
      for (const patch of [{ requestId: null }, { requestId: "not-uuid" }, { targetType: "PROGRAM" }, { targetId: f.program.id }]) {
        await assert.rejects(db.rewardPilotAuditEvent.create({ data: { ...data, requestId: randomUUID(), ...patch } }));
      }
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT pg_catalog.set_config('search_path', '', true)`;
        const [valid] = await tx.$queryRaw`SELECT public.ruvanas_rewards_free_shopper_renewal_metadata_valid(${JSON.stringify(audit.metadataJson)}::jsonb) AS valid`;
        const [invalid] = await tx.$queryRaw`SELECT public.ruvanas_rewards_free_shopper_renewal_metadata_valid(${JSON.stringify({ ...audit.metadataJson, participationId: "../outside" })}::jsonb) AS valid`;
        assert.equal(valid.valid, true); assert.equal(invalid.valid, false);
        for (const patch of [{ participationVersion: 1 }, { participationVersion: 2147483646 }, { membershipVersion: 2147483647 }]) {
          const [boundary] = await tx.$queryRaw`SELECT public.ruvanas_rewards_free_shopper_renewal_metadata_valid(${JSON.stringify({ ...audit.metadataJson, ...patch })}::jsonb) AS valid`;
          assert.equal(boundary.valid, true);
        }
      });
      const legacyRenewal = { status: "RENEWED", shopperId: f.shopperId, grantId: f.grant.id, membershipId: audit.metadataJson.membershipId,
        membershipVersion: 2, previousGrantExpiry: EXPIRED.toISOString(), previousMembershipExpiry: EXPIRED.toISOString(), expiresAt: END.toISOString(), requestHash: "a".repeat(64), afterStateHash: "b".repeat(64) };
      await db.rewardPilotAuditEvent.create({ data: { ...data, action: "PILOT_ACCESS_RENEWED", targetType: "PROGRAM", targetId: f.program.id, requestId: randomUUID(), metadataJson: legacyRenewal } });
      await assert.rejects(db.rewardPilotAuditEvent.create({ data: { ...data, action: "PILOT_ACCESS_RENEWED", targetType: "PROGRAM", targetId: f.program.id, requestId: randomUUID() } }));
      const legacy = { organisationId: f.organisation.id, actorUserId: f.user.id, action: "INVITATION_REVOKED", targetType: "SHOPPER", targetId: f.shopperId, metadataJson: { status: "REVOKED" } };
      for (let i = 0; i < 2; i++) assert.equal((await db.rewardPilotAuditEvent.create({ data: legacy })).requestId, null);
      await assert.rejects(db.rewardPilotAuditEvent.create({ data: { ...legacy, metadataJson: { status: "REVOKED", passwordHash: HASH } } }));
      assert.deepEqual(await db.rewardPilotAuditEvent.findUnique({ where: { id: audit.id } }), audit);
    });
  } finally { await db.$disconnect(); }
});
