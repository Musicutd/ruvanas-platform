import assert from "node:assert/strict";
import test from "node:test";
import { unpaidShopperPreparationIsClosed, authorizeUnpaidShopperPreparationSession,
  unpaidShopperInspectInputSchema, unpaidShopperPrepareInputSchema, unpaidShopperInvitationInputSchema,
  unpaidShopperInvitationResultSchema, unpaidShopperStripeConfigSchema } from "../lib/retail-rewards/unpaid-shopper-preparation-contracts.mjs";
import { createUnpaidShopperPreparationService } from "../lib/retail-rewards/unpaid-shopper-preparation-service.mjs";
import { FREE_MERCHANT_SETUP_LIMITS } from "../lib/retail-rewards/free-merchant-setup-contracts.mjs";

const NOW = new Date("2026-12-03T12:00:00.000Z");
const env = () => ({ NODE_ENV: "test", RUVANAS_PRIVATE_PREVIEW_ENABLED: "1", RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: "admin@example.invalid",
  RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: "admin@example.invalid", RUVANAS_PUBLIC_URL: "http://127.0.0.1:3999",
  RUVANAS_PUBLIC_COMING_SOON_URL: "https://public.example.invalid/", RUVANAS_RETAIL_REWARDS_ENABLED: "false" });
const session = () => ({ id: "session-one", userId: "admin-one", authMethod: "PREVIEW_PASSWORD", revokedAt: null,
  createdAt: new Date(+NOW - 3600000), lastSeenAt: new Date(+NOW - 1000), expiresAt: new Date(+NOW + 3600000), activeOrganisation: null,
  user: { id: "admin-one", email: "admin@example.invalid", role: "SUPER_ADMIN", privatePreviewAccess: {
    userId: "admin-one", enabled: true, passwordEnabled: true, organisationId: null, expiresAt: null, pillars: [] } } });
const prepare = () => ({ organisationId: "shop-one", displayName: "Unpaid test shopper", email: "unpaid@example.invalid", customerId: "cus_fixture", confirmCreate: true });

test("preparation requires preview and every Rewards enabled switch closed, including future flags", () => {
  assert.equal(unpaidShopperPreparationIsClosed(env()), true);
  assert.equal(unpaidShopperPreparationIsClosed({ ...env(), RUVANAS_RETAIL_REWARDS_ENABLED: undefined }), true);
  for (const key of ["RUVANAS_PUBLIC_REGISTRATION_ENABLED", "RUVANAS_RETAIL_REWARDS_ENABLED", "RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED",
    "RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED", "RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED", "RUVANAS_RETAIL_REWARDS_FUTURE_ENABLED"]) {
    for (const value of ["true", "FALSE", "0", "", false, null]) assert.equal(unpaidShopperPreparationIsClosed({ ...env(), [key]: value }), false, `${key} ${value}`);
    assert.equal(unpaidShopperPreparationIsClosed({ ...env(), [key]: "false" }), true);
  }
  assert.equal(unpaidShopperPreparationIsClosed({ ...env(), RUVANAS_PRIVATE_PREVIEW_ENABLED: "0" }), false);
  assert.equal(unpaidShopperPreparationIsClosed({}), false);
});

test("inputs normalize new identity only and reject privilege, payment and unknown fields", () => {
  assert.equal(unpaidShopperPrepareInputSchema.parse({ ...prepare(), email: " Unpaid@Example.Invalid " }).email, "unpaid@example.invalid");
  for (const patch of [{ accountId: "acct_injected" }, { shopperId: "existing" }, { status: "ACTIVE" }, { membership: true },
    { freeMerchant: true }, { confirmCreate: false }, { customerId: "cus_../unsafe" }, { displayName: "J" },
    { displayName: "a".repeat(81) }, { displayName: "Unsafe\0name" }]) {
    assert.equal(unpaidShopperPrepareInputSchema.safeParse({ ...prepare(), ...patch }).success, false);
  }
  assert.equal(unpaidShopperInspectInputSchema.safeParse({ organisationId: "shop-one", email: "other@example.invalid" }).success, false);
  assert.equal(unpaidShopperInvitationInputSchema.safeParse({ organisationId: "shop-one", shopperId: "shopper-one", confirmIssue: true }).success, true);
  assert.equal(unpaidShopperInvitationInputSchema.safeParse({ organisationId: "shop-one", shopperId: "shopper-one", confirmIssue: true, expiresAt: "2099-01-01" }).success, false);
  assert.equal(unpaidShopperStripeConfigSchema.safeParse({ accountId: "acct_one", priceId: "price_one", productId: "prod_one", currency: "EUR", unitAmountMinor: 100 }).success, true);
});

