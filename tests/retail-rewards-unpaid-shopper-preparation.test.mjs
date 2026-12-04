import assert from "node:assert/strict";
import test from "node:test";
import { unpaidShopperPreparationIsClosed, authorizeUnpaidShopperPreparationSession,
  unpaidShopperInspectInputSchema, unpaidShopperPrepareInputSchema, unpaidShopperInvitationInputSchema,
  unpaidShopperInvitationResultSchema, unpaidShopperStripeConfigSchema } from "../lib/retail-rewards/unpaid-shopper-preparation-contracts.mjs";
import { createUnpaidShopperPreparationService } from "../lib/retail-rewards/unpaid-shopper-preparation-service.mjs";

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
  for (const key of ["RUVANAS_RETAIL_REWARDS_ENABLED", "RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED", "RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED", "RUVANAS_RETAIL_REWARDS_FUTURE_ENABLED"]) {
    for (const value of ["true", "FALSE", "0", "", false, null]) assert.equal(unpaidShopperPreparationIsClosed({ ...env(), [key]: value }), false, `${key} ${value}`);
    assert.equal(unpaidShopperPreparationIsClosed({ ...env(), [key]: "false" }), true);
  }
  assert.equal(unpaidShopperPreparationIsClosed({ ...env(), RUVANAS_PRIVATE_PREVIEW_ENABLED: "0" }), false);
  assert.equal(unpaidShopperPreparationIsClosed({}), false);
});

test("inputs normalize new identity only and reject privilege, payment and unknown fields", () => {
  assert.equal(unpaidShopperPrepareInputSchema.parse({ ...prepare(), email: " Unpaid@Example.Invalid " }).email, "unpaid@example.invalid");
  for (const patch of [{ accountId: "acct_injected" }, { shopperId: "existing" }, { status: "ACTIVE" }, { membership: true },
    { confirmCreate: false }, { customerId: "cus_../unsafe" }, { displayName: "a".repeat(81) }, { displayName: "Unsafe\0name" }]) {
    assert.equal(unpaidShopperPrepareInputSchema.safeParse({ ...prepare(), ...patch }).success, false);
  }
  assert.equal(unpaidShopperInspectInputSchema.safeParse({ organisationId: "shop-one", email: "other@example.invalid" }).success, false);
  assert.equal(unpaidShopperInvitationInputSchema.safeParse({ organisationId: "shop-one", shopperId: "shopper-one", confirmIssue: true }).success, true);
  assert.equal(unpaidShopperInvitationInputSchema.safeParse({ organisationId: "shop-one", shopperId: "shopper-one", confirmIssue: true, expiresAt: "2099-01-01" }).success, false);
  assert.equal(unpaidShopperStripeConfigSchema.safeParse({ accountId: "acct_one", priceId: "price_one", productId: "prod_one", currency: "EUR", unitAmountMinor: 100 }).success, true);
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
