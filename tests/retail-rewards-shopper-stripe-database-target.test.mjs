import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { stripeDatabaseTarget, openStripeDatabase } from "./fixtures/rewards-stripe-database-target.mjs";
import { WALLET_CI_URL } from "./fixtures/rewards-wallet-ci-target.mjs";

const ciEnv = () => ({ RUN_DATABASE_TESTS: "1", RUVANAS_REWARDS_CI_TEST: "1", DATABASE_URL: WALLET_CI_URL,
  RUVANAS_REWARDS_DATABASE_URL: WALLET_CI_URL, GITHUB_ACTIONS: "true", CI: "true", GITHUB_WORKFLOW: "CI",
  GITHUB_JOB: "rewards-wallet-database", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_OS: "Linux",
  GITHUB_REPOSITORY: "synthetic/repository", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1" });
const ciIdentity = { directory: "/var/lib/postgresql/data", database: "ruvanas_rewards_ci", role: "rewards_ci",
  host: "172.17.0.2", port: 5432, version: 160016 };
const localEnv = folder => {
  const cluster = path.resolve(`output/${folder}/pg-123-abcdef/cluster`);
  const url = "postgresql://local_fixture@127.0.0.1:55432/rewards_shopper_payments_fixture?schema=public&connection_limit=6&pool_timeout=10";
  return { RUN_DATABASE_TESTS: "1", RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST: "1", DATABASE_URL: url,
    RUVANAS_REWARDS_DATABASE_URL: url, RUVANAS_REWARDS_CLUSTER_DIR: cluster,
    RUVANAS_REWARDS_GENERATED_CLIENT: path.join(path.dirname(cluster), "generated-client", "index.js") };
};
const localOptions = { realpath: value => value };

test("Stripe database target permits only the exact owned local clusters or existing wallet CI job", async () => {
  for (const folder of ["retail-rewards-shopper-stripe-local-20261129", "retail-rewards-shopper-stripe-reconciliation-local-20261129",
    "retail-rewards-shopper-stripe-release-review-20261130"]) assert.equal(stripeDatabaseTarget(localEnv(folder), localOptions).mode, "LOCAL");
  assert.equal(stripeDatabaseTarget(ciEnv(), { platform: "linux" }).mode, "CI");
  assert.throws(() => stripeDatabaseTarget(ciEnv(), { platform: "win32" }));
  for (const patch of [{ RUN_DATABASE_TESTS: "0" }, { RUVANAS_REWARDS_CI_TEST: "true" },
    { RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST: "1" }, { RUVANAS_REWARDS_GENERATED_CLIENT: "/unknown" },
    { RUVANAS_REWARDS_CLUSTER_DIR: "/unknown" }, { GITHUB_ACTIONS: undefined }, { GITHUB_JOB: "validate" },
    { RUNNER_ENVIRONMENT: "self-hosted" }, { DATABASE_URL: WALLET_CI_URL.replace("127.0.0.1", "production.invalid") },
    { RUVANAS_REWARDS_DATABASE_URL: WALLET_CI_URL + "?schema=public" }]) {
    let clients = 0;
    await assert.rejects(openStripeDatabase({ ...ciEnv(), ...patch }, { platform: "linux", createClient: () => { clients++; } }));
    assert.equal(clients, 0);
  }
  const local = localEnv("retail-rewards-shopper-stripe-release-review-20261130");
  for (const patch of [{ RUN_DATABASE_TESTS: "0" }, { RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST: "true" },
    { RUVANAS_REWARDS_CLUSTER_DIR: path.resolve("output/other/pg-123-abcdef/cluster") },
    { RUVANAS_REWARDS_GENERATED_CLIENT: path.resolve("node_modules/@prisma/client/index.js") },
    ...[local.DATABASE_URL.replace("127.0.0.1", "production.invalid"), local.DATABASE_URL.replace("55432", "1"),
      local.DATABASE_URL.replace("local_fixture@", "local_fixture:password@"), local.DATABASE_URL + "&sslmode=require"]
      .map(value => ({ DATABASE_URL: value, RUVANAS_REWARDS_DATABASE_URL: value }))]) {
    let clients = 0;
    await assert.rejects(openStripeDatabase({ ...local, ...patch }, { ...localOptions, createClient: () => { clients++; } }));
    assert.equal(clients, 0);
  }
});

test("Stripe CI and local guards verify connected identity and repeat it inside transactions", async () => {
  let disconnected = 0;
  const opened = await openStripeDatabase(ciEnv(), { platform: "linux", createClient: () => ({
    $queryRawUnsafe: async () => [ciIdentity], $disconnect: async () => { disconnected++; }
  }) });
  assert.equal(opened.target.mode, "CI");
  const proof = await opened.verify(opened.db); assert.equal(proof.scope, "LOCAL_ISOLATED_TEST_DATABASE");
  for (const patch of [{ directory: "/production" }, { database: "production" }, { role: "postgres" }, { version: 150000 }, { port: 6543 }]) {
    const before = disconnected;
    await assert.rejects(openStripeDatabase(ciEnv(), { platform: "linux", createClient: () => ({
      $queryRawUnsafe: async () => [{ ...ciIdentity, ...patch }], $disconnect: async () => { disconnected++; }
    }) }));
    assert.equal(disconnected, before + 1);
    await assert.rejects(opened.verify({ $queryRawUnsafe: async () => [{ ...ciIdentity, ...patch }] }));
  }
  const env = localEnv("retail-rewards-shopper-stripe-release-review-20261130"), identity = {
    database: "rewards_shopper_payments_fixture", role: "local_fixture", host: "127.0.0.1", port: 55432,
    version: 160016, directory: env.RUVANAS_REWARDS_CLUSTER_DIR };
  const local = await openStripeDatabase(env, { ...localOptions, createClient: () => ({
    $queryRawUnsafe: async () => [identity], $disconnect: async () => { disconnected++; }
  }) });
  assert.equal(local.target.mode, "LOCAL"); assert.equal((await local.verify(local.db)).fixtureId, "fixture-one");
  await assert.rejects(local.verify({ $queryRawUnsafe: async () => [{ ...identity, directory: "/other" }] }));
  await opened.db.$disconnect(); await local.db.$disconnect();
});
