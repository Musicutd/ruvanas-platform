import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflow = (await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")).replaceAll("\r\n", "\n");
const job = workflow.split(/(?=^  [a-z][a-z0-9-]*:\n)/m).find(section => section.startsWith("  rewards-free-shopper-renewal-database:\n"));
const suite = "tests/retail-rewards-free-shopper-renewal-database.test.mjs";
const url = "postgresql://free_shopper_renewal_ci:free_shopper_renewal_ci@127.0.0.1:5432/ruvanas_free_shopper_renewal_ci?schema=public&connection_limit=6&pool_timeout=10";

test("free shopper renewal CI owns a dedicated PostgreSQL 16 service with closed access gates", () => {
  assert.ok(job, "The dedicated renewal database job must exist.");
  assert.match(job, /^    runs-on: ubuntu-24\.04$/m);
  assert.match(job, /^        image: postgres:16$/m);
  for (const [name, value] of Object.entries({ POSTGRES_USER: "free_shopper_renewal_ci", POSTGRES_PASSWORD: "free_shopper_renewal_ci",
    POSTGRES_DB: "ruvanas_free_shopper_renewal_ci", PGDATA: "/var/lib/postgresql/data/free-shopper-renewal-ci" })) {
    assert.ok(job.includes(`          ${name}: ${value}\n`), name);
  }
  for (const name of ["DATABASE_URL", "RUVANAS_REWARDS_DATABASE_URL"]) assert.ok(job.includes(`      ${name}: ${url}\n`), name);
  for (const name of ["RUN_DATABASE_TESTS", "RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_CI_TEST"]) assert.ok(job.includes(`      ${name}: "1"\n`), name);
  for (const name of ["RUVANAS_RETAIL_REWARDS_ENABLED", "RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED",
    "RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED", "RUVANAS_PUBLIC_REGISTRATION_ENABLED"]) assert.ok(job.includes(`      ${name}: "false"\n`), name);
  assert.doesNotMatch(job, /RUVANAS_REWARDS_CI_TEST|RUVANAS_REWARDS_FREE_SHOPPER_RENEWAL_LOCAL_TEST|RUVANAS_REWARDS_CLUSTER_DIR|secrets\.|npm start|npm run build/);
});

test("free shopper renewal CI validates migrations then explicitly runs the guarded suite without masking failures", () => {
  assert.ok(job, "The dedicated renewal database job must exist.");
  assert.match(job, /^          node-version: 20$/m);
  const steps = ["npm ci --ignore-scripts", "npx prisma generate", "npx prisma migrate deploy", "npx prisma migrate status",
    `node --test --test-concurrency=1 ${suite}`];
  let previous = -1;
  for (const step of steps) {
    const position = job.indexOf(step);
    assert.ok(position > previous, `Required ordered CI step: ${step}`);
    previous = position;
  }
  assert.ok(job.includes("FREE_SHOPPER_RENEWAL_CI_POSTGRES_CONTAINER_ID: ${{ job.services.postgres.id }}"));
  assert.ok(job.includes("address=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' \"$FREE_SHOPPER_RENEWAL_CI_POSTGRES_CONTAINER_ID\")"));
  assert.ok(job.includes(`RUVANAS_FREE_SHOPPER_RENEWAL_CI_SERVER_ADDRESS="$address" node --test --test-concurrency=1 ${suite}`));
  assert.doesNotMatch(job, /continue-on-error|\|\|\s*true|^\s+if:/m);
});
