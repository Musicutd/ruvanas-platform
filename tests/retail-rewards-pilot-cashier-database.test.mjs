import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";

const requested = process.env.RUVANAS_PILOT_CASHIER_LOCAL_TEST !== undefined;
const NOW = new Date("2026-11-29T12:00:00.000Z"), BEFORE = new Date(+NOW - 86_400_000);
const PASSWORD = "Synthetic cashier test password only";
const HASH = `$2b$12$${"a".repeat(53)}`;
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// This suite has no ambient/CI fallback. Ownership is proved before constructing
// Prisma and the connected server identity is proved before any fixture write.
export function pilotCashierDatabaseTarget(env, { realpath = realpathSync } = {}) {
  assert.equal(env.RUN_DATABASE_TESTS, "1");
  assert.equal(env.RUVANAS_PILOT_CASHIER_LOCAL_TEST, "1");
  assert.equal(env.RUVANAS_REWARDS_CI_TEST, undefined);
  assert.equal(env.RUVANAS_RETAIL_REWARDS_ENABLED, "false");
  assert.equal(env.RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED, "false");
  const url = new URL(env.RUVANAS_REWARDS_DATABASE_URL);
  assert.equal(url.protocol, "postgresql:"); assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.username, "cashier_fixture"); assert.equal(url.password, ""); assert.equal(url.hash, "");
  assert.equal(url.pathname, "/pilot_cashier_fixture");
  assert.ok(Number(url.port) > 1024 && Number(url.port) <= 65535);
  assert.equal(url.search, "?schema=public&connection_limit=6&pool_timeout=10");
  assert.equal(env.DATABASE_URL, url.href);
  assert.equal(typeof env.RUVANAS_REWARDS_CLUSTER_DIR, "string");
  const cluster = realpath(env.RUVANAS_REWARDS_CLUSTER_DIR);
  assert.ok(path.isAbsolute(cluster)); assert.ok(samePath(cluster, env.RUVANAS_REWARDS_CLUSTER_DIR));
  assert.match(cluster.replaceAll("\\", "/"), /\/retail-rewards-pilot-cashier-local-20261129\/pg-[0-9]+-[a-f0-9]{6}\/cluster$/);
  return { url, cluster };
}
export async function openPilotCashierDatabase(env, { createClient = async url => {
  const { PrismaClient } = await import("@prisma/client"); return new PrismaClient({ datasourceUrl: url });
}, ...options } = {}) {
  const target = pilotCashierDatabaseTarget(env, options), db = await createClient(target.url.href);
  try {
    const rows = await db.$queryRawUnsafe("SELECT current_setting('data_directory') AS directory,current_database() AS database,current_user AS role,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('server_version_num')::integer AS version");
    assert.equal(rows.length, 1); const identity = rows[0];
    assert.ok(samePath(identity.directory, target.cluster));
    assert.equal(identity.database, "pilot_cashier_fixture"); assert.equal(identity.role, "cashier_fixture");
    assert.equal(identity.host, "127.0.0.1"); assert.equal(identity.port, Number(target.url.port));
    assert.ok(identity.version >= 160000 && identity.version < 170000);
    return { db, target };
  } catch (error) { await db.$disconnect(); throw error; }
}

test("cashier database guard rejects unrelated targets before constructing Prisma", async () => {
  const url = "postgresql://cashier_fixture@127.0.0.1:55432/pilot_cashier_fixture?schema=public&connection_limit=6&pool_timeout=10";
  const env = { RUN_DATABASE_TESTS: "1", RUVANAS_PILOT_CASHIER_LOCAL_TEST: "1", DATABASE_URL: url, RUVANAS_REWARDS_DATABASE_URL: url,
    RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "false",
    RUVANAS_REWARDS_CLUSTER_DIR: path.resolve("output/retail-rewards-pilot-cashier-local-20261129/pg-123-abcdef/cluster") };
  assert.equal(pilotCashierDatabaseTarget(env, { realpath: value => value }).url.href, url);
  for (const patch of [{ RUN_DATABASE_TESTS: "0" }, { RUVANAS_PILOT_CASHIER_LOCAL_TEST: "true" }, { RUVANAS_REWARDS_CI_TEST: "1" },
    { DATABASE_URL: undefined }, { RUVANAS_RETAIL_REWARDS_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "true" },
    { RUVANAS_REWARDS_CLUSTER_DIR: path.resolve("output/unrelated/cluster") },
    ...[url.replace("127.0.0.1", "production.example.invalid"), url.replace("cashier_fixture@", "cashier_fixture:secret@"),
      url.replace("pilot_cashier_fixture?", "production?"), `${url}&extra=value`].map(value => ({ DATABASE_URL: value, RUVANAS_REWARDS_DATABASE_URL: value }))]) {
    let clients = 0;
    await assert.rejects(openPilotCashierDatabase({ ...env, ...patch }, { realpath: value => value, createClient: () => { clients++; } }));
    assert.equal(clients, 0);
  }
  let disconnected = 0;
  await assert.rejects(openPilotCashierDatabase(env, { realpath: value => value, createClient: () => ({
    $queryRawUnsafe: async () => [{ directory: "/production", database: "ruvanas", role: "postgres", host: "127.0.0.1", port: 5432, version: 160000 }],
    $disconnect: async () => { disconnected++; }
  }) }));
  assert.equal(disconnected, 1);
});

