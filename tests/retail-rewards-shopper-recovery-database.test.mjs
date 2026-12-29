import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import { pilotPreviewEnvironment, pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";
import { newOffer, rawClaim, rawReceipt } from "./fixtures/shopper-saved-wallet-database.mjs";
import { buildAccountRecoveryEmail } from "../lib/account-recovery.mjs";
import { hashRewardCheckoutToken } from "../lib/retail-rewards/checkout-service.mjs";
import { createShopperRecoveryService } from "../lib/retail-rewards/shopper-recovery-service.mjs";
import { createShopperAuthService } from "../lib/retail-rewards/shopper-auth-service.mjs";
import { checkComplimentaryRecovery } from "./integration/complimentary-recovery.mjs";

const requested = process.env.RUVANAS_REWARDS_SHOPPER_RECOVERY_LOCAL_TEST !== undefined ||
  process.env.RUVANAS_REWARDS_CI_TEST !== undefined || process.env.GITHUB_JOB === "rewards-database";
const local = "rewards_shopper_recovery_fixture";
function target(env) {
  assert.equal(env.RUN_DATABASE_TESTS, "1");
  assert.equal(env.DATABASE_URL, env.RUVANAS_REWARDS_DATABASE_URL);
  for (const k of ["RUVANAS_RETAIL_REWARDS_ENABLED", "RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED",
    "RUVANAS_PUBLIC_REGISTRATION_ENABLED"]) assert.equal(env[k], "false");
  if (env.GITHUB_JOB === "rewards-database") assert.equal(env.RUVANAS_REWARDS_CI_TEST, "1");
  if (env.RUVANAS_REWARDS_CI_TEST !== undefined) {
    assert.equal(process.platform, "linux");
    assert.equal(env.RUVANAS_REWARDS_SHOPPER_RECOVERY_LOCAL_TEST, undefined);
    assert.equal(env.RUVANAS_REWARDS_CLUSTER_DIR, undefined);
    for (const [k,v] of Object.entries({ RUVANAS_REWARDS_CI_TEST: "1", GITHUB_ACTIONS: "true", CI: "true",
      GITHUB_WORKFLOW: "CI", GITHUB_JOB: "rewards-database", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_OS: "Linux" })) assert.equal(env[k], v);
    assert.match(env.GITHUB_REPOSITORY || "", /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
    for (const k of ["GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"]) assert.match(env[k] || "", /^[1-9][0-9]*$/);
    assert.equal(env.DATABASE_URL, "postgresql://rewards_ci:rewards_ci@127.0.0.1:5432/ruvanas_rewards_ci");
    return { directory: "/var/lib/postgresql/data", ci: true };
  }
  assert.equal(env.RUVANAS_REWARDS_SHOPPER_RECOVERY_LOCAL_TEST, "1");
  const url = new URL(env.DATABASE_URL);
  assert.ok(+url.port > 1024 && +url.port <= 65535);
  assert.equal(env.DATABASE_URL, `postgresql://local_fixture@127.0.0.1:${url.port}/${local}?schema=public&connection_limit=6&pool_timeout=10`);
  const directory = realpathSync(env.RUVANAS_REWARDS_CLUSTER_DIR);
  assert.match(directory.replaceAll("\\", "/"), /\/rewards-shopper-local\/pg-[0-9]+-[a-f0-9]{6}\/cluster$/);
  return { directory, ci: false };
}
test("recovery fixture refuses non-local and unapproved databases", () => {
  for (const url of ["postgresql://wrong.invalid", "postgresql://local_fixture@127.0.0.1:5435/production"]) {
    assert.throws(() => target({ DATABASE_URL: url, RUVANAS_REWARDS_DATABASE_URL: url, RUN_DATABASE_TESTS: "1",
      RUVANAS_REWARDS_SHOPPER_RECOVERY_LOCAL_TEST: "1", RUVANAS_RETAIL_REWARDS_ENABLED: "false",
      RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false", RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false" }));
  }
});

const hex = () => randomBytes(32).toString("hex");
const oldPassword = "synthetic-old-" + hex().slice(0, 20);
const password = "synthetic-new-" + hex().slice(0, 20);
const addr = () => `test-${randomUUID()}@example.invalid`;

// QR and manual checkout use the same short-lived credential. Include a
// redeemed code still inside its lifetime for idempotent receipt lookups.
async function checkoutFixture(db, { organisation, owner, shopper, ago, secret }) {
  const organisationId = organisation.id;
  const location = await db.location.create({ data: { organisationId, name: "Synthetic counter", slug: "counter", status: "ACTIVE" } });
  const program = await db.rewardProgram.create({ data: { organisationId, status: "DISABLED" } });
  const member = await db.organisationMember.create({ data: { organisationId, userId: owner.id, role: "OWNER" } });
  const f = { organisation, location, program, member, user: owner, profile: { displayName: "Synthetic shop", publicSlug: "synthetic-shop" } };
  const { offer } = await newOffer(db, f, { startsAt: ago(180000).toISOString(), endsAt: ago(-7200000).toISOString() });
  const other = await db.rewardShopper.create({ data: { status: "ACTIVE", createdAt: ago(200000) } });
  const issued = [];
  for (const [who, kind] of [[shopper, "active"], [shopper, "active"], [shopper, "expired"], [shopper, "redeemed"], [other, "other"]]) {
    const claim = await rawClaim(db, { ...f, offer }, { shopper: { shopper: who }, createdAt: ago(40000) });
    const token = await db.rewardClaimToken.create({ data: { claimId: claim.id, tokenHash: hashRewardCheckoutToken(hex(), secret),
      createdAt: ago(30000), expiresAt: kind === "expired" ? ago(1000) : ago(-240000) } });
    const receipt = kind === "redeemed" ? await rawReceipt(db, { ...f, offer }, claim, ago(10000)) : null;
    issued.push({ kind, claim, token, receipt });
  }
  return async function assertCheckoutState(resetSucceeded) {
    for (const { kind, claim, token, receipt } of issued) {
      const byClaim = { where: { claimId: claim.id } };
      assert.deepEqual(await db.rewardClaim.findUnique({ where: { id: claim.id } }), claim);
      assert.deepEqual(await db.rewardRedemption.findUnique(byClaim), receipt);
      const expected = resetSucceeded && kind === "active" ? null : token;
      assert.deepEqual(await db.rewardClaimToken.findUnique(byClaim), expected, `Unexpected ${kind} checkout code state`);
    }
  };
}

test("shopper-only recovery on disposable PostgreSQL 16", { skip: !requested, timeout: 200000 }, async t => {
  const { directory, ci } = target(process.env);
  const { PrismaClient } = await import("@prisma/client");
  const url = new URL(process.env.DATABASE_URL);
  const db = new PrismaClient({ datasourceUrl: url.href });
  t.after(() => db.$disconnect());
  const [server] = await db.$queryRaw`SELECT current_setting('data_directory') AS directory, current_database() AS database,
    current_user AS role, host(inet_server_addr()) AS host, inet_server_port() AS port,
    current_setting('server_version_num')::integer AS version`;
  assert.equal(server.database, url.pathname.slice(1)); assert.equal(server.port, +url.port);
  assert.equal(server.role, url.username); assert.ok(server.version >= 160000 && server.version < 170000);
  if (ci) assert.equal(server.directory, directory);
  else {
    assert.equal(path.resolve(server.directory).toLowerCase(), path.resolve(directory).toLowerCase());
    assert.equal(server.host, "127.0.0.1");
  }

  const organisation = await db.organisation.create({ data: { name: "Synthetic reset shop", slug: "recovery-" + randomUUID() } });
  const email = addr(), oldHash = await bcrypt.hash(oldPassword, 12);
  const owner = await db.user.create({ data: { email, role: "OWNER", passwordHash: oldHash } });
  const base = Date.now(), ago = ms => new Date(base - ms);
  const shopper = await db.rewardShopper.create({ data: { status: "ACTIVE", createdAt: ago(200000) } });
  const where = { shopperId: shopper.id };
  const membership = await db.rewardShopperMembership.create({ data: { ...where, status: "ACTIVE",
    startsAt: ago(180000), expiresAt: ago(-7200000) } });
  await db.rewardPilotShopperEnrollment.create({ data: { ...where, organisationId: organisation.id,
    createdByUserId: owner.id, createdAt: ago(150000) } });
  const invitation = await db.rewardShopperInvitation.create({ data: { ...where, emailCanonical: email, authVersion: 1,
    tokenHash: hex(), createdAt: ago(120000), acceptedAt: ago(90000), expiresAt: ago(10000) } });
  await db.rewardShopperCredential.create({ data: { ...where, emailCanonical: email, passwordHash: oldHash,
    createdAt: ago(90000), updatedAt: ago(90000) } });
  const expired = await db.rewardShopperSession.create({ data: { ...where, tokenHash: hex(), authVersion: 1,
    createdAt: ago(50000), expiresAt: ago(1000) } });
  const active = await db.rewardShopperSession.create({ data: { ...where, tokenHash: hex(), authVersion: 1,
    createdAt: ago(50000), expiresAt: ago(-900000) } });
  const env = { ...pilotPreviewEnvironment([organisation.id]), SESSION_SECRET: hex(),
    RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: "true", ACCOUNT_RECOVERY_EMAIL_TRANSPORT: "smtps",
    ACCOUNT_RECOVERY_SMTP_USER: "info@ruvanas.com", ACCOUNT_RECOVERY_SMTP_HOST: "mail.ruvanas.com",
    ACCOUNT_RECOVERY_SMTP_PORT: "465", ACCOUNT_RECOVERY_SMTP_PASSWORD: hex() };
  const sent = [];
  const sendEmail = async ({ recovery }) => {
    const message = buildAccountRecoveryEmail({ ...recovery, from: "sender@example.invalid" });
    assert.equal(message.to, email); assert.match(message.subject, /shopper/);
    assert.ok(message.text.includes(recovery.expiresAt.toUTCString()));
    const url = new URL(recovery.resetUrl);
    assert.equal(url.origin, env.RUVANAS_PUBLIC_URL); assert.equal(url.pathname, "/rewards/reset-password");
    assert.equal(url.search, ""); assert.match(url.hash, /^#token=[a-f0-9]{64}$/);
    sent.push(url.hash.slice(7));
    return { delivered: true };
  };
  const service = createShopperRecoveryService({ db, env, sendEmail });
  const assertCheckoutState = await checkoutFixture(db, { organisation, owner, shopper, ago, secret: env.SESSION_SECRET });
  const issue = async () => {
    const n = sent.length;
    await service.request({ email: " " + email.toUpperCase() + " " });
    assert.equal(sent.length, n + 1);
    return sent.at(-1);
  };
  const read = () => db.rewardShopperPasswordReset.findUnique({ where });
  const row = { where: { id: shopper.id } };

  await t.test("eligibility is checked against the accepted shopper and current allowlist", async () => {
    await service.request({ email: addr() });
    const outside = { ...env, RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: '["other"]' };
    await createShopperRecoveryService({ db, env: outside, sendEmail }).request({ email });
    for (const status of ["DISABLED", "SUSPENDED"]) {
      await db.rewardShopper.update({ ...row, data: { status } });
      await service.request({ email });
    }
    await db.rewardShopper.update({ ...row, data: { status: "ACTIVE" } });
    assert.equal(sent.length, 0); assert.equal(await read(), null);
  });

  await t.test("failed delivery clears only the failed token even if another link was issued", async () => {
    await createShopperRecoveryService({ db, env, sendEmail: async () => ({ skipped: true }) }).request({ email });
    assert.equal(await read(), null);
    await assert.rejects(createShopperRecoveryService({ db, env, sendEmail: async () => {
      await issue(); throw new Error("synthetic delivery error");
    } }).request({ email }));
    assert.ok(await read());
  });

  await t.test("links expire at the earlier of 30 minutes and pilot cutoff and cannot cross windows", async () => {
    const shorter = { ...env, ...pilotWindowFixture(Date.now(), 600000) };
    const short = createShopperRecoveryService({ db, env: shorter, sendEmail });
    await short.request({ email });
    const latest = await read(), token = sent.at(-1);
    assert.equal(latest.expiresAt.toISOString(), shorter.RUVANAS_RETAIL_REWARDS_PILOT_EXPIRES_AT);
    assert.equal(await service.reset({ token, password }), false);
    const stale = createShopperRecoveryService({ db, env: shorter, sendEmail, clock: () => latest.expiresAt });
    assert.equal(await stale.reset({ token, password }), false);
    const newToken = await issue(), current = await read();
    assert.equal(current.expiresAt - current.createdAt, 1800000);
    assert.ok(!JSON.stringify(current).includes(newToken));
    assert.equal(await short.reset({ token, password }), false);
    assert.equal(await service.reset({ token: newToken, password: "short" }), false);
    assert.equal(await service.reset({ token: invitation.tokenHash, password }), false);
  });

  await t.test("a credential change invalidates a link, and revocation prevents reset", async () => {
    const token = await issue();
    await db.rewardShopperCredential.update({ where, data: { updatedAt: ago(2000) } });
    assert.equal(await service.reset({ token, password }), false);
    const next = await issue();
    await db.rewardShopperInvitation.update({ where, data: { revokedAt: new Date() } });
    assert.equal(await service.reset({ token: next, password }), false);
    await db.rewardShopperInvitation.update({ where, data: { revokedAt: null } });
    assert.equal((await db.rewardShopperCredential.findUnique({ where })).passwordHash, oldHash);
    assert.equal((await db.rewardShopperSession.findUnique({ where: { id: active.id } })).revokedAt, null);
  });

  await t.test("the current password cannot be reused, and a valid retry remains possible", async () => {
    const superseded = await issue(), token = await issue(), link = await read();
    assert.equal(await service.reset({ token: superseded, password: oldPassword }), false);
    assert.equal(await service.reset({ token, password: oldPassword }), "PASSWORD_UNCHANGED");
    assert.deepEqual(await read(), link);
    assert.equal((await db.rewardShopperSession.findUnique({ where: { id: active.id } })).revokedAt, null);
    assert.equal((await db.rewardShopperCredential.findUnique({ where })).passwordHash, oldHash);
    await assertCheckoutState(false);
  });

  await t.test("a failure after revoking sessions rolls back link consumption, sessions and password together", async () => {
    const token = await issue();
    const failing = db.$extends({ query: { rewardClaimToken: { async deleteMany({ args, query }) {
      await query(args); throw new Error("synthetic rollback");
    } } } });
    const fail = createShopperRecoveryService({ db: failing, env, sendEmail });
    await assert.rejects(fail.reset({ token, password }), /synthetic rollback/);
    assert.ok(await read());
    assert.equal((await db.rewardShopperSession.findUnique({ where: { id: active.id } })).revokedAt, null);
    assert.equal((await db.rewardShopperCredential.findUnique({ where })).passwordHash, oldHash);
    await assertCheckoutState(false);
  });

  await t.test("one concurrent reset wins, revoking active sessions and only this shopper's unused live checkout codes", async () => {
    const auth = createShopperAuthService({ db, env });
    assert.equal((await auth.login({ email, password: oldPassword })).ok, true);
    const prior = await issue(), token = await issue();
    assert.equal(await service.reset({ token: prior, password }), false);
    await assertCheckoutState(false);
    const use = () => service.reset({ token, password });
    assert.deepEqual((await Promise.all([use(), use()])).sort(), [false, true]);
    await assertCheckoutState(true);
    assert.equal(await use(), false); assert.equal(await read(), null);
    assert.equal(await db.rewardShopperSession.count({ where: { ...where, revokedAt: { not: null } } }), 2);
    assert.deepEqual(await db.rewardShopperSession.findUnique({ where: { id: expired.id } }), expired);
    assert.equal((await auth.login({ email, password: oldPassword })).ok, false);
    assert.equal((await auth.login({ email, password })).ok, true);
    assert.equal((await db.rewardShopper.findUnique(row)).authVersion, 1);
    assert.deepEqual(await db.rewardShopperMembership.findUnique({ where }), membership);
    assert.deepEqual(await db.rewardShopperInvitation.findUnique({ where }), invitation);
    assert.deepEqual(await db.user.findUnique({ where: { id: owner.id } }), owner);
  });

  await t.test("changing a forgotten password cannot restore an expired membership", async () => {
    const ended = await db.rewardShopperMembership.update({ where, data: { expiresAt: ago(1000) } });
    const token = await issue(), replacement = "synthetic-expired-" + hex().slice(0, 20);
    assert.equal(await service.reset({ token, password: replacement }), true);
    assert.equal((await createShopperAuthService({ db, env }).login({ email, password: replacement })).ok, false);
    assert.deepEqual(await db.rewardShopperMembership.findUnique({ where }), ended);
  });

  await t.test("complimentary launch membership recovery", t =>
    checkComplimentaryRecovery(t, db, { pilotEmail: email, checkoutFixture }));
});