// A returning shop can already have an accepted manual shopper. Inspection
// must validate that history without converting or listing it for Stripe.
function freeShop() {
  const organisationId = "shop-one", shopperId = "manual-one", ownerUserId = "owner", locationId = "location";
  const config = { ...env(), RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: JSON.stringify([organisationId]) };
  const participation = { id: "free-one", organisationId, status: "ACTIVE", version: 2, policyVersion: 1,
    startsAt: new Date(+NOW - 60000), expiresAt: null, revokedAt: null, ...FREE_MERCHANT_SETUP_LIMITS };
  const origin = { actorUserId: "admin-one", details: { ownerUserId, locationId, participationId: participation.id, audioChanged: false } };
  const prepared = { actorUserId: "admin-one", entityId: shopperId, details: { shopperId, status: "DISABLED", accessGranted: false } };
  const owner = { userId: ownerUserId, organisationId, role: "OWNER", user: { id: ownerUserId, role: "OWNER", privatePreviewAccess: null } };
  const db = {
    $transaction: operation => operation(db),
    $queryRaw: async parts => [{ id: parts.join("").includes('FROM "Session"') ? "session-one" : "admin-one" }],
    session: { findUnique: async () => session() },
    organisation: { findUnique: async ({ select }) => {
      assert.equal(select.subscription, undefined);
      return { id: organisationId, name: "Free test shop" };
    } },
    organisationMember: { findFirst: async () => owner },
    location: { findFirst: async () => ({ id: locationId, organisationId }) },
    rewardProgram: { findUnique: async () => ({ id: "program", organisationId, status: "ACTIVE" }) },
    rewardMerchantParticipation: { findUnique: async () => participation },
    rewardMerchantParticipationAudit: { findMany: async () => [
      { actorUserId: "admin-one", version: 1, action: "PREPARED", fromStatus: null, toStatus: "PENDING" },
      { actorUserId: "admin-one", version: 2, action: "ACTIVATED", fromStatus: "PENDING", toStatus: "ACTIVE" }] },
    rewardShopperSetup: { findMany: async () => [{ organisationId, shopperId, createdByUserId: "admin-one", createdAt: NOW,
      shopper: { id: shopperId, status: "ACTIVE" } }] },
    rewardPilotShopperEnrollment: { findMany: async () => [{ shopperId, organisationId }] },
    auditLog: { findMany: async ({ where }) => {
      assert.equal(where.organisationId, organisationId);
      if (where.action === "FREE_REWARDS_MERCHANT_PREPARED") return [origin];
      if (where.action === "DORMANT_SHOPPER_PREPARED") return [prepared];
      if (where.action === "STRIPE_UNPAID_SHOPPER_PREPARED") return [];
      throw new Error("Unexpected audit lookup");
    } }
  };
  const service = createUnpaidShopperPreparationService({ db, env: config, loadSession: async () => session(), clock: () => NOW });
  return { db, config, participation, origin, prepared, owner, inspect: () => service.inspect({ organisationId }) };
}

test("independent shops with an existing manual shopper can inspect unpaid setup before Stripe is configured", async () => {
  const saved = await freeShop().inspect();
  assert.equal(saved.ok, true, saved.code);
  assert.equal(saved.freeMerchant, true);
  assert.equal(saved.configurationReady, false);
  assert.deepEqual(saved.shoppers, []);
});