const sessionInclude = { user: { include: { privatePreviewAccess: true } }, activeOrganisation: { include: { enterpriseSecurityPolicy: true } } };
async function fixture(db) {
  const prefix = `cashier-${randomUUID().replaceAll("-", "")}`;
  const admin = await db.user.create({ data: { name: "Synthetic Super Admin", email: `${prefix}-admin@example.invalid`, passwordHash: HASH, role: "SUPER_ADMIN" } });
  await db.privatePreviewAccess.create({ data: { userId: admin.id, enabled: true, passwordEnabled: true, organisationId: null, expiresAt: null, pillars: [] } });
  const session = await db.session.create({ data: { userId: admin.id, tokenHash: randomBytes(32).toString("hex"), authMethod: "PREVIEW_PASSWORD",
    createdAt: new Date(+BEFORE - 60_000), lastSeenAt: NOW, expiresAt: new Date(+NOW + 3_600_000) } });
  const loadSession = () => db.session.findUnique({ where: { id: session.id }, include: sessionInclude });
  const env = { NODE_ENV: "test", RUVANAS_PRIVATE_PREVIEW_ENABLED: "1", RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: admin.email,
    RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: admin.email, RUVANAS_PUBLIC_URL: "http://127.0.0.1:3999",
    RUVANAS_PUBLIC_COMING_SOON_URL: "https://public.example.invalid/", RUVANAS_RETAIL_REWARDS_ENABLED: "false",
    RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED: "false" };
  const plan = await db.plan.create({ data: { name: "Synthetic cashier preparation plan", code: prefix.toUpperCase(), active: true, publiclyAvailable: true,
    productFamily: "RETAIL", retailRadioEnabled: true, monthlyPriceCents: 0, stationLimit: 1, storageLimitGb: 1, listenerLimit: 1, maxBitrateKbps: 128 } });
  const { createOrdinaryOwnerService } = await import("../lib/ordinary-owner-provisioning.mjs");
  const { createDormantShopperService } = await import("../lib/dormant-shopper-provisioning.mjs");
  const ordinary = createOrdinaryOwnerService({ db, loadSession, env, clock: () => NOW, hashPassword: async () => HASH });
  const targets = [];
  for (const suffix of ["assigned", "other"]) {
    const created = await ordinary.create({ name: "Synthetic cashier test workspace", slug: `${prefix}-${suffix}`, planId: plan.id,
      ownerName: "Synthetic unchanged owner", ownerEmail: `${prefix}-${suffix}-owner@example.invalid`, password: PASSWORD, confirmCreate: true });
    assert.equal(created.ok, true, created.code);
    const organisationId = created.organisation.id, subscription = await db.subscription.findUnique({ where: { organisationId } });
    const program = await db.rewardProgram.create({ data: { organisationId, status: "ACTIVE", timezone: "Europe/Malta", networkOptIn: false } });
    const grant = await db.rewardEntitlementGrant.create({ data: { organisationId, subscriptionId: subscription.id, source: "MANUAL_INTERNAL",
      tier: "REWARDS_STARTER", status: "TRIAL", startsAt: BEFORE, expiresAt: new Date(+NOW - 60_000), activeOffers: 3, locations: 1,
      staffSeats: 1, monthlyRedemptions: 4, analyticsRetentionDays: 7, exportEnabled: false, brandingEnabled: false } });
    const shopper = await createDormantShopperService({ db, loadSession, env, clock: () => NOW }).create({ organisationId,
      email: `${prefix}-${suffix}-shopper@example.invalid`, displayName: "Synthetic unchanged shopper", confirmCreate: true });
    assert.equal(shopper.ok, true, shopper.code);
    targets.push({ organisationId, subscription, program, grant, ownerId: created.owner.id, shopperId: shopper.shopper.id });
  }
  return { prefix, admin, session, plan, targets, env, loadSession,
    input: (suffix, patch = {}) => ({ organisationId: targets[0].organisationId, name: "Synthetic cashier", email: `${prefix}-${suffix}@example.invalid`, password: PASSWORD, confirmCreate: true, ...patch }) };
}

