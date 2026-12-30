import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readCurrentShopperMembership, shopperMembershipAuthorityKey } from "../lib/retail-rewards/shopper-membership-access.mjs";
import { createShopperAuthService, hashShopperInvitationToken } from "../lib/retail-rewards/shopper-auth-service.mjs";
import { hashShopperSessionToken, requireRewardShopperAccess, requireRewardShopperSavingsAccess } from "../lib/retail-rewards/shopper-access.mjs";
import { createShopperSavingsService } from "../lib/retail-rewards/shopper-savings-service.mjs";
import { createShopperSavingsHttp } from "../lib/retail-rewards/shopper-savings-http.mjs";
import { safeShopperSavingsSnapshot } from "../lib/retail-rewards/shopper-savings-contracts.mjs";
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

function savingsFixture(at = START + DAY, statementClock) {
  const f = fixture(at);
  f.paymentsRead = 0;
  f.membershipReads = [];
  f.coverage = { id: ACCESS.membershipId, shopperId: ACCESS.shopperId, createdAt: new Date(START - DAY) };
  f.db.rewardShopperMembership = { async findUnique(query) {
    f.membershipReads.push(query);
    f.beforeCoverage?.();
    return f.coverage;
  } };
  f.receipts = [];
  f.db.rewardRedemption = { async findMany() { return f.receipts; } };
  f.add = (currency, discountMinor, reversed = false) => {
    const id = "receipt-" + f.receipts.length, claimId = "claim-" + f.receipts.length;
    const scope = { organisationId: "another-shop", offerId: "offer-one", shopperId: ACCESS.shopperId, locationId: "shop-one" };
    f.receipts.push({ ...scope, claimId, id, claim: { id: claimId, ...scope }, currency, discountMinor,
      occurredAt: new Date(START), reversal: reversed ? { redemptionId: id, organisationId: scope.organisationId, occurredAt: f.now } : null });
  };
  const loadShopper = () => requireRewardShopperSavingsAccess({ db: f.db, clock: f.clock, token: TOKEN, env: f.env });
  const service = createShopperSavingsService({ db: f.db, env: f.env, clock: statementClock ?? f.clock, loadShopper,
    readStripeHistory: () => { f.paymentsRead++; throw new Error("No billing calls for a free membership"); } });
  f.inspect = service.inspect;
  const http = createShopperSavingsHttp({ env: f.env, authorize: loadShopper,
    rateLimit: async () => ({ allowed: true }), loadService: async () => service });
  f.request = () => http.inspect(new Request("https://example.invalid/api/rewards/savings"));
  return f;
}

test("complimentary savings use scoped receipts, exclude reversals and never expose grant or shopper details", async () => {
  const f = savingsFixture();
  assert.deepEqual(await f.access(), ACCESS);
  f.add("EUR", 600); f.add("EUR", 650); f.add("USD", 100); f.add("EUR", 5000, true);
  const response = await f.request();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  const checkedAt = f.now.toISOString();
  assert.deepEqual(await response.json(), { ok: true, checkedAt, period: { kind: "ALL_TIME", through: checkedAt },
    paymentEvidence: "COMPLIMENTARY", currencies: [
      { currency: "EUR", couponSavingsMinor: 1250, netBenefitMinor: 1250, subscriptionPaidMinor: 0, valuedRedemptions: 2, unvaluedRedemptions: 0 },
      { currency: "USD", couponSavingsMinor: 100, netBenefitMinor: 100, subscriptionPaidMinor: 0, valuedRedemptions: 1, unvaluedRedemptions: 0 }
    ] });
  assert.deepEqual(f.membershipReads, [{ where: { id: ACCESS.membershipId, shopperId: ACCESS.shopperId, source: "COMPLIMENTARY",
    shopper: { is: { billingBinding: null, stripeCustomerBinding: null } } },
    select: { id: true, shopperId: true, createdAt: true } }]);
  assert.equal(f.paymentsRead, 0);
});

test("free savings before the first receipt, after a correction and with an unvalued redemption", async () => {
  const f = savingsFixture();
  for (const add of [false, true]) {
    if (add) f.add("EUR", 600, true);
    const empty = await f.inspect();
    assert.equal(empty.paymentEvidence, "COMPLIMENTARY");
    assert.deepEqual(empty.currencies, []);
    assert.equal("history" in empty, false);
  }
  f.add("EUR", 600); f.add("EUR", null); f.add("GBP", 0);
  const result = await f.inspect();
  assert.deepEqual(result.currencies.map(row => [row.currency, row.subscriptionPaidMinor, row.couponSavingsMinor, row.netBenefitMinor]),
    [["EUR", 0, 600, null], ["GBP", 0, 0, 0]]);
  assert.equal(f.paymentsRead, 0);
});

