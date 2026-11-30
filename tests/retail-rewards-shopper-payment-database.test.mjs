import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createShopperPaymentLedgerService } from "../lib/retail-rewards/shopper-payment-ledger-service.mjs";
import { paymentHistoryDigest } from "../lib/retail-rewards/shopper-payment-ledger-contracts.mjs";
import { projectShopperSavings } from "../lib/retail-rewards/shopper-savings-contracts.mjs";
import { walletCiDatabaseTarget, verifyWalletCiDatabaseIdentity, WALLET_CI_URL } from "./fixtures/rewards-wallet-ci-target.mjs";

const requested = process.env.RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST !== undefined || process.env.RUVANAS_REWARDS_CI_TEST !== undefined;
const HISTORY = "2026-01-01T00:00:00.000Z", PAID = "2026-11-01T10:00:00.000Z";
const REFUNDED = "2026-11-02T10:00:00.000Z", THROUGH = "2026-11-29T15:00:00.000Z";
const ACTOR = "synthetic-super-admin", SESSION = "synthetic-operator-session";
const ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true" };
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// Permit only the new owned loopback cluster or the existing exact GitHub-hosted
// wallet job. Neither branch falls back to an arbitrary application database.
export function shopperPaymentDatabaseTarget(env, { realpath = realpathSync, platform = process.platform } = {}) {
  assert.equal(env.RUN_DATABASE_TESTS, "1");
  if (env.RUVANAS_REWARDS_CI_TEST !== undefined) {
    assert.equal(env.RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST, undefined);
    assert.equal(env.RUVANAS_REWARDS_GENERATED_CLIENT, undefined);
    return walletCiDatabaseTarget(env, { platform });
  }
  assert.equal(env.RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST, "1");
  assert.equal(env.RUVANAS_REWARDS_CI_TEST, undefined);
  const url = new URL(env.RUVANAS_REWARDS_DATABASE_URL);
  assert.equal(url.protocol, "postgresql:"); assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.username, "local_fixture"); assert.equal(url.password, ""); assert.equal(url.hash, "");
  assert.ok(Number(url.port) > 1024 && Number(url.port) <= 65535);
  assert.equal(url.pathname, "/rewards_shopper_payments_fixture");
  assert.equal(url.search, "?schema=public&connection_limit=6&pool_timeout=10");
  assert.equal(env.DATABASE_URL, url.href);
  const cluster = realpath(env.RUVANAS_REWARDS_CLUSTER_DIR);
  assert.ok(path.isAbsolute(cluster));
  assert.match(cluster.replaceAll("\\", "/"), /\/retail-rewards-shopper-(?:(?:payments-(?:local|release-review)|stripe-(?:local|reconciliation-local))-20261129|stripe-release-review-20261130)\/pg-[0-9]+-[a-f0-9]{6}\/cluster$/);
  const client = realpath(env.RUVANAS_REWARDS_GENERATED_CLIENT);
  assert.ok(samePath(client, path.join(path.dirname(cluster), "generated-client", "index.js")));
  return { mode: "LOCAL", url, cluster, client };
}

export async function openShopperPaymentDatabase(env, { createClient = async (url, client) => {
  const { PrismaClient } = client ? await import(pathToFileURL(client).href) : await import("@prisma/client");
  return new PrismaClient({ datasourceUrl: url });
}, ...options } = {}) {
  const target = shopperPaymentDatabaseTarget(env, options), db = await createClient(target.url.href, target.client);
  try {
    const rows = await db.$queryRawUnsafe("SELECT current_setting('data_directory') AS directory,current_database() AS database,current_user AS role,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('server_version_num')::integer AS version");
    assert.equal(rows.length, 1); const [identity] = rows;
    if (target.mode === "CI") verifyWalletCiDatabaseIdentity(identity);
    else {
      assert.equal(identity.database, "rewards_shopper_payments_fixture"); assert.equal(identity.role, "local_fixture");
      assert.equal(identity.host, "127.0.0.1"); assert.equal(identity.port, Number(target.url.port));
      assert.ok(identity.version >= 160000 && identity.version < 170000);
      assert.ok(samePath(identity.directory, target.cluster));
    }
    return { db, target };
  } catch (error) { await db.$disconnect(); throw error; }
}

