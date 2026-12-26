import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";
import { pathToFileURL } from "node:url";
import { isIP } from "node:net";

const requested = process.env.RUVANAS_UNPAID_SHOPPER_LOCAL_TEST !== undefined || process.env.RUVANAS_UNPAID_SHOPPER_CI_TEST !== undefined;
const NOW = new Date("2026-12-03T12:00:00.000Z"), BEFORE = new Date(+NOW - 86_400_000);
const PASSWORD = "Synthetic unpaid shopper password only";
const HASH = `$2b$12$${"a".repeat(53)}`;
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// Two explicit disposable targets, never an ambient DATABASE_URL fallback.
// Ownership is proved before constructing Prisma, then server identity before writes.
export function unpaidShopperDatabaseTarget(env, { realpath = realpathSync, platform = process.platform } = {}) {
  assert.equal(env.RUN_DATABASE_TESTS, "1");
  assert.equal(env.RUVANAS_REWARDS_CI_TEST, undefined);
  assert.equal(env.RUVANAS_RETAIL_REWARDS_ENABLED, "false");
  assert.equal(env.RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED, "false");
  const url = new URL(env.RUVANAS_REWARDS_DATABASE_URL);
  assert.equal(url.protocol, "postgresql:"); assert.equal(url.hostname, "127.0.0.1");
  assert.equal(env.DATABASE_URL, url.href);
  if (env.RUVANAS_UNPAID_SHOPPER_CI_TEST !== undefined) {
    assert.equal(env.RUVANAS_UNPAID_SHOPPER_CI_TEST, "1");
    assert.equal(env.RUVANAS_UNPAID_SHOPPER_LOCAL_TEST, undefined);
    assert.equal(env.RUVANAS_REWARDS_CLUSTER_DIR, undefined); assert.equal(env.RUVANAS_UNPAID_PRISMA_CLIENT, undefined);
    assert.equal(platform, "linux"); assert.equal(env.CI, "true"); assert.equal(env.GITHUB_ACTIONS, "true"); assert.equal(env.RUNNER_OS, "Linux");
    const serverHost = env.RUVANAS_UNPAID_CI_SERVER_ADDRESS;
    assert.equal(isIP(serverHost ?? ""), 4);
    assert.match(serverHost, /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/);
    assert.equal(url.href, "postgresql://unpaid_ci:unpaid_ci@127.0.0.1:5432/ruvanas_unpaid_ci?schema=public&connection_limit=6&pool_timeout=10");
    return { mode: "CI", url, cluster: "/var/lib/postgresql/data/unpaid-ci", database: "ruvanas_unpaid_ci", role: "unpaid_ci", serverHost };
  }
  assert.equal(env.RUVANAS_UNPAID_SHOPPER_LOCAL_TEST, "1");
  assert.equal(url.username, "unpaid_fixture"); assert.equal(url.password, ""); assert.equal(url.hash, "");
  assert.equal(url.pathname, "/pilot_unpaid_fixture");
  assert.ok(Number(url.port) > 1024 && Number(url.port) <= 65535);
  assert.equal(url.search, "?schema=public&connection_limit=6&pool_timeout=10");
  assert.equal(typeof env.RUVANAS_REWARDS_CLUSTER_DIR, "string");
  const cluster = realpath(env.RUVANAS_REWARDS_CLUSTER_DIR);
  assert.ok(path.isAbsolute(cluster)); assert.ok(samePath(cluster, env.RUVANAS_REWARDS_CLUSTER_DIR));
  assert.match(cluster.replaceAll("\\", "/"), /\/retail-rewards-unpaid-shopper-local-20261203\/pg-[0-9]+-[a-f0-9]{6}\/cluster$/);
  return { mode: "LOCAL", url, cluster, database: "pilot_unpaid_fixture", role: "unpaid_fixture", serverHost: "127.0.0.1" };
}
export async function openUnpaidShopperDatabase(env, { createClient, ...options } = {}) {
  const target = unpaidShopperDatabaseTarget(env, options);
  const instantiate = createClient ?? (async url => {
    if (target.mode === "CI") { const { PrismaClient } = await import("@prisma/client"); return new PrismaClient({ datasourceUrl: url }); }
    const client = realpathSync(env.RUVANAS_UNPAID_PRISMA_CLIENT);
    assert.equal(path.resolve(client), path.resolve(env.RUVANAS_UNPAID_PRISMA_CLIENT));
    assert.equal(path.dirname(path.dirname(client)), path.dirname(realpathSync(env.RUVANAS_REWARDS_CLUSTER_DIR)));
    assert.equal(path.basename(path.dirname(client)), "generated-client");
    const { PrismaClient } = await import(pathToFileURL(client).href); return new PrismaClient({ datasourceUrl: url });
  });
  const db = await instantiate(target.url.href);
  try {
    const rows = await db.$queryRawUnsafe("SELECT current_setting('data_directory') AS directory,current_database() AS database,current_user AS role,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('server_version_num')::integer AS version");
    assert.equal(rows.length, 1); const identity = rows[0];
    if (target.mode === "CI") assert.equal(identity.directory, target.cluster);
    else assert.ok(samePath(identity.directory, target.cluster));
    assert.equal(identity.database, target.database); assert.equal(identity.role, target.role);
    assert.equal(identity.host, target.serverHost); assert.equal(identity.port, Number(target.url.port));
    assert.ok(identity.version >= 160000 && identity.version < 170000);
    return { db, target };
  } catch (error) { await db.$disconnect(); throw error; }
}

