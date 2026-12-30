import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { PrismaClient } from "@prisma/client";
import { createFreeMerchantSetupService } from "../../lib/retail-rewards/free-merchant-setup-service.mjs";
import { createComplimentaryService } from "../../lib/retail-rewards/complimentary-service.mjs";
import { createRewardsContextLoader } from "../../lib/retail-rewards/context-loader.mjs";
import { createRewardOfferService } from "../../lib/retail-rewards/offer-service.mjs";
import { loadTeamMemberships } from "../../lib/retail-rewards/team-memberships.mjs";
import { createShopperAuthService } from "../../lib/retail-rewards/shopper-auth-service.mjs";
import { requireRewardShopperSavingsAccess } from "../../lib/retail-rewards/shopper-access.mjs";
import { createShopperSavingsService } from "../../lib/retail-rewards/shopper-savings-service.mjs";
import { shopperRecoveryEnabled } from "../../lib/retail-rewards/shopper-recovery-policy.mjs";
import { createShopperRecoveryService } from "../../lib/retail-rewards/shopper-recovery-service.mjs";
import { pilotPreviewEnvironment } from "../fixtures/rewards-pilot-preview.mjs";
import { newOffer, rawClaim, rawReceipt } from "../fixtures/shopper-saved-wallet-database.mjs";
import { PILOT_PREPARATION_SESSION_SELECT } from "../../lib/retail-rewards/pilot-preparation-context.mjs";
import { checkComplimentaryConstraints } from "./complimentary-constraints.mjs";

