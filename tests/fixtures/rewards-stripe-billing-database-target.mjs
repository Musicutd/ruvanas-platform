import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { walletCiDatabaseTarget, verifyWalletCiDatabaseIdentity } from "./rewards-wallet-ci-target.mjs";

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export function stripeBillingDatabaseTarget(env, { realpath = realpathSync, platform = process.platform } = {}) {
  assert.equal(env.RUN_DATABASE_TESTS, "1");
  assert.equal(env.RUVANAS_STRIPE_BILLING_DATABASE_TEST, "1");
  if (env.RUVANAS_REWARDS_CI_TEST !== undefined) {
    assert.equal(env.RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST, undefined);
    assert.equal(env.RUVANAS_REWARDS_GENERATED_CLIENT, undefined);
    return walletCiDatabaseTarget(env, { platform });
  }
  assert.equal(env.RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST, "1");
  const url = new URL(env.RUVANAS_REWARDS_DATABASE_URL);
  assert.equal(url.protocol, "postgresql:"); assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.username, "local_fixture"); assert.equal(url.password, ""); assert.equal(url.hash, "");
  assert.ok(Number(url.port) > 1024 && Number(url.port) <= 65535);
  assert.equal(url.pathname, "/rewards_shopper_payments_fixture");
  assert.equal(url.search, "?schema=public&connection_limit=6&pool_timeout=10");
  assert.equal(env.DATABASE_URL, url.href);
  const cluster = realpath(env.RUVANAS_REWARDS_CLUSTER_DIR);
  assert.ok(path.isAbsolute(cluster));
  assert.match(cluster.replaceAll("\\", "/"), /\/retail-rewards-shopper-(?:stripe-checkout-local-20261130|membership-local-20261202)\/pg-[0-9]+-[a-f0-9]{6}\/cluster$/);
  const client = realpath(env.RUVANAS_REWARDS_GENERATED_CLIENT);
  assert.ok(samePath(client, path.join(path.dirname(cluster), "generated-client", "index.js")));
  return { mode: "LOCAL", url, cluster, client };
}
export async function openStripeBillingDatabase(env, { createClient = async (url, client) => {
  const { PrismaClient } = client ? await import(pathToFileURL(client).href) : await import("@prisma/client");
  return new PrismaClient({ datasourceUrl: url });
}, ...options } = {}) {
  const target = stripeBillingDatabaseTarget(env, options), db = await createClient(target.url.href, target.client);
  async function verify(client) {
    const rows = await client.$queryRawUnsafe("SELECT current_setting('data_directory') AS directory,current_database() AS database,current_user AS role,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('server_version_num')::integer AS version");
    assert.equal(rows.length, 1); const [identity] = rows;
    if (target.mode === "CI") verifyWalletCiDatabaseIdentity(identity);
    else {
      assert.equal(identity.database, "rewards_shopper_payments_fixture"); assert.equal(identity.role, "local_fixture");
      assert.equal(identity.host, "127.0.0.1"); assert.equal(identity.port, Number(target.url.port));
      assert.ok(identity.version >= 160000 && identity.version < 170000); assert.ok(samePath(identity.directory, target.cluster));
    }
    return { scope: "LOCAL_ISOLATED_TEST_DATABASE", databaseIdentity: `${target.mode}:${target.url.port}:${identity.database}:${identity.directory}` };
  }
  try { await verify(db); return { db, target, verify }; }
  catch (error) { await db.$disconnect(); throw error; }
}
