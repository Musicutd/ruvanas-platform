import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildAccountRecoveryEmail } from "../../lib/account-recovery.mjs";
import { createFreeMerchantSetupService } from "../../lib/retail-rewards/free-merchant-setup-service.mjs";
import { createComplimentaryService } from "../../lib/retail-rewards/complimentary-service.mjs";
import { PILOT_PREPARATION_SESSION_SELECT } from "../../lib/retail-rewards/pilot-preparation-context.mjs";
import { createShopperAuthService } from "../../lib/retail-rewards/shopper-auth-service.mjs";
import { createShopperRecoveryService } from "../../lib/retail-rewards/shopper-recovery-service.mjs";
import { createShopperRecoveryHttp } from "../../lib/retail-rewards/shopper-recovery-http.mjs";
import { readShopperRecoveryPolicy } from "../../lib/retail-rewards/shopper-recovery-policy.mjs";
import { pilotPreviewEnvironment } from "../fixtures/rewards-pilot-preview.mjs";

const START = Date.parse("2027-03-20T23:00:00Z");
const END = Date.parse("2028-03-20T23:00:00Z");
const origin = "https://shopper.example.invalid";
const success = result => { assert.equal(result.ok, true, result.code); return result; };
const address = () => `gift-${randomUUID()}@example.invalid`;

