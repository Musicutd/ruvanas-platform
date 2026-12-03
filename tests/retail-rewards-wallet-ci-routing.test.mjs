import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { walletCiDatabaseTarget, verifyWalletCiDatabaseIdentity, WALLET_CI_URL } from "./fixtures/rewards-wallet-ci-target.mjs";
import { openSavedWalletDatabase } from "./fixtures/shopper-saved-wallet-database.mjs";
import { openStripeBillingDatabase } from "./fixtures/rewards-stripe-billing-database-target.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const ciEnv = () => ({ RUN_DATABASE_TESTS: "1", RUVANAS_REWARDS_CI_TEST: "1", DATABASE_URL: WALLET_CI_URL,
  RUVANAS_REWARDS_DATABASE_URL: WALLET_CI_URL, GITHUB_ACTIONS: "true", CI: "true", GITHUB_WORKFLOW: "CI",
  GITHUB_JOB: "rewards-wallet-database", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_OS: "Linux",
  GITHUB_REPOSITORY: "synthetic/repository", GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "1" });
const identity = { directory: "/var/lib/postgresql/data", database: "ruvanas_rewards_ci", role: "rewards_ci", host: "172.17.0.2", port: 5432, version: 160016 };

test("wallet CI target permits only the exact existing GitHub-hosted PostgreSQL16 job", async () => {
  assert.equal(walletCiDatabaseTarget(ciEnv(), { platform: "linux" }).mode, "CI");
  assert.doesNotThrow(() => verifyWalletCiDatabaseIdentity(identity));
  for (const patch of [{ RUN_DATABASE_TESTS: "0" }, { RUVANAS_REWARDS_CI_TEST: "true" },
    { RUVANAS_REWARDS_SAVED_WALLET_LOCAL_TEST: "1" }, { RUVANAS_REWARDS_SAVINGS_LOCAL_TEST: "1" },
    { RUVANAS_REWARDS_CLUSTER_DIR: "/tmp/unknown" }, { GITHUB_JOB: "validate" }, { GITHUB_JOB: "rewards-checkout-database" },
    { GITHUB_ACTIONS: undefined }, { CI: "false" }, { GITHUB_WORKFLOW: "Other workflow" },
    { RUNNER_ENVIRONMENT: "self-hosted" }, { RUNNER_OS: "Windows" }, { GITHUB_RUN_ID: "0" }, { GITHUB_RUN_ATTEMPT: "0" },
    { GITHUB_REPOSITORY: "invalid" }, { DATABASE_URL: WALLET_CI_URL.replace("127.0.0.1", "production.invalid") },
    { DATABASE_URL: undefined }, { RUVANAS_REWARDS_DATABASE_URL: WALLET_CI_URL + "?schema=public" },
    { DATABASE_URL: WALLET_CI_URL.replace("rewards_ci:rewards_ci", "postgres:password") }]) {
    let clients = 0;
    await assert.rejects(openSavedWalletDatabase({ ...ciEnv(), ...patch }, { platform: "linux", createClient: () => { clients++; } }));
    assert.equal(clients, 0, "Reject before constructing any database client");
  }
  assert.throws(() => walletCiDatabaseTarget(ciEnv(), { platform: "win32" }));
});

test("wallet CI verifies the connected database identity and disconnects on mismatch", async () => {
  let constructed = 0, disconnected = 0;
  const valid = await openSavedWalletDatabase(ciEnv(), { platform: "linux", createClient: url => {
    constructed++; assert.equal(url, WALLET_CI_URL);
    return { $queryRawUnsafe: async () => [identity], $disconnect: async () => { disconnected++; } };
  } });
  assert.equal(valid.target.mode, "CI"); assert.equal(constructed, 1); await valid.db.$disconnect();
  for (const patch of [{ directory: "/production" }, { database: "production" }, { role: "postgres" }, { port: 6543 }, { version: 150000 }, { version: 170000 }, { host: "" }]) {
    const before = disconnected;
    await assert.rejects(openSavedWalletDatabase(ciEnv(), { platform: "linux", createClient: () => ({
      $queryRawUnsafe: async () => [{ ...identity, ...patch }], $disconnect: async () => { disconnected++; }
    }) }));
    assert.equal(disconnected, before + 1);
  }
});