test("unverified fee coverage never converts unknown payments into zero or hides a valid discount", async () => {
  for (const change of [
    f => { f.coverage = null; }, f => { f.coverage.shopperId = "another-shopper"; },
    f => { f.coverage.id = "another-member"; }, f => { f.coverage.createdAt = new Date(START + 1); },
    f => { f.coverage.createdAt = new Date(NaN); }, f => { f.receipts[0].occurredAt = new Date(START - 1); },
    f => { f.beforeCoverage = () => { throw new Error("read unavailable"); }; }
  ]) {
    const f = savingsFixture();
    f.add("EUR", 600); change(f);
    const result = await f.inspect();
    assert.equal(result.paymentEvidence, "UNAVAILABLE");
    assert.equal(result.currencies[0].couponSavingsMinor, 600);
    assert.equal(result.currencies[0].subscriptionPaidMinor, null);
    assert.equal(result.currencies[0].netBenefitMinor, null);
    assert.equal(f.paymentsRead, 0);
  }
});

test("complimentary statement rejects invalid grants, changed sources, closure and revocation during the read", async () => {
  for (const change of [
    f => { f.grant = null; }, f => { f.grant.shopperId = "unrelated"; },
    f => { f.beforeCoverage = () => { f.grant.revokedAt = f.now; }; },
    f => { f.beforeCoverage = () => { f.member.source = "MANUAL_INTERNAL"; }; },
    f => { f.beforeCoverage = () => { f.env.RUVANAS_RETAIL_REWARDS_ENABLED = "false"; }; },
    f => { f.beforeCoverage = () => { f.now = new Date(END); }; }
  ]) {
    const f = savingsFixture(END - 1); change(f);
    const result = await f.inspect();
    assert.equal(result.ok, false);
    assert.equal("currencies" in result || "paymentEvidence" in result, false);
    assert.equal(f.paymentsRead, 0);
  }
});

test("the entire statement is withheld if the term ends just after the last session check", async () => {
  for (const coverage of [true, false]) {
    // The session still passes at 23:59:59.999 in Malta. The final statement
    // clock sees midnight, even if checking the fee waiver was inconclusive.
    const times = [END - 1, END - 1, END];
    const f = savingsFixture(END - 1, () => new Date(times.shift()));
    if (!coverage) f.coverage = null;
    f.add("EUR", 600);
    const response = await f.request();
    assert.equal(response.status, 403);
    const body = await response.json();
    assert.equal(body.code, "FORBIDDEN");
    assert.equal("currencies" in body || "paymentEvidence" in body || "history" in body, false);
    assert.equal(f.paymentsRead, 0);
  }
});

test("a complimentary statement cannot start before launch even if the session clock is ahead", async () => {
  const f = savingsFixture(START, () => new Date(START - 1));
  assert.equal((await f.request()).status, 403);
  assert.deepEqual(f.membershipReads, []);
});

test("only a zero-fee, internally consistent complimentary snapshot within the fixed term is accepted", async () => {
  for (const at of [START, Date.parse("2028-02-29T11:00:00Z"), END - 1]) {
    const f = savingsFixture(at);
    f.add("EUR", 600);
    const valid = await f.inspect();
    assert.equal(valid.paymentEvidence, "COMPLIMENTARY");
    assert.deepEqual(safeShopperSavingsSnapshot(valid), valid);
    for (const bad of [{ subscriptionPaidMinor: 1, netBenefitMinor: 599 }, { netBenefitMinor: 0 },
      { subscriptionPaidMinor: null, netBenefitMinor: null }, { valuedRedemptions: 0, couponSavingsMinor: 0, netBenefitMinor: 0 }]) {
      assert.equal(safeShopperSavingsSnapshot({ ...valid, currencies: [{ ...valid.currencies[0], ...bad }] }), null);
    }
    for (const boundary of [START - 1, END]) {
      const checkedAt = new Date(boundary).toISOString();
      assert.equal(safeShopperSavingsSnapshot({ ...valid, checkedAt, period: { kind: "ALL_TIME", through: checkedAt } }), null);
    }
    assert.equal(safeShopperSavingsSnapshot({ ...valid, grantId: "private" }), null);
  }
});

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
