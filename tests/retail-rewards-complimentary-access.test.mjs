import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readCurrentShopperMembership, shopperMembershipAuthorityKey } from "../lib/retail-rewards/shopper-membership-access.mjs";
import { createShopperAuthService, hashShopperInvitationToken } from "../lib/retail-rewards/shopper-auth-service.mjs";
import { hashShopperSessionToken, requireRewardShopperAccess } from "../lib/retail-rewards/shopper-access.mjs";
import { createShopperCheckoutAccess, readShopperCheckoutAdmissionPolicy } from "../lib/retail-rewards/shopper-checkout-admission.mjs";
import { createRewardCheckoutService } from "../lib/retail-rewards/checkout-service.mjs";
import { fixture as checkoutFixture, ACCESS, ENV, SECRET } from "./fixtures/rewards-checkout.mjs";
import { pilotPreviewEnvironment, pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";

const START = Date.parse("2027-03-20T23:00:00.000Z"), END = Date.parse("2028-03-20T23:00:00.000Z");
const TOKEN = "cd".repeat(32), DAY = 86_400_000;

function fixture(at = START) {
  const member = { id: ACCESS.membershipId, shopperId: ACCESS.shopperId, source: "COMPLIMENTARY", status: "ACTIVE",
    startsAt: new Date(START), expiresAt: new Date(END), revokedAt: null, version: 1 };
  const f = { member, env: { ...ENV, RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true" }, now: new Date(at),
    grant: { id: "gift-one", membershipId: member.id, shopperId: member.shopperId, organisationId: "sponsor", revokedAt: null },
    shopper: { id: ACCESS.shopperId, status: "ACTIVE", authVersion: 1 }, locks: [], reads: 0 };
  f.session = { id: ACCESS.sessionId, shopperId: member.shopperId, authVersion: 1,
    tokenHash: hashShopperSessionToken(TOKEN, SECRET), createdAt: new Date(at), expiresAt: new Date(at + DAY), revokedAt: null };
  f.clock = () => f.now;
  f.db = {
    rewardShopperSession: { async findUnique({ where }) {
      return where.tokenHash === f.session.tokenHash ? structuredClone({ ...f.session, shopper: { ...f.shopper, membership: member } }) : null;
    } },
    rewardComplimentaryMembership: { async findUnique({ where }) {
      assert.equal(where.membershipId, member.id);
      const grant = structuredClone(f.grant);
      f.reads++;
      f.afterRead?.();
      return grant;
    } },
    rewardPilotShopperEnrollment: { async findUnique() { return f.enrollment ?? null; } },
    async $queryRaw(parts, ...values) {
      const sql = parts.join("?");
      f.locks.push(sql);
      if (sql.includes('"RewardComplimentaryMembership"')) {
        assert.match(sql, /FOR SHARE/);
        assert.deepEqual(values, [member.id, member.shopperId]);
        return [{ id: f.grant.id }];
      }
      if (sql.includes('"RewardShopperMembership"')) return [{ id: member.id }];
      if (sql.includes('"RewardShopperCredential"')) return [{ shopperId: member.shopperId }];
      if (sql.includes('"RewardShopper"') || sql.includes('"RewardShopperInvitation"')) return [{ id: values[0] }];
      throw new Error("Unexpected lock");
    }
  };
  f.access = (db = f.db, token = TOKEN) => requireRewardShopperAccess({ db, env: f.env, clock: f.clock, token });
  f.read = (lock = false) => readCurrentShopperMembership({ db: f.db, env: f.env, membership: member,
    shopperId: ACCESS.shopperId, now: f.now, clock: f.clock, lock });
  return f;
}

test("complimentary access covers exactly the Malta launch year, including leap day, without a billing provider", async () => {
  for (const [at, granted] of [[START - 1, false], [START, true], [Date.parse("2028-02-29T12:00Z"), true],
    [END - 1, true], [END, false], [END + 1, false]]) {
    const f = fixture(at);
    assert.deepEqual(await f.read(true), granted ? f.member : null);
    const access = await f.access();
    if (granted) assert.deepEqual(access, ACCESS);
    else assert.equal(access.code, "FORBIDDEN");
    if (granted) assert.match(f.locks[0], /RewardComplimentaryMembership/);
  }
  assert.ok(shopperMembershipAuthorityKey({}, "COMPLIMENTARY"));
  assert.notEqual(shopperMembershipAuthorityKey({}, "MANUAL_INTERNAL"), shopperMembershipAuthorityKey({}, "COMPLIMENTARY"));
});

test("the source label alone cannot authorize a different term, missing, revoked or mismatched grant", async () => {
  for (const change of [
    f => { f.grant = null; }, f => { f.grant.revokedAt = f.now; }, f => { f.grant.shopperId = "other-shopper"; },
    f => { f.grant.membershipId = "other-membership"; }, f => { f.member.shopperId = "other-shopper"; },
    f => { f.member.expiresAt = new Date(END + 1); }, f => { f.member.startsAt = new Date(START - 1); },
    f => { f.member.revokedAt = f.now; }, f => { f.member.status = "SUSPENDED"; },
    f => { f.db.rewardComplimentaryMembership.findUnique = async () => { throw new Error("private storage error"); }; }
  ]) {
    const f = fixture();
    change(f);
    assert.equal((await f.access()).code, "FORBIDDEN", change.toString());
  }
  const wrongLock = fixture();
  wrongLock.db.$queryRaw = async () => [{ id: "another-grant" }];
  assert.equal(await wrongLock.read(true), null);
});

test("session checks re-read grants and reject expiry, rehearsal or closure during access", async () => {
  const revoked = fixture();
  revoked.afterRead = () => { revoked.grant.revokedAt = revoked.now; };
  assert.equal((await revoked.access()).code, "FORBIDDEN");
  assert.equal(revoked.reads, 2);
  const late = fixture(END - 1);
  late.afterRead = () => { late.now = new Date(END); };
  assert.equal(await late.read(), null);
  const switched = fixture();
  switched.afterRead = () => Object.assign(switched.env, pilotWindowFixture());
  assert.equal(await switched.read(), null);
  const f = fixture();
  f.env.RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED = "false";
  assert.equal((await f.access()).code, "FEATURE_DISABLED");
});

test("an active pilot window or preview blocks launch sessions even for enrolled shoppers", async () => {
  for (const rehearsal of [pilotWindowFixture, pilotPreviewEnvironment]) {
    const f = fixture();
    assert.deepEqual(await f.access(), ACCESS);
    Object.assign(f.env, rehearsal());
    f.enrollment = { shopperId: ACCESS.shopperId, organisationId: "org-one" };
    assert.equal(shopperMembershipAuthorityKey(f.env, "COMPLIMENTARY"), null);
    assert.equal(await f.read(true), null);
    assert.equal((await f.access()).code, "FORBIDDEN");
    f.member.source = "MANUAL_INTERNAL";
    assert.deepEqual(await f.access(), ACCESS);
  }
});

test("a complimentary shopper never enters subscription checkout, even with sandbox admission enabled", async () => {
  for (const at of [START - 1, START, END]) {
    const f = fixture(at);
    Object.assign(f.env, { RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true",
      RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true", RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED: "true",
      RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: "acct_Sandbox" });
    assert.equal(readShopperCheckoutAdmissionPolicy(f.env).enabled, true);
    const billing = createShopperCheckoutAccess({ db: f.db, env: f.env, clock: f.clock, shopperToken: TOKEN });
    assert.equal((await billing.loadShopper()).code, "FEATURE_DISABLED");
    assert.equal((await f.access()).ok, at === START);
  }
});

test("ordinary invitation acceptance and sign-in issue member sessions, never extending the end date", async () => {
  const f = fixture(), email = "shopper@example.invalid", password = "Synthetic shopper test password";
  const invite = { id: "invite-one", shopperId: f.shopper.id, authVersion: 1, emailCanonical: email,
    tokenHash: hashShopperInvitationToken(TOKEN, SECRET), createdAt: f.now, expiresAt: new Date(START + DAY),
    revokedAt: null, acceptedAt: null };
  f.shopper.status = "DISABLED";
  let credential;
  Object.assign(f.db, {
    $transaction: operation => operation(f.db),
    user: { findFirst: async () => null },
    organisationInvitation: { findFirst: async () => null },
    schoolStudentAccess: { findFirst: async () => null },
    rewardShopperInvitation: { findUnique: async () => structuredClone(invite), update: async ({ data }) => Object.assign(invite, data) },
    rewardShopper: { findUnique: async () => structuredClone(f.shopper), update: async ({ data }) => Object.assign(f.shopper, data) },
    rewardShopperMembership: { findUnique: async () => structuredClone(f.member) },
    rewardShopperCredential: {
      findUnique: async () => credential ? structuredClone({ ...credential, shopper: f.shopper }) : null,
      create: async ({ data }) => { credential = data; }
    }
  });
  f.db.rewardShopperSession.create = async ({ data }) => Object.assign(f.session, data);
  for (const rehearsal of [pilotWindowFixture, pilotPreviewEnvironment]) {
    f.enrollment = { shopperId: ACCESS.shopperId, organisationId: "org-one" };
    const pilot = createShopperAuthService({ db: f.db, env: { ...f.env, ...rehearsal() }, clock: f.clock });
    assert.equal((await pilot.acceptInvite({ token: TOKEN, password })).code, "INVITATION_UNAVAILABLE");
    assert.equal(invite.acceptedAt, null);
    assert.equal(credential, undefined);
  }
  f.enrollment = null;
  const auth = createShopperAuthService({ db: f.db, env: f.env, clock: f.clock });
  const accepted = await auth.acceptInvite({ token: TOKEN, password });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.checkoutOnly, undefined);
  assert.equal(+accepted.expiresAt, START + DAY);
  assert.deepEqual(await f.access(f.db, accepted.rawSessionToken), ACCESS);
  f.now = new Date(END - 60_000);
  const login = await auth.login({ email, password });
  assert.equal(login.ok, true);
  assert.equal(login.checkoutOnly, undefined);
  assert.equal(+login.expiresAt, END);
  assert.deepEqual(await f.access(f.db, login.rawSessionToken), ACCESS);
  assert.equal(f.locks.filter(sql => sql.includes("RewardComplimentaryMembership")).length, 2);
  f.now = new Date(END);
  assert.equal((await f.access(f.db, login.rawSessionToken)).ok, false);
  assert.equal((await auth.login({ email, password })).code, "AUTH_FAILED");
});

// Extend the shared cashier fixture with one public offer outside the sponsor
// and the same session and grant delegates used by the sign-in tests.
function setupCheckout() {
  const f = fixture(END - 60_000), shop = checkoutFixture();
  const startsAt = new Date(END - DAY), expiresAt = new Date(END + DAY);
  shop.now = f.now;
  shop.context.session.expiresAt = expiresAt;
  for (const row of [shop.data.grants[0], shop.data.staff[0]]) Object.assign(row, { startsAt, expiresAt });
  shop.data.shoppers[0].membership = f.member;
  shop.data.enrollments = [];
  shop.data.claims = [];
  shop.data.tokens = [];
  const snapshot = shop.data.snapshots[0], organisationId = snapshot.organisationId;
  Object.assign(snapshot.terms, { startsAt: startsAt.toISOString(), endsAt: expiresAt.toISOString() });
  const profile = { id: "profile-one", organisationId, locationId: "shop-one", publicSlug: "home-shop",
    displayName: "Public Home Shop", description: "", locality: "Sliema", countryCode: "MT", status: "PUBLISHED",
    networkOptIn: true, publishedAt: startsAt, revokedAt: null, location: { id: "shop-one", organisationId, status: "ACTIVE" } };
  const listing = { id: "listing-one", organisationId, offerId: snapshot.offerId, publicSlug: "home-offer",
    revision: snapshot.revision, publishedSnapshot: snapshot, discoverable: true, approvedAt: startsAt, revokedAt: null,
    offer: { ...shop.data.offers[0], publishedRevision: snapshot.revision, publishedStartsAt: startsAt, publishedEndsAt: expiresAt,
      locations: [{ organisationId, offerId: snapshot.offerId, locationId: "shop-one", scope: "PUBLISHED" }] } };
  assert.notEqual(organisationId, f.grant.organisationId);
  const delegates = {
    rewardPublicShopProfile: { findFirst: async () => profile, findUnique: async () => profile },
    rewardOfferDiscovery: { findMany: async () => [listing], findUnique: async () => listing },
    rewardShopperSession: f.db.rewardShopperSession, rewardComplimentaryMembership: f.db.rewardComplimentaryMembership
  };
  const db = { ...shop.db, ...delegates, $transaction: (operation, options) => shop.db.$transaction(tx =>
    operation({ ...tx, ...delegates, async $queryRaw(parts, ...values) {
      if (parts[0].includes("RewardComplimentaryMembership")) return f.db.$queryRaw(parts, ...values);
      if (parts[0].includes("RewardOfferDiscovery") || parts[0].includes("RewardPublicShopProfile")) return [{ id: values[0] }];
      return tx.$queryRaw(parts, ...values);
    } }), options) };
  const service = createRewardCheckoutService({ db, env: f.env, clock: f.clock, loadShopper: f.access,
    loadContext: async () => structuredClone(shop.context) });
  return { f, shop, service };
}

test("cross-shop vouchers stop at expiry, revocation or a switch to rehearsal", async () => {
  for (const change of ["redeem", "revoke", "expire", "expireBeforeCommit", "window", "preview"]) {
    const { f, shop, service } = setupCheckout();
    const issued = await service.claim({ shopSlug: "home-shop", offerSlug: "home-offer", expectedRevision: 1, idempotencyKey: randomUUID() });
    assert.equal(issued.ok, true, JSON.stringify(issued));
    assert.equal(Date.parse(issued.claim.expiresAt), END);
    const code = await service.credential(issued.claim.id);
    assert.equal(code.ok, true, JSON.stringify(code));
    assert.equal(Date.parse(code.tokenExpiresAt), END);
    assert.ok(f.locks.some(sql => sql.includes("RewardComplimentaryMembership")));
    if (change === "revoke") f.grant.revokedAt = f.now;
    if (change === "expire") f.now = new Date(END);
    if (change === "expireBeforeCommit") shop.afterWrite = () => { f.now = new Date(END); };
    if (change === "window" || change === "preview") {
      shop.data.enrollments.push({ shopperId: ACCESS.shopperId, organisationId: "org-one" });
      Object.assign(f.env, change === "window" ? pilotWindowFixture() : pilotPreviewEnvironment());
      assert.equal((await service.credential(issued.claim.id)).ok, false);
      assert.equal((await service.validate({ locationId: shop.input.locationId, token: code.token })).ok, false);
    }
    const result = await service.redeem({ ...shop.input, token: code.token });
    assert.equal(result.ok, change === "redeem", JSON.stringify(result));
    assert.equal(shop.data.receipts.length, change === "redeem" ? 1 : 0);
    assert.equal((await service.wallet()).ok, change === "redeem");
  }
});