test("shopper-payment database guard rejects unowned targets before opening a client", async () => {
  const cluster = path.resolve("output/retail-rewards-shopper-payments-local-20261129/pg-123-abcdef/cluster");
  const url = "postgresql://local_fixture@127.0.0.1:55432/rewards_shopper_payments_fixture?schema=public&connection_limit=6&pool_timeout=10";
  const env = { RUN_DATABASE_TESTS: "1", RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST: "1", DATABASE_URL: url,
    RUVANAS_REWARDS_DATABASE_URL: url, RUVANAS_REWARDS_CLUSTER_DIR: cluster,
    RUVANAS_REWARDS_GENERATED_CLIENT: path.join(path.dirname(cluster), "generated-client", "index.js") };
  assert.equal(shopperPaymentDatabaseTarget(env, { realpath: value => value }).url.hostname, "127.0.0.1");
  const reviewCluster = path.resolve("output/retail-rewards-shopper-payments-release-review-20261129/pg-123-abcdef/cluster");
  assert.equal(shopperPaymentDatabaseTarget({ ...env, RUVANAS_REWARDS_CLUSTER_DIR: reviewCluster,
    RUVANAS_REWARDS_GENERATED_CLIENT: path.join(path.dirname(reviewCluster), "generated-client", "index.js") },
  { realpath: value => value }).mode, "LOCAL");
  const stripeCluster = path.resolve("output/retail-rewards-shopper-stripe-local-20261129/pg-123-abcdef/cluster");
  assert.equal(shopperPaymentDatabaseTarget({ ...env, RUVANAS_REWARDS_CLUSTER_DIR: stripeCluster,
    RUVANAS_REWARDS_GENERATED_CLIENT: path.join(path.dirname(stripeCluster), "generated-client", "index.js") },
  { realpath: value => value }).mode, "LOCAL");
  const reconciliationCluster = path.resolve("output/retail-rewards-shopper-stripe-reconciliation-local-20261129/pg-123-abcdef/cluster");
  assert.equal(shopperPaymentDatabaseTarget({ ...env, RUVANAS_REWARDS_CLUSTER_DIR: reconciliationCluster,
    RUVANAS_REWARDS_GENERATED_CLIENT: path.join(path.dirname(reconciliationCluster), "generated-client", "index.js") },
  { realpath: value => value }).mode, "LOCAL");
  for (const patch of [{ RUN_DATABASE_TESTS: "0" }, { RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST: "true" },
    { RUVANAS_REWARDS_CI_TEST: "1" }, { DATABASE_URL: undefined }, { RUVANAS_REWARDS_CLUSTER_DIR: path.resolve("output/other/cluster") },
    { RUVANAS_REWARDS_GENERATED_CLIENT: path.resolve("node_modules/@prisma/client/index.js") },
    ...[url.replace("127.0.0.1", "localhost"), url.replace("127.0.0.1", "production.invalid"), url.replace("local_fixture@", "local_fixture:secret@"),
      url.replace("shopper_payments_fixture", "production"), `${url}&sslmode=require`].map(value => ({ DATABASE_URL: value, RUVANAS_REWARDS_DATABASE_URL: value }))]) {
    let opened = 0;
    await assert.rejects(openShopperPaymentDatabase({ ...env, ...patch }, { realpath: value => value, createClient: () => { opened++; } }));
    assert.equal(opened, 0);
  }
  let disconnected = 0;
  await assert.rejects(openShopperPaymentDatabase(env, { realpath: value => value, createClient: () => ({
    $queryRawUnsafe: async () => [{ directory: "/other", database: "production", role: "postgres", host: "127.0.0.1", port: 5432, version: 160000 }],
    $disconnect: async () => { disconnected++; }
  }) }));
  assert.equal(disconnected, 1);
});