test("sandbox Checkout CI requires its explicit marker and the existing owned wallet service", async () => {
  const env = { ...ciEnv(), RUVANAS_STRIPE_BILLING_DATABASE_TEST: "1" };
  const valid = await openStripeBillingDatabase(env, { platform: "linux", createClient: url => {
    assert.equal(url, WALLET_CI_URL);
    return { $queryRawUnsafe: async () => [identity], $disconnect: async () => {} };
  } });
  assert.equal(valid.target.mode, "CI"); await valid.db.$disconnect();
  for (const patch of [{ RUVANAS_STRIPE_BILLING_DATABASE_TEST: undefined }, { RUVANAS_STRIPE_BILLING_DATABASE_TEST: "true" },
    { GITHUB_JOB: "rewards-checkout-database" }, { DATABASE_URL: "postgresql://production.invalid/database" },
    { RUVANAS_REWARDS_GENERATED_CLIENT: "/tmp/unowned/index.js" }, { RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST: "1" }]) {
    let constructed = 0;
    await assert.rejects(openStripeBillingDatabase({ ...env, ...patch }, { platform: "linux", createClient: () => { constructed++; } }));
    assert.equal(constructed, 0);
  }
});

test("CI selects payment, admission and membership PostgreSQL suites and fails closed before connection when ownership is absent", async () => {
  const env = {};
  for (const key of ["SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "PATH", "Path", "PATHEXT"]) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, { RUVANAS_REWARDS_CI_TEST: "1", RUVANAS_STRIPE_BILLING_DATABASE_TEST: "1", RUN_DATABASE_TESTS: "0", NO_COLOR: "1" });
  let run;
  try { await promisify(execFile)(process.execPath, ["--test", "--test-concurrency=1", "--test-name-pattern", "^PostgreSQL16", "tests/retail-rewards-saved-wallet-database.test.mjs", "tests/retail-rewards-savings-database.test.mjs", "tests/retail-rewards-shopper-payment-database.test.mjs", "tests/retail-rewards-shopper-stripe-database.test.mjs", "tests/retail-rewards-shopper-stripe-reconciliation-database.test.mjs", "tests/retail-rewards-shopper-stripe-billing-database.test.mjs", "tests/retail-rewards-shopper-checkout-admission-database.test.mjs", "tests/retail-rewards-shopper-stripe-membership-database.test.mjs", "tests/retail-rewards-boundaries-http-database.test.mjs"], { cwd: repo, env, windowsHide: true, timeout: 90000 }); }
  catch (error) { run = error; }
  assert.equal(run?.code, 1, "All ten actual DB cases across nine suites must be selected, not silently skipped");
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 saved wallet/);
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 shopper savings/);
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 shopper payment ledger/);
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 HTTP boundaries/);
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 Stripe integration/);
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 atomic Stripe history/);
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 durable Checkout/);
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 sandbox Checkout/);
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 invited unpaid shopper/);
  assert.match(run.stdout, /not ok \d+ - PostgreSQL16 Stripe membership lifecycle/);
  assert.match(run.stdout, /# fail 10/);
  assert.doesNotMatch(run.stdout, /# SKIP Requires the owned/);
});

test("existing wallet CI job runs usage, saved favourites, savings, payments, Stripe intake/reconciliation/Checkout then HTTP boundaries in one owned PostgreSQL service", () => {
  const yaml = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const job = yaml.split("  rewards-wallet-database:")[1]?.split(/\r?\n  [A-Za-z0-9_-]+:\r?\n/)[0];
  assert.ok(job);
  const files = [...job.matchAll(/run: node --test --test-concurrency=1 ([^\r\n]+)/g)].flatMap(match => match[1].trim().split(/\s+/));
  assert.deepEqual(files, ["tests/retail-rewards-wallet-usage-database.test.mjs", "tests/retail-rewards-saved-wallet-database.test.mjs", "tests/retail-rewards-savings-database.test.mjs", "tests/retail-rewards-shopper-payment-database.test.mjs", "tests/retail-rewards-shopper-stripe-database.test.mjs", "tests/retail-rewards-shopper-stripe-reconciliation-database.test.mjs", "tests/retail-rewards-shopper-stripe-billing-database.test.mjs", "tests/retail-rewards-shopper-checkout-admission-database.test.mjs", "tests/retail-rewards-shopper-stripe-membership-database.test.mjs", "tests/retail-rewards-boundaries-http-database.test.mjs"]);
  assert.equal((job.match(/image: postgres:16/g) || []).length, 1);
  assert.match(job, /RUN_DATABASE_TESTS: "1"/);
  assert.match(job, /RUVANAS_REWARDS_CI_TEST: "1"/);
  assert.match(job, /RUVANAS_STRIPE_BILLING_DATABASE_TEST: "1"/);
  assert.match(job, /RUVANAS_RETAIL_REWARDS_ENABLED: "false"/);
  assert.match(job, /RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "false"/);
});