test("unpaid shopper database guard rejects unrelated targets before constructing Prisma", async () => {
  const url = "postgresql://unpaid_fixture@127.0.0.1:55432/pilot_unpaid_fixture?schema=public&connection_limit=6&pool_timeout=10";
  const env = { RUN_DATABASE_TESTS: "1", RUVANAS_UNPAID_SHOPPER_LOCAL_TEST: "1", DATABASE_URL: url, RUVANAS_REWARDS_DATABASE_URL: url,
    RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "false",
    RUVANAS_REWARDS_CLUSTER_DIR: path.resolve("output/retail-rewards-unpaid-shopper-local-20261203/pg-123-abcdef/cluster") };
  assert.equal(unpaidShopperDatabaseTarget(env, { realpath: value => value }).url.href, url);
  for (const patch of [{ RUN_DATABASE_TESTS: "0" }, { RUVANAS_UNPAID_SHOPPER_LOCAL_TEST: "true" }, { RUVANAS_REWARDS_CI_TEST: "1" },
    { DATABASE_URL: undefined }, { RUVANAS_RETAIL_REWARDS_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "true" },
    { RUVANAS_REWARDS_CLUSTER_DIR: path.resolve("output/unrelated/cluster") },
    ...[url.replace("127.0.0.1", "production.example.invalid"), url.replace("unpaid_fixture@", "unpaid_fixture:secret@"),
      url.replace("pilot_unpaid_fixture?", "production?"), `${url}&extra=value`].map(value => ({ DATABASE_URL: value, RUVANAS_REWARDS_DATABASE_URL: value }))]) {
    let clients = 0;
    await assert.rejects(openUnpaidShopperDatabase({ ...env, ...patch }, { realpath: value => value, createClient: () => { clients++; } }));
    assert.equal(clients, 0);
  }
  let disconnected = 0;
  await assert.rejects(openUnpaidShopperDatabase(env, { realpath: value => value, createClient: () => ({
    $queryRawUnsafe: async () => [{ directory: "/production", database: "ruvanas", role: "postgres", host: "127.0.0.1", port: 5432, version: 160000 }],
    $disconnect: async () => { disconnected++; }
  }) }));
  assert.equal(disconnected, 1);
});

test("unpaid shopper CI guard permits only the dedicated Linux runner service and verifies it before writes", async () => {
  const url = "postgresql://unpaid_ci:unpaid_ci@127.0.0.1:5432/ruvanas_unpaid_ci?schema=public&connection_limit=6&pool_timeout=10";
  const env = { RUN_DATABASE_TESTS: "1", RUVANAS_UNPAID_SHOPPER_CI_TEST: "1", CI: "true", GITHUB_ACTIONS: "true", RUNNER_OS: "Linux",
    RUVANAS_UNPAID_CI_SERVER_ADDRESS: "172.18.0.2",
    DATABASE_URL: url, RUVANAS_REWARDS_DATABASE_URL: url, RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "false" };
  assert.equal(unpaidShopperDatabaseTarget(env, { platform: "linux" }).mode, "CI");
  for (const patch of [{ CI: undefined }, { GITHUB_ACTIONS: undefined }, { RUNNER_OS: "Windows" }, { RUVANAS_UNPAID_SHOPPER_CI_TEST: "true" },
    { RUVANAS_UNPAID_SHOPPER_LOCAL_TEST: "1" }, { RUVANAS_REWARDS_CLUSTER_DIR: "/production" }, { RUVANAS_UNPAID_PRISMA_CLIENT: "/foreign/client.js" },
    ...[undefined, "", "127.0.0.1", "1.1.1.1", "172.32.0.2", "172.18.0.2\n10.0.0.1"].map(value => ({ RUVANAS_UNPAID_CI_SERVER_ADDRESS: value })),
    ...[url.replace("127.0.0.1", "production.example.invalid"), url.replace("ruvanas_unpaid_ci?", "ruvanas?"), url.replace(":5432/", ":5433/"), `${url}&sslmode=require`]
      .map(value => ({ DATABASE_URL: value, RUVANAS_REWARDS_DATABASE_URL: value }))]) {
    let opened = 0;
    await assert.rejects(openUnpaidShopperDatabase({ ...env, ...patch }, { platform: "linux", createClient: () => { opened++; } })); assert.equal(opened, 0);
  }
  assert.throws(() => unpaidShopperDatabaseTarget(env, { platform: "win32" }));
  const identity = { directory: "/var/lib/postgresql/data/unpaid-ci", database: "ruvanas_unpaid_ci", role: "unpaid_ci", host: "172.18.0.2", port: 5432, version: 160016 };
  for (const patch of [{ directory: "/production" }, { database: "ruvanas" }, { role: "postgres" }, { host: "10.0.0.1" }, { version: 180000 }]) {
    let disconnected = 0;
    await assert.rejects(openUnpaidShopperDatabase(env, { platform: "linux", createClient: () => ({ $queryRawUnsafe: async () => [{ ...identity, ...patch }], $disconnect: async () => { disconnected++; } }) }));
    assert.equal(disconnected, 1);
  }
  const client = { $queryRawUnsafe: async () => [identity], $disconnect: async () => {} };
  assert.equal((await openUnpaidShopperDatabase(env, { platform: "linux", createClient: () => client })).db, client);
});