test("shopper-payment CI target requires the exact disposable wallet job and verifies its connected identity", async () => {
  const env = { RUN_DATABASE_TESTS: "1", RUVANAS_REWARDS_CI_TEST: "1", DATABASE_URL: WALLET_CI_URL,
    RUVANAS_REWARDS_DATABASE_URL: WALLET_CI_URL, GITHUB_ACTIONS: "true", CI: "true", GITHUB_WORKFLOW: "CI",
    GITHUB_JOB: "rewards-wallet-database", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_OS: "Linux",
    GITHUB_REPOSITORY: "synthetic/repository", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1" };
  const identity = { directory: "/var/lib/postgresql/data", database: "ruvanas_rewards_ci", role: "rewards_ci",
    host: "172.17.0.2", port: 5432, version: 160016 };
  assert.equal(shopperPaymentDatabaseTarget(env, { platform: "linux" }).mode, "CI");
  assert.throws(() => shopperPaymentDatabaseTarget(env, { platform: "win32" }));
  for (const patch of [{ RUN_DATABASE_TESTS: "0" }, { RUVANAS_REWARDS_CI_TEST: "true" },
    { RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST: "1" }, { RUVANAS_REWARDS_CLUSTER_DIR: "/tmp/unknown" },
    { RUVANAS_REWARDS_GENERATED_CLIENT: "/tmp/unknown-client" }, { GITHUB_JOB: "validate" },
    { GITHUB_JOB: "rewards-checkout-database" }, { GITHUB_ACTIONS: undefined }, { RUNNER_ENVIRONMENT: "self-hosted" },
    { DATABASE_URL: WALLET_CI_URL.replace("127.0.0.1", "production.invalid") }, { RUVANAS_REWARDS_DATABASE_URL: undefined }]) {
    let opened = 0;
    await assert.rejects(openShopperPaymentDatabase({ ...env, ...patch }, { platform: "linux", createClient: () => { opened++; } }));
    assert.equal(opened, 0);
  }
  let disconnected = 0;
  const valid = await openShopperPaymentDatabase(env, { platform: "linux", createClient: (url, client) => {
    assert.equal(url, WALLET_CI_URL); assert.equal(client, undefined);
    return { $queryRawUnsafe: async () => [identity], $disconnect: async () => { disconnected++; } };
  } });
  assert.equal(valid.target.mode, "CI"); await valid.db.$disconnect();
  for (const patch of [{ directory: "/production" }, { database: "production" }, { role: "postgres" },
    { port: 6543 }, { version: 150000 }, { version: 170000 }, { host: "" }]) {
    const before = disconnected;
    await assert.rejects(openShopperPaymentDatabase(env, { platform: "linux", createClient: () => ({
      $queryRawUnsafe: async () => [{ ...identity, ...patch }], $disconnect: async () => { disconnected++; }
    }) }));
    assert.equal(disconnected, before + 1);
  }
});

function event(extra = {}) {
  return { externalEventId: `event-${randomUUID()}`, paymentRef: `payment-${randomUUID()}`, kind: "PAYMENT", currency: "EUR",
    amountMinor: 1500, settledAt: PAID, originalPaymentEventId: null, ...extra };
}
function service(db, shopper, extra = {}) {
  return createShopperPaymentLedgerService({ db, env: { ...ON }, clock: () => new Date(THROUGH),
    loadOperator: async () => ({ ok: true, userId: ACTOR, sessionId: SESSION, role: "SUPER_ADMIN" }),
    loadShopper: async () => ({ ok: true, shopperId: shopper.id, sessionId: `session-${shopper.id}`, membershipId: `membership-${shopper.id}` }), ...extra });
}
async function fixture(db) {
  const shopper = await db.rewardShopper.create({ data: { status: "ACTIVE", createdAt: new Date(HISTORY) } });
  const api = service(db, shopper), source = "SYNTHETIC", externalAccountRef = `account-${randomUUID()}`;
  const binding = await api.bind({ shopperId: shopper.id, source, externalAccountRef, historyStartsAt: HISTORY });
  assert.equal(binding.ok, true, JSON.stringify(binding));
  return { shopper, api, bindingId: binding.bindingId, source, externalAccountRef };
}
const manifest = (f, events, patch = {}) => ({ source: f.source, externalAccountRef: f.externalAccountRef,
  historyStartsAt: HISTORY, through: THROUGH, sourceEventCount: events.length, sourceDigest: paymentHistoryDigest(events), ...patch });
const reconcile = (f, events, patch = {}) => f.api.reconcile({ bindingId: f.bindingId, manifest: manifest(f, events, patch) });
async function append(f, value) {
  const result = await f.api.append({ bindingId: f.bindingId, event: value });
  assert.equal(result.ok, true, JSON.stringify(result)); return result;
}
async function digestUnrelated(db) {
  const excluded = ["RewardShopperBillingBinding", "RewardShopperPaymentEvent", "RewardShopperPaymentReconciliation", "RewardShopper"];
  const tables = await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
  const result = {};
  for (const { tablename } of tables) {
    if (excluded.includes(tablename)) continue;
    assert.match(tablename, /^[A-Za-z_][A-Za-z0-9_]*$/);
    const rows = await db.$queryRawUnsafe(`SELECT row_to_json(t)::text AS value FROM "${tablename}" t ORDER BY row_to_json(t)::text`);
    result[tablename] = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  }
  return result;
}

test("PostgreSQL16 shopper payment ledger, reconciliation and immutable history", {
  skip: !requested && "Requires the owned shopper-payments loopback or exact GitHub-hosted wallet PostgreSQL16 fixture."
}, async t => {
  const { db, target } = await openShopperPaymentDatabase(process.env);
  try {
    assert.equal(await db.rewardShopperBillingBinding.count(), 0, "Only a fresh fixture is permitted");
    // The LOCAL runner seeds before the additive migration. CI already applied
    // all migrations, so its labelled pre-test record proves preservation only.
    const legacy = target.mode === "LOCAL"
      ? await db.rewardShopper.findUnique({ where: { id: "legacy-shopper-before-payment-migration" } })
      : await db.rewardShopper.create({ data: { id: "ci-shopper-before-payment-tests", status: "DISABLED", createdAt: new Date(HISTORY) } });
    assert.ok(legacy, target.mode === "LOCAL" ? "Runner must seed before the additive migration" : "CI pre-test shopper must exist");
    const before = await digestUnrelated(db);

    await t.test("absent records are unknown while explicitly reconciled empty history is verified zero", async () => {
      const stranger = await db.rewardShopper.create({ data: { status: "ACTIVE", createdAt: new Date(HISTORY) } });
      assert.equal((await service(db, stranger).inspect({ through: THROUGH })).payments, null);
      const f = await fixture(db);
      assert.equal((await f.api.inspect({ through: THROUGH })).payments, null);
      assert.equal((await reconcile(f, [])).ok, true);
      const observed = await f.api.inspect({ through: THROUGH });
      assert.equal(observed.ok, true); assert.equal(observed.payments.status, "VERIFIED_COMPLETE");
      assert.deepEqual(observed.payments.events, []);
      const projected = projectShopperSavings({ shopperId: f.shopper.id, receipts: [{ id: "receipt-empty", shopperId: f.shopper.id,
        currency: "EUR", discountMinor: 2500, occurredAt: PAID, reversedAt: null }], checkedAt: THROUGH, payments: observed.payments });
      assert.equal(projected.currencies[0].subscriptionPaidMinor, 0);
      assert.equal(projected.currencies[0].netBenefitMinor, 2500);
    });

    await t.test("EUR15 payment and EUR25 coupon savings produce EUR10 net, with partial/full refunds appended", async () => {
      const f = await fixture(db), payment = event(); const paid = await append(f, payment);
      assert.equal((await reconcile(f, [payment])).ok, true);
      const project = async () => projectShopperSavings({ shopperId: f.shopper.id,
        receipts: [{ id: "receipt-savings", shopperId: f.shopper.id, currency: "EUR", discountMinor: 2500, occurredAt: PAID, reversedAt: null }],
        checkedAt: THROUGH, payments: (await f.api.inspect({ through: THROUGH })).payments });
      assert.equal((await project()).currencies[0].netBenefitMinor, 1000);
      const refund = event({ paymentRef: payment.paymentRef, kind: "REFUND", amountMinor: 500, settledAt: REFUNDED, originalPaymentEventId: paid.eventId });
      await append(f, refund);
      assert.equal((await f.api.inspect({ through: THROUGH })).payments, null, "New financial event invalidates prior coverage");
      assert.equal((await reconcile(f, [payment, refund])).ok, true);
      assert.equal((await project()).currencies[0].subscriptionPaidMinor, 1000);
      assert.equal((await project()).currencies[0].netBenefitMinor, 1500);
      const rest = event({ paymentRef: payment.paymentRef, kind: "REFUND", amountMinor: 1000, settledAt: REFUNDED, originalPaymentEventId: paid.eventId });
      await append(f, rest); assert.equal((await reconcile(f, [payment, refund, rest])).ok, true);
      assert.equal((await project()).currencies[0].subscriptionPaidMinor, 0);
      assert.equal((await project()).currencies[0].netBenefitMinor, 2500);
      assert.equal(await db.rewardShopperPaymentEvent.count({ where: { bindingId: f.bindingId } }), 3);
    });

    await t.test("exact replay is idempotent; reused event or payment identity with different content is rejected", async () => {
      const f = await fixture(db), payment = event(), first = await append(f, payment);
      const beforeBinding = await db.rewardShopperBillingBinding.findUnique({ where: { id: f.bindingId } });
      const again = await append(f, payment);
      assert.equal(again.eventId, first.eventId); assert.equal(again.replayed, true);
      assert.equal((await db.rewardShopperBillingBinding.findUnique({ where: { id: f.bindingId } })).ledgerVersion, beforeBinding.ledgerVersion);
      assert.equal((await f.api.append({ bindingId: f.bindingId, event: { ...payment, amountMinor: 2000 } })).ok, false);
      assert.equal((await f.api.append({ bindingId: f.bindingId, event: { ...payment, externalEventId: "different-event-same-payment" } })).ok, false);
      const firstMarker = await reconcile(f, [payment]), replayMarker = await reconcile(f, [payment]);
      assert.equal(firstMarker.ok, true); assert.equal(replayMarker.ok, true); assert.equal(replayMarker.reconciliationId, firstMarker.reconciliationId);
      assert.equal(await db.rewardShopperPaymentEvent.count({ where: { bindingId: f.bindingId } }), 1);
    });

    await t.test("source coverage, partial imports, changed snapshots and cutoff mismatches never become paid totals", async () => {
      const f = await fixture(db), first = event(), second = event(); await append(f, first);
      for (const patch of [{ sourceEventCount: 2 }, { sourceDigest: "0".repeat(64) }, { source: "OTHER" },
        { externalAccountRef: "other-account" }, { historyStartsAt: "2026-02-01T00:00:00.000Z" }, { through: "2027-01-01T00:00:00.000Z" }]) {
        assert.equal((await reconcile(f, [first], patch)).ok, false);
        assert.equal((await f.api.inspect({ through: THROUGH })).payments, null);
      }
      assert.equal((await reconcile(f, [first, second])).ok, false, "Source reports an event missing from ledger");
      assert.equal((await reconcile(f, [first])).ok, true);
      assert.equal((await f.api.inspect({ through: "2026-11-29T14:59:59.000Z" })).payments, null);
      await append(f, second); assert.equal((await reconcile(f, [first])).ok, false);
      assert.equal((await f.api.inspect({ through: THROUGH })).payments, null);
    });

    await t.test("another shopper cannot read this history and refund links cannot cross billing identities", async () => {
      const first = await fixture(db), other = await fixture(db), payment = event();
      const paid = await append(first, payment); await reconcile(first, [payment]);
      assert.equal((await other.api.inspect({ through: THROUGH })).payments, null);
      const foreign = event({ paymentRef: payment.paymentRef, kind: "REFUND", settledAt: REFUNDED, originalPaymentEventId: paid.eventId });
      assert.equal((await other.api.append({ bindingId: other.bindingId, event: foreign })).ok, false);
      await assert.rejects(db.rewardShopperPaymentEvent.create({ data: { id: `foreign-${randomUUID()}`, bindingId: first.bindingId,
        shopperId: other.shopper.id, ...event(), settledAt: new Date(PAID), payloadDigest: "a".repeat(64), recordedByUserId: ACTOR } }));
      assert.equal(await db.rewardShopperPaymentEvent.count({ where: { bindingId: other.bindingId } }), 0);
    });

    await t.test("concurrent refunds cannot exceed the original settled amount", async () => {
      const f = await fixture(db), payment = event({ amountMinor: 1000 }), paid = await append(f, payment);
      const attempts = [1, 2].map(() => event({ paymentRef: payment.paymentRef, kind: "REFUND", amountMinor: 700,
        settledAt: REFUNDED, originalPaymentEventId: paid.eventId }));
      const results = await Promise.all(attempts.map(value => f.api.append({ bindingId: f.bindingId, event: value })));
      assert.equal(results.filter(value => value.ok).length, 1);
      const refunds = await db.rewardShopperPaymentEvent.findMany({ where: { bindingId: f.bindingId, kind: "REFUND" } });
      assert.equal(refunds.reduce((sum, row) => sum + row.amountMinor, 0), 700);
      assert.equal((await db.rewardShopperBillingBinding.findUnique({ where: { id: f.bindingId } })).ledgerVersion, 2);
    });

    await t.test("SQL rejects wrong refund currency, chronology, amount and direct changes to immutable history", async () => {
      const f = await fixture(db), payment = event(), paid = await append(f, payment); await reconcile(f, [payment]);
      for (const change of [{ currency: "USD" }, { settledAt: new Date("2026-10-01T00:00:00.000Z") }, { amountMinor: 1501 }, { amountMinor: 0 }]) {
        await assert.rejects(db.rewardShopperPaymentEvent.create({ data: { id: `invalid-${randomUUID()}`, bindingId: f.bindingId,
          shopperId: f.shopper.id, ...event({ paymentRef: payment.paymentRef, kind: "REFUND", originalPaymentEventId: paid.eventId }),
          settledAt: new Date(REFUNDED), payloadDigest: "b".repeat(64), recordedByUserId: ACTOR, ...change } }));
      }
      for (const table of ["RewardShopperBillingBinding", "RewardShopperPaymentEvent", "RewardShopperPaymentReconciliation"]) {
        const field = table === "RewardShopperBillingBinding" ? "externalAccountRef" : table === "RewardShopperPaymentEvent" ? "paymentRef" : "sourceDigest";
        await assert.rejects(db.$executeRawUnsafe(`UPDATE "${table}" SET "${field}" = "${field}"`));
        await assert.rejects(db.$executeRawUnsafe(`DELETE FROM "${table}"`));
        await assert.rejects(db.$executeRawUnsafe(`TRUNCATE "${table}" CASCADE`));
      }
      await assert.rejects(db.rewardShopperBillingBinding.update({ where: { id: f.bindingId }, data: { ledgerVersion: { increment: 1 } } }));
      assert.equal(await db.rewardShopperPaymentEvent.count({ where: { bindingId: f.bindingId } }), 1);
      assert.equal((await f.api.inspect({ through: THROUGH })).payments.events.length, 1);
    });

    await t.test("feature and actor denial stop before money writes; shopper identity cannot be supplied by caller", async () => {
      const f = await fixture(db), beforeCount = await db.rewardShopperPaymentEvent.count();
      const off = service(db, f.shopper, { env: {} });
      assert.equal((await off.append({ bindingId: f.bindingId, event: event() })).code, "FEATURE_DISABLED");
      const viewer = service(db, f.shopper, { loadOperator: async () => ({ ok: true, userId: "viewer", sessionId: "viewer-session", role: "VIEWER" }) });
      assert.equal((await viewer.append({ bindingId: f.bindingId, event: event() })).ok, false);
      assert.equal((await f.api.inspect({ through: THROUGH, shopperId: "other" })).ok, false);
      assert.equal(await db.rewardShopperPaymentEvent.count(), beforeCount);
    });

    await t.test("provider reference punctuation survives binding and event storage without relaxing internal identity checks", async () => {
      const shopper = await db.rewardShopper.create({ data: { status: "ACTIVE", createdAt: new Date(HISTORY) } });
      const api = service(db, shopper);
      const binding = await api.bind({ shopperId: shopper.id, source: "SYNTHETIC", externalAccountRef: `account:${randomUUID()}`,
        historyStartsAt: HISTORY });
      assert.equal(binding.ok, true);
      const value = event({ externalEventId: "evt:one", paymentRef: "payment.one" });
      const result = await api.append({ bindingId: binding.bindingId, event: value });
      assert.equal(result.ok, true);
      const saved = await db.rewardShopperPaymentEvent.findUnique({ where: { id: result.eventId } });
      assert.equal(saved.externalEventId, "evt:one"); assert.equal(saved.paymentRef, "payment.one");
    });

    await t.test("a source account cannot be bound to a second shopper", async () => {
      const first = await fixture(db);
      const second = await db.rewardShopper.create({ data: { status: "ACTIVE", createdAt: new Date(HISTORY) } });
      const denied = await service(db, second).bind({ shopperId: second.id, source: first.source,
        externalAccountRef: first.externalAccountRef, historyStartsAt: HISTORY });
      assert.equal(denied.ok, false);
      assert.equal(await db.rewardShopperBillingBinding.count({ where: { shopperId: second.id } }), 0);
      assert.equal((await db.rewardShopperBillingBinding.findUnique({ where: { id: first.bindingId } })).shopperId, first.shopper.id);
    });

    await t.test("closure during final awaited authority check rolls back both event and trigger version", async () => {
      const f = await fixture(db), env = { ...ON };
      let calls = 0;
      const api = service(db, f.shopper, { env, loadOperator: async () => {
        calls++;
        if (calls === 3) env.RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED = "false";
        return { ok: true, userId: ACTOR, sessionId: SESSION, role: "SUPER_ADMIN" };
      } });
      const beforeBinding = await db.rewardShopperBillingBinding.findUnique({ where: { id: f.bindingId } });
      const result = await api.append({ bindingId: f.bindingId, event: event() });
      assert.equal(calls, 3); assert.equal(result.code, "FEATURE_DISABLED");
      assert.equal(await db.rewardShopperPaymentEvent.count({ where: { bindingId: f.bindingId } }), 0);
      assert.deepEqual(await db.rewardShopperBillingBinding.findUnique({ where: { id: f.bindingId } }), beforeBinding);
    });

    assert.deepEqual(await digestUnrelated(db), before, "Existing memberships, receipts, audit history, merchant billing and all audio tables remain unchanged");
    assert.deepEqual(await db.rewardShopper.findUnique({ where: { id: legacy.id } }), legacy,
      target.mode === "LOCAL" ? "Pre-migration shopper history preserved" : "CI pre-test shopper history preserved");
    const allEvents = await db.rewardShopperPaymentEvent.findMany({ select: { recordedByUserId: true } });
    assert.ok(allEvents.length > 0); assert.ok(allEvents.every(row => row.recordedByUserId === ACTOR));
  } finally { await db.$disconnect(); }
});