// Single read captures every public table, including contents, without returning
// row bodies or credentials. Exclusions are only newly asserted synthetic IDs.
async function snapshot(db, exclusions = {}) {
  const tables = await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
  const queries = tables.map(({ tablename }) => {
    const quote = value => `"${value.replaceAll('"', '""')}"`;
    const ids = exclusions[tablename] || [];
    for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]+$/);
    const column = tablename === "RewardShopperSetup" ? "shopperId" : "id";
    const where = ids.length ? ` WHERE ${quote(column)} NOT IN (${ids.map(id => `'${id}'`).join(",")})` : "";
    return `SELECT '${tablename.replaceAll("'", "''")}' AS name,count(*)::text AS count,md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) AS digest FROM public.${quote(tablename)} AS t${where}`;
  });
  return Object.fromEntries((await db.$queryRawUnsafe(queries.join(" UNION ALL "))).map(row => [row.name, { count: row.count, digest: row.digest }]));
}
async function api(db, f, overrides = {}) {
  const { createPilotCashierService } = await import("../lib/retail-rewards/pilot-cashier-provisioning.mjs");
  return createPilotCashierService({ db, loadSession: f.loadSession, env: f.env, clock: () => NOW, hashPassword: async () => HASH, ...overrides });
}
async function noChange(db, action, code) {
  const before = await snapshot(db), result = await action();
  assert.equal(result.ok, false); if (code) assert.equal(result.code, code);
  assert.deepEqual(await snapshot(db), before, "A denied operation changed stored rows."); return result;
}
async function assertCreatedOnly(db, before, f, result, email) {
  assert.equal(result.ok, true, result.code); assert.equal(result.accessGranted, false);
  const cashier = result.cashier;
  assert.equal(cashier.role, "VIEWER"); assert.equal(cashier.email, email); assert.equal(cashier.name, "Synthetic cashier");
  const user = await db.user.findUnique({ where: { id: cashier.userId }, include: { privatePreviewAccess: true } });
  const member = await db.organisationMember.findUnique({ where: { id: cashier.id } });
  assert.equal(user.role, "VIEWER"); assert.equal(user.privatePreviewAccess, null);
  assert.equal(member.role, "VIEWER"); assert.equal(member.userId, user.id); assert.equal(member.organisationId, result.organisation.id);
  const audits = await db.auditLog.findMany({ where: { actorUserId: f.admin.id, entityId: { in: [cashier.id, cashier.userId] } } });
  assert.equal(audits.length, 1, "Provisioning must create exactly one scrubbed audit for the new identity.");
  assert.doesNotMatch(JSON.stringify({ result, audits }), /passwordHash|\$2[aby]\$|Synthetic cashier test password only|emailCanonical|tokenHash/);
  assert.ok(!JSON.stringify(audits).includes(email), "Audit must not retain the cashier email.");
  assert.deepEqual(await snapshot(db, { User: [cashier.userId], OrganisationMember: [cashier.id], AuditLog: audits.map(row => row.id) }), before,
    "Provisioning altered rows beyond the new user, membership and audit.");
  return user;
}
function failTransactionModel(db, model) {
  return new Proxy(db, { get(target, key) {
    if (key === "$transaction") return (work, options) => target.$transaction(tx => work(new Proxy(tx, { get(client, property) {
      if (property === model) return { create: async () => { throw new Error("synthetic-private-failure"); } };
      const value = Reflect.get(client, property); return typeof value === "function" ? value.bind(client) : value;
    } })), options);
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
}

test("PostgreSQL16 cashier preparation is scoped, atomic and inert with Rewards closed", {
  skip: !requested && "Requires the explicitly owned disposable cashier PostgreSQL16 cluster."
}, async t => {
  assert.match(process.version, /^v20\./);
  const { db } = await openPilotCashierDatabase(process.env);
  try {
    const { SELF_SERVICE_REGISTRATION_ENABLED } = await import("../lib/registration-availability.mjs");
    assert.equal(SELF_SERVICE_REGISTRATION_ENABLED, false);
    const f = await fixture(db), service = await api(db, f);
    await t.test("expired internal trial permits only the new VIEWER user, membership and scrubbed audit", async () => {
      const before = await snapshot(db), input = f.input("success"), real = await api(db, f, { hashPassword: (value, rounds) => bcrypt.hash(value, rounds) });
      const result = await real.create({ ...input, email: ` ${input.email.toUpperCase()} ` });
      const user = await assertCreatedOnly(db, before, f, result, input.email);
      assert.equal(bcrypt.getRounds(user.passwordHash), 12); assert.equal(await bcrypt.compare(PASSWORD, user.passwordHash), true);
      const saved = await snapshot(db), inspected = await service.inspect({ organisationId: f.targets[0].organisationId });
      assert.equal(inspected.ok, true, inspected.code); assert.deepEqual(inspected.cashiers, [result.cashier]);
      assert.deepEqual(await snapshot(db), saved, "Inspection must remain read-only.");
    });
    await t.test("unauthorized, expired and revoked administrator sessions cannot create accounts", async () => {
      await noChange(db, () => api(db, f, { loadSession: async () => null }).then(s => s.create(f.input("unauth"))), "AUTH_REQUIRED");
      for (const data of [{ role: "OWNER" }, { role: "VIEWER" }]) {
        await db.user.update({ where: { id: f.admin.id }, data });
        await noChange(db, () => service.create(f.input("role-denied")), "FORBIDDEN");
      }
      await db.user.update({ where: { id: f.admin.id }, data: { role: "SUPER_ADMIN" } });
      for (const data of [{ revokedAt: NOW }, { revokedAt: null, expiresAt: NOW }]) {
        await db.session.update({ where: { id: f.session.id }, data });
        await noChange(db, () => service.create(f.input("session-denied")), "AUTH_REQUIRED");
      }
      await db.session.update({ where: { id: f.session.id }, data: { revokedAt: null, expiresAt: new Date(+NOW + 3_600_000) } });
      let afterRevocation;
      const changed = await api(db, f, { hashPassword: async () => {
        await db.session.update({ where: { id: f.session.id }, data: { revokedAt: NOW } }); afterRevocation = await snapshot(db); return HASH;
      } });
      assert.equal((await changed.create(f.input("hash-revoked"))).code, "AUTH_REQUIRED");
      assert.deepEqual(await snapshot(db), afterRevocation);
      await db.session.update({ where: { id: f.session.id }, data: { revokedAt: null } });
    });
    await t.test("open or malformed feature policy and missing internal trial provenance reject without writes", async () => {
      for (const patch of [{ RUVANAS_RETAIL_REWARDS_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_ENABLED: "invalid" }, { RUVANAS_PRIVATE_PREVIEW_ENABLED: "0" }]) {
        await noChange(db, () => api(db, f, { env: { ...f.env, ...patch } }).then(s => s.create(f.input("flags"))), "PREPARATION_UNAVAILABLE");
      }
      await noChange(db, () => service.create(f.input("missing", { organisationId: "missing-synthetic-workspace" })), "PREPARATION_UNAVAILABLE");
      const target = f.targets[1];
      await db.subscription.update({ where: { id: target.subscription.id }, data: { status: "ACTIVE" } });
      await noChange(db, () => service.create(f.input("paid", { organisationId: target.organisationId })), "PREPARATION_UNAVAILABLE");
      await db.subscription.update({ where: { id: target.subscription.id }, data: { status: "TRIAL" } });
      const audit = await db.auditLog.findFirst({ where: { organisationId: target.organisationId, action: "DORMANT_SHOPPER_PREPARED" } });
      await db.auditLog.update({ where: { id: audit.id }, data: { details: { shopperId: target.shopperId, status: "DISABLED", accessGranted: true } } });
      await noChange(db, () => service.create(f.input("provenance", { organisationId: target.organisationId })), "PREPARATION_UNAVAILABLE");
      await db.auditLog.update({ where: { id: audit.id }, data: { details: audit.details } });
    });
    await t.test("business, shopper and active team invitation email collisions do not rebind identities", async () => {
      const credentialShopper = await db.rewardShopper.create({ data: { displayName: "Synthetic collision credential", status: "ACTIVE" } });
      const invitationShopper = await db.rewardShopper.create({ data: { displayName: "Synthetic collision invitation", status: "DISABLED" } });
      const credentialEmail = f.input("credential").email, invitationEmail = f.input("invitation").email;
      await db.rewardShopperCredential.create({ data: { shopperId: credentialShopper.id, emailCanonical: credentialEmail, passwordHash: HASH } });
      await db.rewardShopperInvitation.create({ data: { shopperId: invitationShopper.id, emailCanonical: invitationEmail, tokenHash: randomBytes(32).toString("hex"),
        authVersion: 1, createdAt: BEFORE, expiresAt: new Date(+NOW - 60_000), revokedAt: new Date(+NOW - 120_000) } });
      const owner = await db.user.findUnique({ where: { id: f.targets[0].ownerId } });
      const setup = await db.rewardShopperSetup.findUnique({ where: { shopperId: f.targets[0].shopperId } });
      const teamEmail = f.input("pending-team").email;
      await db.organisationInvitation.create({ data: { organisationId: f.targets[1].organisationId, email: teamEmail.toUpperCase(), role: "MANAGER",
        invitedByUserId: f.targets[1].ownerId, expiresAt: new Date(+NOW + 3_600_000), acceptedAt: null, revokedAt: null } });
      for (const email of [owner.email, credentialEmail, invitationEmail, setup.emailCanonical, teamEmail]) {
        await noChange(db, () => service.create(f.input("collision", { email: email.toUpperCase() })), "EMAIL_EXISTS");
      }
    });
    await t.test("concurrent mixed-case requests across workspaces create one user and one unchanged membership binding", async () => {
      const input = f.input("race"), before = await snapshot(db);
      const results = await Promise.all([service.create(input), service.create({ ...input, organisationId: f.targets[1].organisationId, email: input.email.toUpperCase() })]);
      assert.equal(results.filter(row => row.ok).length, 1); assert.ok(["EMAIL_EXISTS", "CONFLICT"].includes(results.find(row => !row.ok).code));
      const winner = results.find(row => row.ok); await assertCreatedOnly(db, before, f, winner, input.email);
      await noChange(db, () => service.create({ ...input, organisationId: f.targets.find(row => row.organisationId !== winner.organisation.id).organisationId }), "EMAIL_EXISTS");
    });
    await t.test("cashier creation racing dormant shopper preparation cannot share an email", async () => {
      const { createDormantShopperService } = await import("../lib/dormant-shopper-provisioning.mjs");
      const shopper = createDormantShopperService({ db, loadSession: f.loadSession, env: f.env, clock: () => NOW });
      const input = f.input("shopper-race"), before = await snapshot(db);
      const results = await Promise.all([service.create(input), shopper.create({ organisationId: f.targets[1].organisationId,
        displayName: "Synthetic competing shopper", email: input.email.toUpperCase(), confirmCreate: true })]);
      assert.equal(results.filter(row => row.ok).length, 1); assert.ok(["EMAIL_EXISTS", "CONFLICT"].includes(results.find(row => !row.ok).code));
      if (results[0].ok) await assertCreatedOnly(db, before, f, results[0], input.email);
      else {
        const id = results[1].shopper.id, audits = await db.auditLog.findMany({ where: { entityId: id, actorUserId: f.admin.id } });
        assert.equal(audits.length, 1);
        assert.deepEqual(await snapshot(db, { RewardShopper: [id], RewardShopperSetup: [id], AuditLog: audits.map(row => row.id) }), before);
      }
      assert.equal(await db.user.count({ where: { email: { equals: input.email, mode: "insensitive" } } }) +
        await db.rewardShopperSetup.count({ where: { emailCanonical: input.email } }), 1);
    });
    await t.test("membership and audit failures roll back the entire new identity", async () => {
      for (const model of ["organisationMember", "auditLog"]) {
        const wrapped = failTransactionModel(db, model), failed = await api(wrapped, f);
        const result = await noChange(db, () => failed.create(f.input(`fail-${model}`)), "UNAVAILABLE");
        assert.ok(!JSON.stringify(result).includes("synthetic-private-failure"));
      }
    });
    await t.test("the bounded member review refuses creation at its 100 member ceiling", async () => {
      const target = f.targets[1], count = await db.organisationMember.count({ where: { organisationId: target.organisationId } });
      for (let i = count; i < 100; i++) {
        const user = await db.user.create({ data: { name: "Synthetic bounded member", email: `${f.prefix}-cap-${i}@example.invalid`, passwordHash: HASH, role: "VIEWER" } });
        await db.organisationMember.create({ data: { userId: user.id, organisationId: target.organisationId, role: "VIEWER" } });
      }
      await noChange(db, () => service.create(f.input("cap", { organisationId: target.organisationId })), "REVIEW_TOO_LARGE");
      const user = await db.user.create({ data: { name: "Synthetic overflow member", email: `${f.prefix}-overflow@example.invalid`, passwordHash: HASH, role: "VIEWER" } });
      await db.organisationMember.create({ data: { userId: user.id, organisationId: target.organisationId, role: "VIEWER" } });
      await noChange(db, () => service.inspect({ organisationId: target.organisationId }), "REVIEW_TOO_LARGE");
    });
  } finally { await db.$disconnect(); }
});