// Called only after the parent suite has verified the isolated PostgreSQL target.
// Exercise the same assignment, acceptance and login paths as a real launch member.
export async function checkComplimentaryRecovery(t, db, { pilotEmail, checkoutFixture }) {
  const closed = { RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false",
    RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false", SESSION_SECRET: randomUUID() };
  const env = { ...closed, NODE_ENV: "production", RUVANAS_PUBLIC_URL: origin + "/",
    RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: "true",
    NOTIFICATION_EMAIL_FROM: "recovery@example.invalid", NOTIFICATION_EMAIL_ENDPOINT: "https://mail.example.invalid/test",
    NOTIFICATION_EMAIL_TOKEN: randomUUID() };
  let now = START - 86400000;
  // HTTP policy, pilot windows and the service must all see the same instant.
  t.mock.method(Date, "now", () => now);
  const clock = () => new Date(now);
  const admin = await db.user.create({ data: { email: address(), role: "SUPER_ADMIN", passwordHash: "fixture" } });
  const session = await db.session.create({ data: { userId: admin.id, authMethod: "PASSWORD",
    tokenHash: randomUUID().replaceAll("-", "").repeat(2), expiresAt: new Date(END + 86400000),
    createdAt: clock(), lastSeenAt: clock() } });
  const loadSession = () => db.session.findUnique({ where: { id: session.id }, select: PILOT_PREPARATION_SESSION_SELECT });
  const setup = createFreeMerchantSetupService({ db, env: closed, clock, loadSession });
  const launch = createComplimentaryService({ db, env, clock, loadSession });
  const auth = createShopperAuthService({ db, env, clock });
  const email = address(), ownerEmail = address(), password = randomUUID(), next = randomUUID();
  const { organisationId } = success(await setup.run({ operation: "create", name: "Synthetic reset sponsor",
    ownerName: "Local owner", ownerEmail, password: randomUUID(), locationName: "Test counter",
    city: "Hamrun", timezone: "Europe/Malta", countryCode: "MT", confirmCreate: true })).merchant;
  const transition = (status, expectedVersion) => setup.run({ operation: "transition", organisationId, expectedVersion, status, confirm: true });
  success(await transition("ACTIVE", 1));
  const assign = async (slot, email) => success(await launch.change({ operation: "assign", organisationId,
    slot, email, confirm: true })).slots[slot - 1];
  const invite = async ({ grantId, slot }) => success(await launch.change({ operation: "invite", organisationId,
    grantId, slot, expectedInvitationId: null, confirm: true })).invitation;
  const first = await assign(1, email), secondEmail = address(), second = await assign(2, secondEmail);
  const grant = await db.rewardComplimentaryMembership.findUniqueOrThrow({ where: { id: first.grantId } });
  const { shopperId } = grant, where = { shopperId };
  const inbox = [];
  const sendEmail = async ({ recovery }) => {
    const message = buildAccountRecoveryEmail({ ...recovery, from: env.NOTIFICATION_EMAIL_FROM });
    const url = new URL(recovery.resetUrl);
    assert.ok(message.text.includes(recovery.resetUrl) && message.text.includes(recovery.expiresAt.toUTCString()));
    assert.ok(url.origin === origin && url.pathname === "/rewards/reset-password" && !url.search);
    assert.ok(/^#token=[a-f0-9]{64}$/.test(url.hash));
    inbox.push({ email: message.to, token: url.hash.slice(7), expires: +recovery.expiresAt });
    return { delivered: true };
  };
  const service = createShopperRecoveryService({ db, env, clock, sendEmail });
  const queued = [];
  const http = createShopperRecoveryHttp({ env, service, rateLimit: async () => ({ allowed: true }),
    defer: task => queued.push(task) });
  const post = (operation, data) => http[operation](new Request(origin + "/api/rewards/auth/password-recovery/" + operation,
    { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(data) }));
  const issue = async recipient => {
    const count = inbox.length;
    await service.request({ email: recipient });
    assert.equal(inbox.length, count + 1);
    assert.equal(inbox.at(-1).email, recipient);
    return inbox.at(-1);
  };
  const reset = (token, password = next) => service.reset({ token, password });
  const observe = () => db.rewardShopper.findUniqueOrThrow({ where: { id: shopperId }, select: {
    authVersion: true, status: true, membership: true, invitation: true, setup: true, complimentaryGrant: true,
    pilotEnrollment: true, stripeCustomerBinding: true, billingBinding: true, savedVouchers: true
  } });
  async function accept(entry) {
    const invitation = await invite(entry);
    success(await auth.acceptInvite({ token: invitation.token, password }));
    // Prisma sets @updatedAt from the machine clock. Pin only this synthetic
    // credential to the fixture clock, even when CI runs after the campaign.
    await db.rewardShopperCredential.update({ where: { emailCanonical: entry.email }, data: { updatedAt: clock() } });
  }

  await t.test("prelaunch reservations, outstanding invitations, unknown, business and pilot addresses receive no launch mail", async () => {
    await service.request({ email });
    now = START;
    await invite(first);
    for (const recipient of [email, ownerEmail, pilotEmail, address()]) await service.request({ email: recipient });
    assert.equal(inbox.length, 0);
    assert.equal(await db.rewardShopperPasswordReset.count({ where }), 0);
  });

  await t.test("only accepted members can recover and a revoked place invalidates its outstanding link", async () => {
    await accept(second);
    const link = await issue(secondEmail);
    success(await launch.change({ operation: "revoke", organisationId, slot: 2, grantId: second.grantId, confirm: true }));
    assert.equal(await reset(link.token), false);
    await service.request({ email: secondEmail });
    assert.equal(inbox.length, 1);
    assert.equal((await auth.login({ email: secondEmail, password: next })).ok, false);
  });

  await t.test("the shopper endpoint acknowledges requests uniformly and binds links to one origin, mode and term", async () => {
    const refreshed = success(await launch.snapshot({ organisationId })).slots[0];
    const invitation = success(await launch.change({ operation: "invite", organisationId, slot: 1,
      grantId: first.grantId, expectedInvitationId: refreshed.invitationId, confirm: true })).invitation;
    success(await auth.acceptInvite({ token: invitation.token, password }));
    await db.rewardShopperCredential.update({ where, data: { updatedAt: clock() } });
    now += 3600000; // The original invitation is spent and past its acceptance deadline.
    const count = inbox.length;
    for (const recipient of [address(), " " + email.toUpperCase() + " "]) {
      const response = await post("request", { email: recipient });
      assert.equal(response.status, 202);
      assert.deepEqual(await response.json(), { ok: true });
    }
    assert.equal(inbox.length, count);
    for (const deliver of queued.splice(0)) await deliver();
    assert.equal(inbox.length, count + 1);
    const link = inbox.at(-1);
    assert.equal(link.email, email);
    assert.equal(link.expires, now + 1800000);
    const row = await db.rewardShopperPasswordReset.findUniqueOrThrow({ where });
    assert.ok(!JSON.stringify(row).includes(link.token));
    const pilot = { ...pilotPreviewEnvironment([organisationId]), RUVANAS_PUBLIC_URL: origin };
    const activePilot = readShopperRecoveryPolicy({ ...env, ...pilot });
    assert.equal(activePilot?.mode, "pilot");
    assert.ok(activePilot.deadline > link.expires);
    for (const patch of [{ RUVANAS_PUBLIC_URL: "https://elsewhere.example.invalid" },
      { RUVANAS_RETAIL_REWARDS_ENABLED: "false" }, { RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: "false" },
      pilot]) {
      const other = createShopperRecoveryService({ db, clock, sendEmail, env: { ...env, ...patch } });
      assert.equal(await other.reset({ token: link.token, password: next }), false);
    }
    assert.equal(await reset(link.token, password), "PASSWORD_UNCHANGED");
    now = link.expires;
    assert.equal(await reset(link.token), false);
  });

  await t.test("one reset succeeds after sponsor suspension, clears active codes and sessions, and preserves the grant and receipts", async () => {
    const before = await observe();
    assert.equal(before.pilotEnrollment, null);
    assert.equal(before.stripeCustomerBinding, null);
    assert.equal(before.billingBinding, null);
    success(await auth.login({ email, password }));
    const owner = await db.user.findUniqueOrThrow({ where: { email: ownerEmail } });
    const organisation = await db.organisation.create({ data: { name: "Synthetic rewards checkout", slug: "check-" + randomUUID() } });
    const checkCodes = await checkoutFixture(db, { organisation, owner, shopper: { id: shopperId },
      ago: ms => new Date(now - ms), secret: env.SESSION_SECRET });
    success(await transition("SUSPENDED", 2));
    const old = await issue(email), current = await issue(email);
    assert.equal(await reset(old.token), false);
    await checkCodes(false);
    const submit = () => post("reset", { token: current.token, password: next });
    const responses = (await Promise.all([submit(), submit()])).sort((a, b) => a.status - b.status);
    assert.deepEqual(responses.map(r => r.status), [200, 400]);
    assert.deepEqual(await responses[0].json(), { ok: true });
    assert.deepEqual(await responses[1].json(), { ok: false, code: "RESET_UNAVAILABLE" });
    assert.ok(responses.every(r => !r.headers.has("set-cookie")));
    assert.equal(await reset(current.token), false);
    assert.equal(await db.rewardShopperPasswordReset.count({ where }), 0);
    assert.equal(await db.rewardShopperSession.count({ where: { shopperId, revokedAt: null } }), 0);
    assert.equal((await auth.login({ email, password })).ok, false);
    success(await auth.login({ email, password: next }));
    await checkCodes(true);
    assert.deepEqual(await observe(), before);
    assert.deepEqual(await db.user.findUnique({ where: { id: owner.id } }), owner);
    assert.equal(await db.subscription.count({ where: { organisationId } }), 0);
  });

  await t.test("a reset link cannot outlive the fixed Malta anniversary or revive an expired grant", async () => {
    now = END - 60000;
    const link = await issue(email);
    assert.equal(link.expires, END);
    const before = await observe(), count = inbox.length;
    now = END;
    assert.equal(await reset(link.token, randomUUID()), false);
    await service.request({ email });
    assert.equal(inbox.length, count);
    assert.deepEqual(await observe(), before);
    assert.equal((await auth.login({ email, password: next })).ok, false);
  });
}