const sessionInclude = { user: { include: { privatePreviewAccess: true } }, activeOrganisation: { include: { enterpriseSecurityPolicy: true } } };
async function fixture(db) {
  const prefix = `unpaid-${randomUUID().replaceAll("-", "")}`;
  const admin = await db.user.create({ data: { name: "Synthetic Super Admin", email: `${prefix}-admin@example.invalid`, passwordHash: HASH, role: "SUPER_ADMIN" } });
  await db.privatePreviewAccess.create({ data: { userId: admin.id, enabled: true, passwordEnabled: true, organisationId: null, expiresAt: null, pillars: [] } });
  const session = await db.session.create({ data: { userId: admin.id, tokenHash: randomBytes(32).toString("hex"), authMethod: "PREVIEW_PASSWORD",
    createdAt: new Date(+BEFORE - 60_000), lastSeenAt: NOW, expiresAt: new Date(+NOW + 3_600_000) } });
  const loadSession = () => db.session.findUnique({ where: { id: session.id }, include: sessionInclude });
  const env = { NODE_ENV: "test", RUVANAS_PRIVATE_PREVIEW_ENABLED: "1", RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: admin.email,
    RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: admin.email, RUVANAS_PUBLIC_URL: "http://127.0.0.1:3999",
    RUVANAS_PUBLIC_COMING_SOON_URL: "https://public.example.invalid/", RUVANAS_RETAIL_REWARDS_ENABLED: "false",
    RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED: "false", SESSION_SECRET: "Synthetic local unpaid shopper secret only 2026" };
  const plan = await db.plan.create({ data: { name: `Synthetic unpaid shopper preparation plan ${prefix}`, code: prefix.toUpperCase(), active: true, publiclyAvailable: true,
    productFamily: "RETAIL", retailRadioEnabled: true, monthlyPriceCents: 0, stationLimit: 1, storageLimitGb: 1, listenerLimit: 1, maxBitrateKbps: 128 } });
  const { createOrdinaryOwnerService } = await import("../lib/ordinary-owner-provisioning.mjs");
  const { createDormantShopperService } = await import("../lib/dormant-shopper-provisioning.mjs");
  const ordinary = createOrdinaryOwnerService({ db, loadSession, env, clock: () => NOW, hashPassword: async () => HASH });
  const targets = [];
  for (const suffix of ["assigned", "other"]) {
    const created = await ordinary.create({ name: "Synthetic unpaid shopper test workspace", slug: `${prefix}-${suffix}`, planId: plan.id,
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
    const column = ["RewardShopperSetup", "RewardPilotShopperEnrollment", "RewardShopperCredential"].includes(tablename) ? "shopperId" : "id";
    const where = ids.length ? ` WHERE ${quote(column)} NOT IN (${ids.map(id => `'${id}'`).join(",")})` : "";
    return `SELECT '${tablename.replaceAll("'", "''")}' AS name,count(*)::text AS count,md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) AS digest FROM public.${quote(tablename)} AS t${where}`;
  });
  return Object.fromEntries((await db.$queryRawUnsafe(queries.join(" UNION ALL "))).map(row => [row.name, { count: row.count, digest: row.digest }]));
}
const CONFIG = Object.freeze({ accountId: "acct_UnpaidFixture", priceId: "price_UnpaidFixture",
  productId: "prod_UnpaidFixture", currency: "EUR", unitAmountMinor: 1500 });
function stripeEnv(env) {
  return { ...env, RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY: `sk_test_${"a".repeat(32)}`,
    RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: CONFIG.accountId,
    RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID: CONFIG.priceId,
    RUVANAS_REWARDS_STRIPE_TEST_PRODUCT_ID: CONFIG.productId,
    RUVANAS_REWARDS_STRIPE_TEST_CURRENCY: CONFIG.currency,
    RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR: String(CONFIG.unitAmountMinor) };
}
function stripeFetch(calls = [], yearly) {
  return async (input, options) => {
    const url = new URL(input); assert.equal(url.origin, "https://api.stripe.com");
    assert.equal(options.method, "GET"); assert.equal(options.redirect, "manual"); calls.push(url.pathname);
    let body;
    if (url.pathname === "/v1/account") body = { object: "account", id: CONFIG.accountId };
    else if (url.pathname === `/v1/prices/${CONFIG.priceId}` || (yearly && url.pathname === `/v1/prices/${yearly.priceId}`)) {
      const price = url.pathname === `/v1/prices/${CONFIG.priceId}` ? CONFIG : yearly;
      body = { object: "price", id: price.priceId, product: CONFIG.productId, livemode: false, active: true,
        currency: "eur", unit_amount: price.unitAmountMinor, currency_options: null,
        type: "recurring", billing_scheme: "per_unit", tax_behavior: "unspecified",
        recurring: { interval: price === CONFIG ? "month" : "year", interval_count: 1, usage_type: "licensed" } };
    }
    else if (url.pathname === `/v1/products/${CONFIG.productId}`) body = { object: "product", id: CONFIG.productId, active: true, livemode: false };
    else if (/^\/v1\/customers\/cus_[A-Za-z0-9]+\/cash_balance$/.test(url.pathname)) body = {
      object: "cash_balance", customer: url.pathname.split("/")[3], livemode: false, available: null };
    else if (/^\/v1\/customers\/cus_[A-Za-z0-9]+$/.test(url.pathname)) body = {
      object: "customer", id: url.pathname.split("/")[3], livemode: false, balance: 0, currency: null, invoice_credit_balance: {} };
    else if (["/v1/subscriptions", "/v1/invoices", "/v1/charges", "/v1/payment_intents", "/v1/checkout/sessions", "/v1/subscription_schedules", "/v1/invoiceitems"].includes(url.pathname))
      body = { object: "list", has_more: false, data: [] };
    else throw new Error("Unexpected synthetic Stripe request.");
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
}
async function api(db, f, overrides = {}) {
  const { createUnpaidShopperPreparationService } = await import("../lib/retail-rewards/unpaid-shopper-preparation-service.mjs");
  const { createUnpaidShopperStripePreparationProvider } = await import("../lib/retail-rewards/unpaid-shopper-stripe-preparation-provider.mjs");
  const env = overrides.env || f.env, config = Object.hasOwn(overrides, "config") ? overrides.config : CONFIG;
  const clock = overrides.clock || (() => NOW);
  const provider = createUnpaidShopperStripePreparationProvider({ env, config, clock, fetchImpl: stripeFetch(f.providerCalls, config?.yearly) });
  return createUnpaidShopperPreparationService({ db, loadSession: f.loadSession, env, config, provider, clock, ...overrides });
}
async function noChange(db, action, code) {
  const before = await snapshot(db), result = await action();
  assert.equal(result.ok, false); if (code) assert.equal(result.code, code);
  assert.deepEqual(await snapshot(db), before, "A denied operation changed stored rows."); return result;
}
function interceptedTransaction(db, model, method, intercept) {
  return new Proxy(db, { get(target, key) {
    if (key === "$transaction") return (work, options) => target.$transaction(tx => work(new Proxy(tx, { get(client, property) {
      if (property === model) return new Proxy(client[model], { get(delegate, member) {
        if (member === method) return (...args) => intercept(() => delegate[method](...args));
        const value = Reflect.get(delegate, member); return typeof value === "function" ? value.bind(delegate) : value;
      } });
      const value = Reflect.get(client, property); return typeof value === "function" ? value.bind(client) : value;
    } })), options);
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
}
async function assertUnpaid(db, shopperId) {
  const shopper = await db.rewardShopper.findUnique({ where: { id: shopperId }, include: {
    membership: true, credential: true, sessions: true, billingBinding: true, claims: true, savedVouchers: true
  } });
  assert.equal(shopper.status, "DISABLED"); assert.equal(shopper.authVersion, 1);
  for (const key of ["membership", "credential", "billingBinding"]) assert.equal(shopper[key], null);
  for (const key of ["sessions", "claims", "savedVouchers"]) assert.deepEqual(shopper[key], []);
}

// Only this injected synthetic environment can accept an invitation. The
// database runner, setup service and external webhook remain closed.
function checkoutWindow(env, organisationId) {
  return { ...pilotWindowFixture(), ...env, RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true", RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED: "true", RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: JSON.stringify([organisationId]) };
}

test("PostgreSQL16 unpaid shopper preparation is isolated, atomic and inert with Rewards closed", {
  skip: !requested && "Requires an explicitly owned local cluster or the dedicated unpaid-shopper PostgreSQL16 CI service."
}, async t => {
  assert.match(process.version, /^v20\./);
  const { db } = await openUnpaidShopperDatabase(process.env);
  try {
    const { SELF_SERVICE_REGISTRATION_ENABLED } = await import("../lib/registration-availability.mjs");
    assert.equal(SELF_SERVICE_REGISTRATION_ENABLED, false);
    const f = await fixture(db); f.env = stripeEnv(f.env); f.providerCalls = [];
    const first = f.targets[0], second = f.targets[1];
    // The existing manually admitted pilot must never be repurposed as unpaid.
    const manual = await db.rewardShopperMembership.create({ data: { shopperId: first.shopperId,
      status: "ACTIVE", source: "MANUAL_INTERNAL", startsAt: BEFORE, expiresAt: new Date(+NOW + 3_600_000), version: 3 } });
    await db.rewardShopper.update({ where: { id: first.shopperId }, data: { status: "ACTIVE" } });
    const manualShopperBefore = await db.rewardShopper.findUnique({ where: { id: first.shopperId }, include: { setup: true, membership: true } });
    const service = await api(db, f);
    const input = (suffix, patch = {}) => ({ organisationId: first.organisationId, displayName: "Synthetic unpaid shopper",
      email: `${f.prefix}-${suffix}@example.invalid`, customerId: `cus_${suffix.replaceAll("-", "")}`, confirmCreate: true, ...patch });
    let prepared, invite;
    await t.test("closed inspection works without Stripe configuration and never contacts the provider", async () => {
      const before = await snapshot(db), count = f.providerCalls.length;
      const result = await (await api(db, f, { config: null, env: { ...f.env,
        RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: undefined } })).inspect({ organisationId: first.organisationId });
      assert.equal(result.ok, true, result.code); assert.equal(result.configurationReady, false);
      assert.equal(result.rewardsEnabled, false); assert.deepEqual(result.shoppers, []);
      assert.equal(f.providerCalls.length, count); assert.deepEqual(await snapshot(db), before);
    });
    await t.test("preparation creates only the disabled identity, provenance, immutable binding and scrubbed audit", async () => {
      const before = await snapshot(db); prepared = await service.prepare(input("prepared"));
      assert.equal(prepared.ok, true, prepared.code); await assertUnpaid(db, prepared.shopper.id);
      const setup = await db.rewardShopperSetup.findUnique({ where: { shopperId: prepared.shopper.id } });
      const binding = await db.rewardShopperStripeCustomerBinding.findUnique({ where: { shopperId: prepared.shopper.id } });
      assert.equal(setup.organisationId, first.organisationId); assert.equal(setup.emailCanonical, input("prepared").email);
      assert.equal(binding.customerId, "cus_prepared"); assert.equal(binding.accountId, CONFIG.accountId);
      assert.equal(binding.createdByUserId, f.admin.id);
      assert.equal(await db.rewardShopperInvitation.count({ where: { shopperId: prepared.shopper.id } }), 0);
      const audits = await db.auditLog.findMany({ where: { entityId: prepared.shopper.id } });
      assert.ok(audits.length >= 1); assert.doesNotMatch(JSON.stringify(audits), /@example\.invalid|sk_test_|tokenHash|passwordHash/);
      const enrollment = await db.rewardPilotShopperEnrollment.findUnique({ where: { shopperId: prepared.shopper.id } });
      if (enrollment) assert.equal(enrollment.organisationId, first.organisationId);
      assert.deepEqual(await snapshot(db, { RewardShopper: [prepared.shopper.id], RewardShopperSetup: [prepared.shopper.id],
        RewardPilotShopperEnrollment: [prepared.shopper.id], RewardShopperStripeCustomerBinding: [binding.id], AuditLog: audits.map(row => row.id) }), before,
      "Preparation changed unrelated or access-bearing rows.");
      const inspected = await service.inspect({ organisationId: first.organisationId });
      assert.equal(inspected.ok, true, inspected.code); assert.equal(inspected.shoppers.length, 1);
      assert.equal(inspected.shoppers[0].invitationStatus, "NONE"); assert.equal(inspected.shoppers[0].membershipPresent, false);
    });
    await t.test("repeat submission, customer collision and existing manual membership cannot be adopted", async () => {
      await noChange(db, () => service.prepare(input("prepared")), "EMAIL_EXISTS");
      await noChange(db, () => service.prepare(input("customer-collision", { customerId: "cus_prepared" })), "CONFLICT");
      await noChange(db, () => service.prepare(input("manual-adoption", { email: `${f.prefix}-assigned-shopper@example.invalid` })), "EMAIL_EXISTS");
      assert.deepEqual(await db.rewardShopperMembership.findUnique({ where: { id: manual.id } }), manual);
    });
    await t.test("unprivileged, revoked and wrong-workspace requests make no writes", async () => {
      await noChange(db, () => api(db, f, { loadSession: async () => null }).then(s => s.prepare(input("no-session"))), "AUTH_REQUIRED");
      await db.user.update({ where: { id: f.admin.id }, data: { role: "OWNER" } });
      await noChange(db, () => service.prepare(input("owner-denied")), "FORBIDDEN");
      await db.user.update({ where: { id: f.admin.id }, data: { role: "SUPER_ADMIN" } });
      await db.session.update({ where: { id: f.session.id }, data: { revokedAt: NOW } });
      await noChange(db, () => service.prepare(input("revoked-denied")), "AUTH_REQUIRED");
      await db.session.update({ where: { id: f.session.id }, data: { revokedAt: null } });
      await noChange(db, () => service.issueInvitation({ organisationId: second.organisationId, shopperId: prepared.shopper.id, confirmIssue: true }));
      const other = await service.inspect({ organisationId: second.organisationId });
      assert.equal(other.ok, true, other.code); assert.deepEqual(other.shoppers, []);
    });
    await t.test("parallel requests cannot bind one sandbox customer to two shops or leave an orphan identity", async () => {
      const count = await db.rewardShopper.count();
      const values = [input("race-first", { customerId: "cus_uniqueRace" }),
        input("race-second", { customerId: "cus_uniqueRace", organisationId: second.organisationId })];
      const results = await Promise.all(values.map(value => service.prepare(value)));
      assert.equal(results.filter(result => result.ok).length, 1);
      assert.equal(results.find(result => !result.ok).code, "CONFLICT");
      assert.equal(await db.rewardShopper.count(), count + 1);
      assert.equal(await db.rewardShopperStripeCustomerBinding.count({ where: { accountId: CONFIG.accountId, customerId: "cus_uniqueRace" } }), 1);
      const rejectedInput = values[results.findIndex(result => !result.ok)];
      assert.equal(await db.rewardShopperSetup.findUnique({ where: { emailCanonical: rejectedInput.email } }), null);
    });
    await t.test("authority lost during provider inspection is rechecked before writes", async () => {
      const { createUnpaidShopperStripePreparationProvider } = await import("../lib/retail-rewards/unpaid-shopper-stripe-preparation-provider.mjs");
      const provider = createUnpaidShopperStripePreparationProvider({ env: f.env, config: CONFIG, clock: () => NOW, fetchImpl: stripeFetch() });
      let afterRevocation;
      const revoked = await api(db, f, { provider: { inspectCustomer: async values => {
        const result = await provider.inspectCustomer(values);
        await db.session.update({ where: { id: f.session.id }, data: { revokedAt: NOW } });
        afterRevocation = await snapshot(db); return result;
      } } });
      const result = await revoked.prepare(input("revoked-provider")); assert.equal(result.code, "AUTH_REQUIRED");
      assert.deepEqual(await snapshot(db), afterRevocation);
      await db.session.update({ where: { id: f.session.id }, data: { revokedAt: null } });
    });
    await t.test("database failure and feature authority loss roll back every preparation write", async () => {
      const brokenDb = interceptedTransaction(db, "rewardShopperStripeCustomerBinding", "create", async () => { throw new Error("Synthetic binding write failure."); });
      await noChange(db, () => api(brokenDb, f).then(s => s.prepare(input("atomic-failure"))), "UNAVAILABLE");
      const flipDb = interceptedTransaction(db, "rewardShopperStripeCustomerBinding", "create", async invoke => {
        const row = await invoke(); f.env.RUVANAS_RETAIL_REWARDS_ENABLED = "true"; return row;
      });
      try { await noChange(db, () => api(flipDb, f).then(s => s.prepare(input("authority-loss"))), "PREPARATION_UNAVAILABLE"); }
      finally { f.env.RUVANAS_RETAIL_REWARDS_ENABLED = "false"; }
    });
    await t.test("closed invitation adds a bounded token and enrollment without granting manual membership", async () => {
      const before = await snapshot(db); invite = await service.issueInvitation({ organisationId: first.organisationId, shopperId: prepared.shopper.id, confirmIssue: true });
      assert.equal(invite.ok, true, invite.code); assert.equal(invite.checkoutOnly, true);
      assert.match(invite.invitationToken, /^[a-f0-9]{64}$/); assert.equal(Date.parse(invite.invitationExpiresAt) - +NOW, 30 * 60_000);
      await assertUnpaid(db, prepared.shopper.id);
      const invitation = await db.rewardShopperInvitation.findUnique({ where: { shopperId: prepared.shopper.id } });
      assert.notEqual(invitation.tokenHash, invite.invitationToken); assert.equal(invitation.acceptedAt, null);
      const enrollment = await db.rewardPilotShopperEnrollment.findUnique({ where: { shopperId: prepared.shopper.id } });
      assert.equal(enrollment.organisationId, first.organisationId);
      const auditIds = (await db.auditLog.findMany({ where: { entityId: prepared.shopper.id }, select: { id: true } })).map(row => row.id);
      const after = await snapshot(db, { RewardShopperInvitation: [invitation.id], RewardPilotShopperEnrollment: [prepared.shopper.id], AuditLog: auditIds });
      // Earlier preparation audits remain excluded from both comparisons.
      assert.equal(after.RewardShopperMembership.digest, before.RewardShopperMembership.digest);
      for (const name of ["User", "Session", "PrivatePreviewAccess", "RewardShopperCredential", "RewardShopperSession", "RewardShopperMembership", "Subscription", "RewardEntitlementGrant"])
        assert.deepEqual(after[name], before[name], `${name} changed while issuing an unpaid invitation.`);
      const { createShopperAuthService } = await import("../lib/retail-rewards/shopper-auth-service.mjs");
      await noChange(db, () => createShopperAuthService({ db, env: f.env, clock: () => NOW }).acceptInvite({ token: invite.invitationToken, password: PASSWORD }), "FEATURE_DISABLED");
    });
    await t.test("only an explicitly enabled synthetic rehearsal admits the new shopper to Checkout, never coupons", async () => {
      const enabled = checkoutWindow(f.env, first.organisationId);
      const { createShopperAuthService } = await import("../lib/retail-rewards/shopper-auth-service.mjs");
      const { createShopperCheckoutAccess } = await import("../lib/retail-rewards/shopper-checkout-admission.mjs");
      const { requireRewardShopperAccess } = await import("../lib/retail-rewards/shopper-access.mjs");
      const accepted = await createShopperAuthService({ db, env: enabled, clock: () => NOW }).acceptInvite({ token: invite.invitationToken, password: PASSWORD });
      assert.equal(accepted.ok, true, accepted.code); assert.equal(accepted.checkoutOnly, true);
      const billing = await createShopperCheckoutAccess({ db, env: enabled, shopperToken: accepted.rawSessionToken, clock: () => NOW }).loadShopper();
      assert.equal(billing.ok, true, billing.code); assert.equal(billing.scope, "STRIPE_TEST_CHECKOUT");
      assert.equal((await requireRewardShopperAccess({ db, env: enabled, token: accepted.rawSessionToken, clock: () => NOW })).code, "FORBIDDEN");
      assert.equal(await db.rewardShopperMembership.findUnique({ where: { shopperId: prepared.shopper.id } }), null);
      assert.equal((await createShopperCheckoutAccess({ db, env: { ...enabled,
        RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: JSON.stringify([second.organisationId]) }, shopperToken: accepted.rawSessionToken, clock: () => NOW }).loadShopper()).ok, false);
      await noChange(db, () => service.issueInvitation({ organisationId: first.organisationId, shopperId: prepared.shopper.id, confirmIssue: true }), "INVITATION_UNAVAILABLE");
      assert.equal(process.env.RUVANAS_RETAIL_REWARDS_ENABLED, "false");
    });
    await t.test("an independent free shop can prepare its first two unpaid applicants without a Retail trial", async () => {
      const { createFreeMerchantSetupService } = await import("../lib/retail-rewards/free-merchant-setup-service.mjs");
      const setup = createFreeMerchantSetupService({ db, env: f.env, loadSession: f.loadSession, clock: () => NOW, hashPassword: async () => HASH });
      const created = await setup.run({ operation: "create", name: `Independent free shop ${f.prefix}`, ownerName: "Independent owner",
        ownerEmail: `${f.prefix}-independent-owner@example.invalid`, password: PASSWORD, confirmCreate: true,
        locationName: "Independent shop", timezone: "Europe/Malta", city: "Hamrun", countryCode: "MT" });
      assert.equal(created.ok, true, created.code);
      const { organisationId } = created.merchant, where = { organisationId };
      const transition = async (expectedVersion, status) => {
        const result = await setup.run({ operation: "transition", organisationId, expectedVersion, status, confirm: true });
        assert.equal(result.ok, true, result.code);
        assert.equal(result.merchant.status, status);
      };
      const config = { ...CONFIG, yearly: { priceId: "price_UnpaidAnnual", unitAmountMinor: 15000 } };
      const env = { ...f.env, RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: JSON.stringify([organisationId]),
        RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID: config.yearly.priceId,
        RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR: "15000",
        RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false", RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false" };
      const free = await api(db, f, { env, config });
      const monthly = input("free-monthly", where), yearly = input("free-yearly", where);
      const initialCalls = f.providerCalls.length;
      await noChange(db, () => free.prepare(monthly), "PREPARATION_UNAVAILABLE");
      await transition(1, "ACTIVE");
      await noChange(db, () => service.prepare(monthly), "PREPARATION_UNAVAILABLE"); // outside the private list
      assert.equal(f.providerCalls.length, initialCalls);
      assert.equal(await db.subscription.count({ where }), 0);
      assert.equal(await db.rewardEntitlementGrant.count({ where }), 0);
      assert.equal(await db.rewardShopperSetup.count({ where }), 0);
      const empty = await free.inspect(where);
      assert.equal(empty.ok, true, empty.code); assert.equal(empty.configurationReady, true);
      assert.equal(empty.freeMerchant, true); assert.equal(empty.rewardsEnabled, false);
      assert.deepEqual(empty.shoppers, []);
      const before = await snapshot(db), issued = [], bindingIds = [], invitationIds = [], auditIds = [];
      for (const applicant of [monthly, yearly]) {
        const saved = await free.prepare(applicant);
        assert.equal(saved.ok, true, saved.code);
        assert.equal(saved.binding.customerId, applicant.customerId);
        const shopperId = saved.shopper.id;
        await assertUnpaid(db, shopperId);
        const issuedInvite = await free.issueInvitation({ organisationId, shopperId, confirmIssue: true });
        assert.equal(issuedInvite.ok, true, issuedInvite.code); assert.equal(issuedInvite.checkoutOnly, true);
        const enrollment = await db.rewardPilotShopperEnrollment.findUnique({ where: { shopperId } });
        assert.equal(enrollment.organisationId, organisationId);
        const invitation = await db.rewardShopperInvitation.findUnique({ where: { shopperId } });
        const audits = await db.auditLog.findMany({ where: { organisationId, entityType: "RewardShopper", entityId: shopperId } });
        assert.deepEqual(audits.map(row => row.action).sort(),
          ["DORMANT_SHOPPER_PREPARED", "STRIPE_UNPAID_INVITATION_ISSUED", "STRIPE_UNPAID_SHOPPER_PREPARED"]);
        assert.ok(audits.every(row => row.actorUserId === f.admin.id));
        bindingIds.push(saved.binding.id); invitationIds.push(invitation.id); auditIds.push(...audits.map(row => row.id));
        await assertUnpaid(db, shopperId);
        issued.push(issuedInvite);
      }
      const pending = await free.inspect(where);
      assert.equal(pending.ok, true, pending.code); assert.equal(pending.shoppers.length, 2);
      assert.deepEqual(pending.shoppers.map(row => row.customerId).sort(), [monthly.customerId, yearly.customerId]);
      assert.ok(pending.shoppers.every(row => row.status === "DISABLED" && row.invitationStatus === "PENDING" && !row.membershipPresent));
      for (const price of [config, config.yearly]) assert.ok(f.providerCalls.slice(initialCalls).includes(`/v1/prices/${price.priceId}`));
      const shopperIds = issued.map(row => row.shopperId);
      assert.deepEqual(await snapshot(db, { RewardShopper: shopperIds, RewardShopperSetup: shopperIds,
        RewardShopperStripeCustomerBinding: bindingIds, RewardShopperInvitation: invitationIds,
        RewardPilotShopperEnrollment: shopperIds, AuditLog: auditIds }), before,
      "Free shop preparation changed unrelated records or prior audit history.");

      const { createShopperAuthService } = await import("../lib/retail-rewards/shopper-auth-service.mjs");
      const { createShopperCheckoutAccess } = await import("../lib/retail-rewards/shopper-checkout-admission.mjs");
      const { requireRewardShopperAccess } = await import("../lib/retail-rewards/shopper-access.mjs");
      const enabled = checkoutWindow(env, organisationId);
      const accepted = await createShopperAuthService({ db, env: enabled, clock: () => NOW })
        .acceptInvite({ token: issued[0].invitationToken, password: PASSWORD, displayName: "J" });
      assert.equal(accepted.ok, true, accepted.code); assert.equal(accepted.checkoutOnly, true);
      const refreshed = await free.inspect(where);
      assert.equal(refreshed.ok, true, refreshed.code);
      assert.equal(refreshed.shoppers.length, 2);
      assert.equal(refreshed.shoppers.find(row => row.shopperId === issued[0].shopperId).displayName, "J");
      assert.equal(refreshed.shoppers.find(row => row.shopperId === issued[1].shopperId).invitationStatus, "PENDING");
      const access = { db, env: enabled, clock: () => NOW };
      const billing = await createShopperCheckoutAccess({ ...access, shopperToken: accepted.rawSessionToken }).loadShopper();
      assert.equal(billing.ok, true, billing.code); assert.equal(billing.scope, "STRIPE_TEST_CHECKOUT");
      assert.equal((await requireRewardShopperAccess({ ...access, token: accepted.rawSessionToken })).code, "FORBIDDEN");
      await assertUnpaid(db, issued[1].shopperId);
      assert.equal(await db.subscription.count({ where }), 0);
      assert.equal(await db.rewardEntitlementGrant.count({ where }), 0);
      assert.equal(await db.rewardShopperMembership.count({ where: { shopperId: { in: shopperIds } } }), 0);

      // Revoke approval during the provider read. A stale invitation must never replace a valid pending one.
      const { createUnpaidShopperStripePreparationProvider } = await import("../lib/retail-rewards/unpaid-shopper-stripe-preparation-provider.mjs");
      const provider = createUnpaidShopperStripePreparationProvider({ env, config, clock: () => NOW, fetchImpl: stripeFetch([], config.yearly) });
      let suspended;
      const interrupted = await api(db, f, { env, config, provider: { inspectCustomer: async values => {
        const evidence = await provider.inspectCustomer(values);
        await transition(2, "SUSPENDED");
        suspended = await snapshot(db);
        return evidence;
      } } });
      const reissue = { organisationId, shopperId: issued[1].shopperId, confirmIssue: true };
      const stale = await interrupted.issueInvitation(reissue);
      assert.ok(suspended); assert.equal(stale.ok, false);
      assert.deepEqual(await snapshot(db), suspended);
      await noChange(db, () => free.issueInvitation(reissue), "PREPARATION_UNAVAILABLE");
      await noChange(db, () => free.prepare(input("free-suspended", where)), "PREPARATION_UNAVAILABLE");
      assert.equal(process.env.RUVANAS_RETAIL_REWARDS_ENABLED, "false");
    });
    await t.test("manual pilot renewal preserves a pending unpaid applicant and rejects changed or accepted collateral", async () => {
      const g = await fixture(db); g.env = stripeEnv(g.env); g.providerCalls = [];
      const target = g.targets[0], shopperId = target.shopperId, organisationId = target.organisationId;
      const oldEnd = new Date(+NOW + 3_600_000), renewalAt = new Date(+NOW + 5_400_000), newEnd = new Date(+renewalAt + 3_600_000);
      await db.session.update({ where: { id: g.session.id }, data: { expiresAt: new Date(+NOW + 14_400_000), lastSeenAt: renewalAt } });
      await db.subscription.update({ where: { organisationId }, data: { currentPeriodEnd: new Date(+NOW + 86_400_000) } });
      await db.rewardProgram.update({ where: { organisationId }, data: { networkOptIn: true } });
      await db.rewardEntitlementGrant.update({ where: { organisationId }, data: { expiresAt: oldEnd } });
      const member = await db.rewardShopperMembership.create({ data: { shopperId, status: "ACTIVE", source: "MANUAL_INTERNAL",
        startsAt: NOW, expiresAt: oldEnd, version: 1 } });
      await db.rewardPilotShopperEnrollment.create({ data: { shopperId, organisationId, createdByUserId: g.admin.id, createdAt: NOW } });
      await db.rewardShopperInvitation.create({ data: { shopperId, emailCanonical: `${g.prefix}-assigned-shopper@example.invalid`,
        tokenHash: randomBytes(32).toString("hex"), authVersion: 1, createdAt: NOW, expiresAt: oldEnd,
        revokedAt: new Date(+NOW + 1_800_000), acceptedAt: null } });
      const oldAudit = await db.rewardPilotAuditEvent.create({ data: { organisationId, actorUserId: g.admin.id, action: "SHOPPER_INVITED",
        targetType: "SHOPPER", targetId: shopperId, metadataJson: { status: "INVITED", expiresAt: oldEnd.toISOString() }, createdAt: NOW } });
      const prep = await api(db, g, { clock: () => renewalAt });
      const newShopper = await prep.prepare({ organisationId, email: `${g.prefix}-new-unpaid@example.invalid`, displayName: "Synthetic renewal companion",
        customerId: "cus_renewalCompanion", confirmCreate: true });
      assert.equal(newShopper.ok, true, newShopper.code);
      let invitation = await prep.issueInvitation({ organisationId, shopperId: newShopper.shopper.id, confirmIssue: true });
      assert.equal(invitation.ok, true, invitation.code);
      const enabled = checkoutWindow(g.env, organisationId);
      const { createRewardPilotAdminService } = await import("../lib/retail-rewards/pilot-admin-service.mjs");
      const pilot = createRewardPilotAdminService({ db, env: enabled, clock: () => renewalAt, loadContext: async client => {
        const session = await client.session.findUnique({ where: { id: g.session.id }, include: sessionInclude });
        return { session, user: session?.user };
      } });
      const ids = { organisationId, shopperId }, beforeReview = await snapshot(db);
      const review = await pilot.renewalReview(ids); assert.equal(review.ok, true, review.code);
      assert.deepEqual(await snapshot(db), beforeReview, "Renewal review changed stored data.");
      const stale = { ...ids, expectedState: review.expectedState, expiresAt: newEnd.toISOString(), requestId: randomUUID(), confirm: true };
      invitation = await prep.issueInvitation({ organisationId, shopperId: newShopper.shopper.id, confirmIssue: true });
      assert.equal(invitation.ok, true, invitation.code);
      await noChange(db, () => pilot.renew(stale), "CONFLICT");
      const fresh = await pilot.renewalReview(ids); assert.equal(fresh.ok, true, fresh.code);
      const collateral = () => db.rewardShopper.findUnique({ where: { id: newShopper.shopper.id }, include: {
        setup: true, pilotEnrollment: true, invitation: true, stripeCustomerBinding: true, membership: true, credential: true, sessions: true
      } });
      const unchanged = await collateral(), before = await snapshot(db);
      const renewed = await pilot.renew({ ...stale, expectedState: fresh.expectedState, requestId: randomUUID() });
      assert.equal(renewed.ok, true, renewed.code); assert.equal(renewed.membershipVersion, 2);
      assert.deepEqual(await collateral(), unchanged, "Manual renewal altered the pending unpaid applicant.");
      assert.deepEqual(await db.rewardPilotAuditEvent.findUnique({ where: { id: oldAudit.id } }), oldAudit, "Renewal rewrote historical audit evidence.");
      const after = await snapshot(db), permitted = new Set(["RewardShopperMembership", "RewardEntitlementGrant", "RewardPilotAuditEvent"]);
      for (const [table, state] of Object.entries(before)) if (!permitted.has(table)) assert.deepEqual(after[table], state, `${table} was unexpectedly changed by renewal.`);
      assert.equal((await db.rewardShopperMembership.findUnique({ where: { id: member.id } })).expiresAt.getTime(), +newEnd);
      const { createShopperAuthService } = await import("../lib/retail-rewards/shopper-auth-service.mjs");
      const accepted = await createShopperAuthService({ db, env: enabled, clock: () => renewalAt }).acceptInvite({ token: invitation.invitationToken, password: PASSWORD });
      assert.equal(accepted.ok, true, accepted.code); assert.equal(accepted.checkoutOnly, true);
      await noChange(db, () => pilot.renewalReview(ids), "INVITATION_UNAVAILABLE");
      assert.equal(process.env.RUVANAS_RETAIL_REWARDS_ENABLED, "false");
    });
    assert.deepEqual(await db.rewardShopper.findUnique({ where: { id: first.shopperId }, include: { setup: true, membership: true } }), manualShopperBefore);
    assert.ok(f.providerCalls.length > 0);
  } finally { await db.$disconnect(); }
});