const START = Date.parse("2027-03-20T23:00:00Z"), END = Date.parse("2028-03-20T23:00:00Z");
const closed = { RUVANAS_RETAIL_REWARDS_ENABLED: "false", RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false",
  RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false", SESSION_SECRET: randomUUID() };
// In-memory test policy only. The runner and the host keep all switches closed.
const simulation = { ...closed, RUVANAS_RETAIL_REWARDS_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true" };
const ok = value => { assert.equal(value.ok, true, value.code || "Expected success"); return value; };
const email = index => `recipient${index}@example.invalid`;

async function isolatedDatabase() {
  const env = process.env;
  assert.equal(env.COMPLIMENTARY_DATABASE_TEST, "1");
  for (const key of ["RUVANAS_RETAIL_REWARDS_ENABLED", "RUVANAS_PUBLIC_REGISTRATION_ENABLED", "RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED"])
    assert.equal(env[key], "false");
  assert.match(env.DATABASE_URL, /^postgresql:\/\/rr_gift_qa@127\.0\.0\.1:[1-9]\d{0,4}\/ruvanas_rewards_gift_test\?connection_limit=6$/);
  assert.equal(env.DATABASE_URL, env.RUVANAS_REWARDS_DATABASE_URL);
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  try {
    const [row] = await db.$queryRaw`SELECT current_setting('data_directory') AS root, current_database() AS name,
      current_user AS role, host(inet_server_addr()) AS host, current_setting('server_version_num') AS version`;
    assert.equal(resolve(row.root), resolve(env.RUVANAS_REWARDS_CLUSTER_DIR));
    assert.deepEqual([row.name, row.role, row.host], ["ruvanas_rewards_gift_test", "rr_gift_qa", "127.0.0.1"]);
    assert.match(row.version, /^16\d{4}$/);
    assert.equal(await db.user.count(), 0);
    return db;
  } catch (e) { await db.$disconnect(); throw e; }
}

test("Complimentary launch memberships on a fresh PostgreSQL 16 database", {
  skip: process.env.COMPLIMENTARY_DATABASE_TEST !== "1"
}, async t => {
  const db = await isolatedDatabase();
  t.after(() => db.$disconnect());
  // Earlier migrations seed unrelated radio plans, subscriptions and stations.
  const infrastructure = ["plan", "subscription", "billingAccount", "station", "channel", "player"];
  const baseline = await Promise.all(infrastructure.map(model => db[model].count()));
  let ms = START - 86400000;
  const clock = () => new Date(ms);
  const admin = await db.user.create({ data: { email: "admin@example.invalid", role: "SUPER_ADMIN", passwordHash: "fixture" } });
  const session = await db.session.create({ data: { userId: admin.id, authMethod: "PASSWORD",
    tokenHash: randomUUID().replaceAll("-", "").repeat(2), expiresAt: new Date(END + 86400000),
    createdAt: clock(), lastSeenAt: clock() } });
  const loadSession = () => db.session.findUnique({ where: { id: session.id }, select: PILOT_PREPARATION_SESSION_SELECT });
  const setup = createFreeMerchantSetupService({ db, env: closed, clock, loadSession });
  const service = createComplimentaryService({ db, env: closed, clock, loadSession });
  const launch = createComplimentaryService({ db, env: simulation, clock, loadSession });
  const auth = createShopperAuthService({ db, env: simulation, clock });
  async function create(index) {
    const result = ok(await setup.run({ operation: "create", name: "Launch shop " + index,
      ownerName: "Local owner", ownerEmail: "owner" + index + "@example.invalid", password: randomUUID(),
      locationName: "Launch branch", city: "Hamrun", timezone: "Europe/Malta", countryCode: "MT", confirmCreate: true }));
    const { organisationId } = result.merchant;
    assert.equal((await service.snapshot({ organisationId })).code, "NOT_ENTITLED");
    return ok(await setup.run({ operation: "transition", organisationId, expectedVersion: 1, status: "ACTIVE", confirm: true })).merchant;
  }
  const shop = await create(1), other = await create(2);
  const { organisationId } = shop;
  const team = async (business = shop) => (await loadTeamMemberships(db, {
    organisationId: business.organisationId, participationId: business.id
  }))(clock());
  const assign = (slot, address = email(slot), org = organisationId) => service.change({
    operation: "assign", slot, email: address, organisationId: org, confirm: true });
  const change = (operation, entry, org = organisationId) => ({
    ...(operation === "invite" ? { expectedInvitationId: entry.invitationId } : {}),
    operation, grantId: entry.grantId, slot: entry.slot, organisationId: org, confirm: true });
  const view = async () => ok(await service.snapshot({ organisationId }));
  await t.test("two approved shops, no subscriptions, canonical emails and a contested fifth slot", async () => {
    const initial = await view();
    assert.deepEqual(await team(), { phase: "scheduled", slots: Array(5).fill("empty") });
    assert.equal(initial.slots.length, 5);
    assert.ok(initial.canAssign && !initial.canInvite);
    assert.equal((await assign(1, "OWNER1@example.invalid")).code, "EMAIL_EXISTS");
    const businessInvite = await db.organisationInvitation.create({ data: { organisationId, email: email(15).toUpperCase(),
      role: "OWNER", invitedByUserId: admin.id, expiresAt: new Date(END) } });
    assert.equal((await assign(1, email(15))).code, "EMAIL_EXISTS");
    await db.organisationInvitation.update({ where: { id: businessInvite.id }, data: { revokedAt: clock() } });
    const reserved = ok(await assign(1, email(1).toUpperCase()));
    assert.equal(reserved.slots[0].email, email(1));
    assert.equal(reserved.slots[0].status, "scheduled");
    assert.equal((await assign(2, email(1))).code, "EMAIL_EXISTS");
    assert.equal((await assign(2, email(1), other.organisationId)).code, "EMAIL_EXISTS");
    for (const i of [2,3,4]) ok(await assign(i));
    const concurrent = await Promise.all([assign(5), assign(5, email(6))]);
    assert.deepEqual(concurrent.map(x => x.ok).sort(), [false, true]);
    assert.equal((await db.rewardShopper.count()), 5);
    assert.equal((await assign(6)).code, "INVALID_REQUEST");
    assert.equal((await view()).canAssign, false);
    assert.equal((await db.rewardShopperInvitation.count()), 0);
    assert.equal((await db.rewardShopperSession.count()), 0);
    assert.equal((await db.rewardShopperCredential.count()), 0);
    assert.equal((await db.rewardShopper.count({ where: { status: "DISABLED" } })), 5);
  });
  const entries = (await view()).slots;
  const first = entries[0], second = entries[1];
  await t.test("SQL enforces the fixed term, immutable shop allocation, origin and matching revocation", async () => {
    const grant = await db.rewardComplimentaryMembership.findUniqueOrThrow({ where: { id: first.grantId } });
    await checkComplimentaryConstraints(db, { organisationId, otherOrganisationId: other.organisationId,
      participationId: shop.id, otherParticipationId: other.id, adminId: admin.id, grant });
  });
  await t.test("second shop has its own five slots and cannot borrow one from another shop", async () => {
    const otherResult = ok(await assign(1, email(11), other.organisationId));
    assert.equal(otherResult.slots.filter(g => g.status === "empty").length, 4);
    assert.equal((await service.change(change("revoke", first, other.organisationId))).code, "CONFLICT");
    assert.equal((await service.change(change("revoke", second))).slots[1].status, "revoked");
    assert.deepEqual(await team(), { phase: "scheduled", slots: ["scheduled", "revoked", "scheduled", "scheduled", "scheduled"] });
    assert.deepEqual(await team(other), { phase: "scheduled", slots: ["scheduled", "empty", "empty", "empty", "empty"] });
    assert.equal((await assign(2, email(12))).code, "CONFLICT");
    ok(await setup.run({ operation: "transition", organisationId: other.organisationId, expectedVersion: 2, status: "SUSPENDED", confirm: true }));
    assert.equal((await assign(2, email(12), other.organisationId)).code, "NOT_ENTITLED");
    ok(await setup.run({ operation: "transition", organisationId: other.organisationId, expectedVersion: 3, status: "CLOSED", confirm: true }));
    const closedShop = ok(await service.snapshot({ organisationId: other.organisationId }));
    assert.equal(closedShop.canAssign || closedShop.canInvite, false);
    const revoked = ok(await service.change(change("revoke", closedShop.slots[0], other.organisationId)));
    assert.equal(revoked.slots[0].status, "revoked");
  });
  await t.test("the shop directory counts revoked places per shop without exposing recipients", async () => {
    const listing = ok(await setup.list());
    assert.equal(listing.total, 2);
    assert.equal(listing.merchants.find(row => row.organisationId === organisationId).complimentaryAssigned, 5);
    assert.equal(listing.merchants.find(row => row.organisationId === other.organisationId).complimentaryAssigned, 1);
    const serialized = JSON.stringify(listing);
    assert.doesNotMatch(serialized, /@example\.invalid|"(?:email|emailCanonical|slots|complimentaryMemberships|shopperId|grantId)"/i);
    const grants = await db.rewardComplimentaryMembership.findMany({ select: { id: true, shopperId: true, membershipId: true } });
    for (const grant of grants) for (const id of Object.values(grant)) assert.ok(!serialized.includes(id));
  });
  await t.test("the shop directory pages past 100 newer shops and searches literal names, locations and workspace IDs", async () => {
    const rollback = new Error("Discard the directory fixtures");
    await assert.rejects(db.$transaction(async tx => {
      // Tie all newer timestamps to exercise the participation ID tie-breaker.
      const latest = await tx.rewardMerchantParticipation.findFirstOrThrow({ orderBy: { createdAt: "desc" }, select: { createdAt: true } });
      const createdAt = new Date(+latest.createdAt + 1);
      const ids = Array.from({ length: 100 }, (_, i) => "directory-" + String(i).padStart(3, "0"));
      await tx.organisation.createMany({ data: ids.map(id => ({ id, slug: id, name: "New shop " + id })) });
      await tx.rewardProgram.createMany({ data: ids.map(organisationId => ({ organisationId })) });
      await tx.rewardMerchantParticipation.createMany({ data: [...ids].reverse().map(organisationId => ({
        id: "participation-" + organisationId, organisationId, startsAt: clock(), createdAt, updatedAt: createdAt, ...shop.limits
      })) });
      await tx.rewardMerchantParticipationAudit.createMany({ data: ids.map(organisationId => ({
        participationId: "participation-" + organisationId, organisationId, actorUserId: admin.id,
        action: "PREPARED", toStatus: "PENDING", version: 1
      })) });
      await tx.location.createMany({ data: [
        { organisationId: ids[0], slug: "north", status: "PAUSED", name: "North 50%_off\\sale" },
        { organisationId: ids[1], slug: "south", status: "ACTIVE", name: "South 50xxoffsale" },
        // Excluded locations sort first so the two-label limit cannot mask an incorrect filter.
        { id: "directory-place-1", organisationId: ids[2], slug: "former", status: "CLOSED", name: "Former branch", city: "Qormi" },
        { id: "directory-place-2", organisationId: ids[2], slug: "facility", status: "ACTIVE", name: "Restricted facility", city: "Qormi" },
        { id: "directory-place-3", organisationId: ids[2], slug: "hill", status: "ACTIVE", name: "Hill market", city: "Qormi" },
        { id: "directory-place-4", organisationId: ids[2], slug: "lane", status: "PAUSED", name: "Lane market", city: "Qormi" },
        { id: "directory-place-5", organisationId: ids[2], slug: "valley", status: "ACTIVE", name: "Valley market", city: "Qormi" }
      ] });
      await tx.correctionsFacility.create({ data: { locationId: "directory-place-2" } });
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
      // Bind the directory's transaction to the uncommitted fixtures.
      const directory = createFreeMerchantSetupService({ db: { session: tx.session, $transaction: read => read(tx) },
        env: closed, clock, loadSession });
      const list = async input => ok(await directory.list(input));
      const page1 = await list(), page2 = await list({ page: 2, status: "PENDING", q: "shop" }), page6 = await list({ page: 6 });
      assert.deepEqual([page1.page, page2.page, page6.page], [1, 2, 6]);
      assert.deepEqual([page1.total, page2.total, page6.total], [102, 100, 102]);
      assert.deepEqual(page1.merchants.map(row => row.organisationId), ids.slice(0, 20));
      assert.deepEqual(page2.merchants.map(row => row.organisationId), ids.slice(20, 40));
      assert.ok(page1.merchants.every(row => row.complimentaryAssigned === 0));
      assert.deepEqual(page6.merchants.map(row => row.organisationId).sort(), [organisationId, other.organisationId].sort());
      const matches = async (input, expected) => {
        const { merchants, total } = await list(input);
        assert.equal(total, expected.length, JSON.stringify(input));
        assert.deepEqual(merchants.map(row => row.organisationId).sort(), [...expected].sort(), JSON.stringify(input));
        return merchants;
      };
      const labels = [{ name: "Hill market", city: "Qormi" }, { name: "Lane market", city: "Qormi" }];
      assert.deepEqual(page1.merchants.find(row => row.organisationId === ids[2]).locations, labels);
      const [byTown] = await matches({ q: "Qormi" }, [ids[2]]);
      assert.deepEqual(byTown.locations, labels);
      const [byBranch] = await matches({ q: "Valley" }, [ids[2]]);
      assert.deepEqual(byBranch.locations, [{ name: "Valley market", city: "Qormi" }]);
      await matches({ q: "Former branch" }, []);
      await matches({ q: "Restricted facility" }, []);
      await matches({ q: "UnCh ShOp 1" }, [organisationId]);
      await matches({ q: "aMrU" }, [organisationId, other.organisationId]);
      await matches({ q: "RaNcH", status: "ACTIVE" }, [organisationId]);
      await matches({ q: "launch", status: "CLOSED" }, [other.organisationId]);
      await matches({ q: "launch", status: "PENDING" }, []);
      await matches({ status: "SUSPENDED" }, []);
      await matches({ q: "recipient1" }, []);
      await matches({ q: organisationId }, [organisationId]);
      await matches({ q: organisationId.slice(0, -1) }, []);
      for (const q of ["50%", "_off", "\\sale"]) await matches({ q }, [ids[0]]);
      throw rollback;
    }, { isolationLevel: "RepeatableRead", timeout: 15000 }), error => error === rollback);
  });
  const password = randomUUID();
  await t.test("no invitations before midnight or during closure, reissuance invalidates the first code", async () => {
    ms = START - 1;
    assert.equal((await launch.change(change("invite", first))).code, "FEATURE_DISABLED");
    ms = START;
    assert.deepEqual(await team(), { phase: "current", slots: ["assigned", "revoked", "assigned", "assigned", "assigned"] });
    assert.equal((await service.change(change("invite", first))).code, "FEATURE_DISABLED");
    assert.equal((await launch.change(change("invite", second))).code, "CONFLICT");
    const initial = ok(await launch.change(change("invite", first)));
    const old = initial.invitation;
    assert.equal((await launch.change(change("invite", first))).code, "CONFLICT");
    const reissue = change("invite", initial.slots[0]);
    const attempts = await Promise.all([launch.change(reissue), launch.change(reissue)]);
    assert.deepEqual(attempts.map(x => x.ok ? "issued" : x.code).sort(), ["CONFLICT", "issued"]);
    const replacement = attempts.find(x => x.ok), fresh = replacement.invitation;
    assert.notEqual(replacement.slots[0].invitationId, initial.slots[0].invitationId);
    assert.notEqual(fresh.token, old.token);
    assert.equal((await view()).invitation, undefined);
    assert.equal((await auth.acceptInvite({ token: old.token, password })).ok, false);
    const now = Date.now();
    const timed = createShopperAuthService({ db, clock, env: { ...simulation,
      RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT: new Date(now - 60_000).toISOString(),
      RUVANAS_RETAIL_REWARDS_PILOT_EXPIRES_AT: new Date(now + 600_000).toISOString() } });
    assert.equal((await timed.acceptInvite({ token: fresh.token, password })).ok, false);
    const pending = await db.organisationInvitation.create({ data: { organisationId, email: email(1),
      role: "OWNER", invitedByUserId: admin.id, expiresAt: new Date(END) } });
    assert.equal((await auth.acceptInvite({ token: fresh.token, password })).code, "INVITATION_UNAVAILABLE");
    await db.organisationInvitation.update({ where: { id: pending.id }, data: { revokedAt: clock() } });
    ok(await auth.acceptInvite({ token: fresh.token, password }));
    assert.equal((await auth.acceptInvite({ token: fresh.token, password })).ok, false);
    assert.equal((await launch.change(change("invite", replacement.slots[0]))).code, "INVITATION_UNAVAILABLE");
    assert.equal((await view()).slots[0].status, "accepted");
    ok(await auth.login({ email: email(1), password }));
    const audit = JSON.stringify(await db.auditLog.findMany({ where: { entityType: "RewardComplimentaryMembership" } }));
    assert.ok(!audit.includes(fresh.token) && !audit.includes(email(1)));
  });
  await t.test("the free shop owner's offers include only its five team statuses without member details", async () => {
    const { userId } = await db.organisationMember.findFirstOrThrow({ where: { organisationId, role: "OWNER" } });
    // Stub only authentication. Membership, participation and all five places come from PostgreSQL.
    const owner = { id: randomUUID(), userId, activeOrganisationId: organisationId, authMethod: "PASSWORD",
      expiresAt: new Date(END), revokedAt: null };
    const loadContext = createRewardsContextLoader({ db, env: simulation, clock, authenticate: async () => owner });
    const offers = createRewardOfferService({ db, env: simulation, clock, loadContext });
    const result = ok(await offers.list({}));
    assert.deepEqual(result.teamMemberships, { phase: "current", slots: ["accepted", "revoked", "assigned", "assigned", "assigned"] });
    assert.doesNotMatch(JSON.stringify(result), /@example\.invalid|"(?:email|emailCanonical|shopperId|tokenHash|grantId|membershipId)"/i);
  });
  await t.test("My savings verifies the accepted free membership on a new account without creating billing history", async () => {
    const { rawSessionToken } = ok(await auth.login({ email: email(1), password }));
    const service = createShopperSavingsService({ db, clock, env: simulation,
      loadShopper: client => requireRewardShopperSavingsAccess({ db: client, env: simulation, clock, token: rawSessionToken }) });
    const snapshot = ok(await service.inspect());
    assert.equal(snapshot.paymentEvidence, "COMPLIMENTARY");
    assert.deepEqual(snapshot.currencies, []);
    assert.equal(Object.hasOwn(snapshot, "history"), false);
  });
  await t.test("the free shop receipt, conflicting billing record and reversal produce the correct savings", async () => {
    const { rawSessionToken } = ok(await auth.login({ email: email(1), password }));
    const loadShopper = client => requireRewardShopperSavingsAccess({ db: client, env: simulation, clock, token: rawSessionToken });
    const inspect = async client => ok(await createShopperSavingsService({ db: client, clock, env: simulation, loadShopper }).inspect());
    const { shopperId } = ok(await loadShopper(db));
    const member = await db.organisationMember.findFirstOrThrow({ where: { organisationId, role: "OWNER" } });
    const fixture = { organisation: { id: organisationId }, user: { id: member.userId }, member,
      program: await db.rewardProgram.findUniqueOrThrow({ where: { organisationId } }),
      location: await db.location.findFirstOrThrow({ where: { organisationId } }),
      shopper: { shopper: { id: shopperId } }, profile: { displayName: "Launch shop", publicSlug: "launch-shop" } };
    const { offer } = await newOffer(db, fixture, { startsAt: clock().toISOString(), endsAt: new Date(END).toISOString() });
    const claim = await rawClaim(db, { ...fixture, offer }, { createdAt: clock() });
    const receipt = await rawReceipt(db, { ...fixture, offer }, claim, clock());
    const earned = await inspect(db);
    assert.equal(earned.paymentEvidence, "COMPLIMENTARY");
    assert.deepEqual(earned.currencies, [{ currency: "EUR", valuedRedemptions: 1, unvaluedRedemptions: 0,
      couponSavingsMinor: 500, subscriptionPaidMinor: 0, netBenefitMinor: 500 }]);

    // Introduce conflicting local evidence inside a rolled-back transaction.
    // The coupon remains known. No fee or net amount can be inferred.
    const rollback = new Error("Discard the conflicting fixture");
    await assert.rejects(db.$transaction(async tx => {
      await tx.rewardShopperBillingBinding.create({ data: { shopperId, recordedByUserId: admin.id, source: "LOCAL_TEST",
        externalAccountRef: randomUUID(), historyStartsAt: clock(), createdAt: clock() } });
      const conflicting = await inspect(tx);
      assert.equal(conflicting.paymentEvidence, "UNAVAILABLE");
      assert.deepEqual(conflicting.currencies, [{ ...earned.currencies[0], subscriptionPaidMinor: null, netBenefitMinor: null }]);
      throw rollback;
    }), error => error === rollback);
    assert.deepEqual(await inspect(db), earned);

    await db.rewardRedemptionReversal.create({ data: { organisationId, redemptionId: receipt.id, actorUserId: member.userId,
      actorOrganisationMemberId: member.id, reason: "WRONG_COUPON", occurredAt: clock(),
      idempotencyKeyHash: randomBytes(32).toString("hex"), requestHash: randomBytes(32).toString("hex") } });
    const corrected = await inspect(db);
    assert.equal(corrected.paymentEvidence, "COMPLIMENTARY");
    assert.deepEqual(corrected.currencies, []);
  });
  await t.test("pilot password recovery cannot send mail or reset an accepted launch member", async () => {
    const env = { ...simulation, ...pilotPreviewEnvironment([organisationId]),
      RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: "true", ACCOUNT_RECOVERY_EMAIL_TRANSPORT: "smtps",
      ACCOUNT_RECOVERY_SMTP_USER: "info@ruvanas.com", ACCOUNT_RECOVERY_SMTP_HOST: "mail.ruvanas.com",
      ACCOUNT_RECOVERY_SMTP_PORT: "465", ACCOUNT_RECOVERY_SMTP_PASSWORD: randomUUID() };
    assert.equal(shopperRecoveryEnabled(env), true);
    let attempts = 0;
    const recovery = createShopperRecoveryService({ db, env, sendEmail: async () => { attempts++; } });
    await recovery.request({ email: email(1) });
    assert.equal(attempts, 0);
    assert.equal(await db.rewardShopperPasswordReset.count(), 0);
    ok(await auth.login({ email: email(1), password }));
  });
  await t.test("unused codes expire, revocation cancels invitations and signed-in sessions", async () => {
    const third = entries[2], fourth = entries[3];
    const pending = ok(await launch.change(change("invite", third))).invitation;
    assert.equal((await team()).slots[2], "invited");
    ms += 30 * 60_000;
    assert.equal((await team()).slots[2], "assigned");
    assert.equal((await auth.acceptInvite({ token: pending.token, password })).ok, false);
    const again = ok(await launch.change(change("invite", (await view()).slots[2]))).invitation;
    ok(await service.change(change("revoke", third)));
    assert.equal((await auth.acceptInvite({ token: again.token, password })).ok, false);
    const invite = ok(await launch.change(change("invite", fourth))).invitation;
    ok(await auth.acceptInvite({ token: invite.token, password }));
    ok(await service.change(change("revoke", fourth)));
    assert.equal((await auth.login({ email: email(4), password })).ok, false);
    const { shopperId } = await db.rewardComplimentaryMembership.findUniqueOrThrow({ where: { id: fourth.grantId } });
    assert.equal(await db.rewardShopperSession.count({ where: { shopperId, revokedAt: null } }), 0);
  });
  await t.test("leap day and exclusive anniversary, no customer, payments, plan, radio or auto-renewal", async () => {
    ms = Date.parse("2028-02-29T12:00:00Z");
    ok(await auth.login({ email: email(1), password }));
    ms = END - 1;
    assert.equal(ok(await auth.login({ email: email(1), password })).expiresAt.getTime(), END);
    assert.equal(Date.parse(ok(await launch.change(change("invite", entries[4]))).invitation.expiresAt), END);
    ms = END;
    assert.deepEqual(await team(), { phase: "ended", slots: ["expired", "revoked", "revoked", "revoked", "expired"] });
    assert.equal((await auth.login({ email: email(1), password })).ok, false);
    assert.equal((await launch.change(change("invite", entries[4]))).ok, false);
    const expired = await view();
    assert.equal(expired.canAssign, false);
    assert.equal(expired.slots[0].status, "expired");
    assert.deepEqual(await Promise.all(infrastructure.map(model => db[model].count())), baseline);
    for (const model of infrastructure.slice(1)) assert.equal(await db[model].count({
      where: { organisationId: { in: [organisationId, other.organisationId] } }
    }), 0, model);
    for (const model of ["rewardShopperStripeCustomerBinding","rewardShopperStripeMembership",
      "rewardShopperStripeCheckoutAttempt","rewardShopperBillingBinding","rewardShopperPaymentEvent",
      "rewardPilotShopperEnrollment"]) assert.equal(await db[model].count(), 0, model);
    await db.session.update({ where: { id: session.id }, data: { revokedAt: clock() } });
    assert.equal((await service.snapshot({ organisationId })).ok, false);
  });
});