test("unpaid setup requires an approved independent shop, original owner and consistent shopper history", async () => {
  for (const change of [
    f => { delete f.config.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS; },
    f => { f.config.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = '["another-shop"]'; },
    f => { f.participation.status = "SUSPENDED"; },
    f => { f.participation.revokedAt = NOW; },
    f => { f.participation.expiresAt = NOW; },
    f => { f.participation.startsAt = new Date(+NOW + 1); },
    f => { f.origin.details.audioChanged = true; },
    f => { f.origin.details.ownerUserId = "different-owner"; },
    f => { f.db.rewardMerchantParticipationAudit.findMany = async () => []; },
    f => { f.db.location.findFirst = async () => null; },
    f => { f.owner.user.privatePreviewAccess = { userId: "owner" }; },
    f => { f.prepared.details.accessGranted = true; },
    f => { f.db.rewardPilotShopperEnrollment.findMany = async () => [{ organisationId: "other", shopperId: "manual-one" }]; }
  ]) {
    const f = freeShop(); change(f);
    assert.equal((await f.inspect()).code, "PREPARATION_UNAVAILABLE", String(change));
  }
});

test("ordinary current Super Admin authority is mandatory", () => {
  assert.equal(authorizeUnpaidShopperPreparationSession(session(), NOW, env()).ok, true);
  for (const mutate of [s => s.user.role = "OWNER", s => s.authMethod = "PREVIEW_LOGIN_CODE", s => s.revokedAt = NOW,
    s => s.expiresAt = NOW, s => s.user.id = "another", s => s.user.privatePreviewAccess.enabled = false]) {
    const current = session(); mutate(current);
    assert.equal(authorizeUnpaidShopperPreparationSession(current, NOW, env()).ok, false);
  }
});

test("closed policy and missing login deny every operation before database/provider activity", async () => {
  for (const configuration of [{ env: { ...env(), RUVANAS_RETAIL_REWARDS_CHECKOUT_ENABLED: "true" }, loadSession: async () => session() },
    { env: env(), loadSession: async () => null }]) {
    let touched = 0;
    const service = createUnpaidShopperPreparationService({ ...configuration, clock: () => NOW,
      db: new Proxy({}, { get() { touched++; throw new Error("must not touch database"); } }),
      provider: { inspectCustomer() { touched++; throw new Error("must not touch provider"); } } });
    assert.equal((await service.inspect({ organisationId: "shop-one" })).ok, false);
    assert.equal((await service.prepare(prepare())).ok, false);
    assert.equal((await service.issueInvitation({ organisationId: "shop-one", shopperId: "shopper-one", confirmIssue: true })).ok, false);
    assert.equal(touched, 0);
  }
});

test("invitation DTO confines token to one-time response and never claims membership", () => {
  const result = { ok: true, organisationId: "shop-one", shopperId: "shopper-one", invitationToken: "a".repeat(64),
    invitationExpiresAt: new Date(+NOW + 1800000).toISOString(), checkedAt: NOW.toISOString(), checkoutOnly: true };
  assert.equal(unpaidShopperInvitationResultSchema.safeParse(result).success, true);
  assert.equal(unpaidShopperInvitationResultSchema.safeParse({ ...result, membershipGranted: true }).success, false);
  assert.equal(unpaidShopperInvitationResultSchema.safeParse({ ...result, tokenHash: "b".repeat(64) }).success, false);
  for (const patch of [{ checkedAt: undefined }, { checkedAt: "invalid" }, { checkedAt: result.invitationExpiresAt },
    { checkedAt: new Date(+NOW - 1).toISOString() }, { checkedAt: new Date(+NOW + 1800001).toISOString() }]) {
    assert.equal(unpaidShopperInvitationResultSchema.safeParse({ ...result, ...patch }).success, false);
  }
});
