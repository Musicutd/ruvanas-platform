import assert from "node:assert/strict";
import test from "node:test";
import { freeMerchantWorkspace } from "../lib/retail-rewards/free-merchant-navigation.mjs";
import { FREE_MERCHANT_SETUP_LIMITS } from "../lib/retail-rewards/free-merchant-setup-contracts.mjs";
import { loginLandingRoute } from "../lib/login-routing.mjs";
import { resolveEntitlements } from "../lib/entitlements.mjs";
const NOW = new Date("2026-12-07T12:00:00Z"), user = { id: "owner-1", role: "OWNER" }, enabled = { RUVANAS_RETAIL_REWARDS_ENABLED: "true" };
const membership = () => ({ id: "member-1", userId: user.id, role: "OWNER", organisationId: "org-1", organisation: {
  id: "org-1", name: "Synthetic Free Shop", subscription: null, rewardProgram: { organisationId: "org-1", status: "ACTIVE" },
  rewardMerchantParticipation: { id: "participation-1", organisationId: "org-1", status: "ACTIVE", policyVersion: 1, version: 1,
    startsAt: new Date(+NOW - 60_000), expiresAt: null, revokedAt: null, ...FREE_MERCHANT_SETUP_LIMITS }
} });
const radioSubscription = (status = "ACTIVE") => ({ id: "subscription-1", organisationId: "org-1", status,
  currentPeriodEnd: new Date(+NOW + 86400000), billingContract: null,
  plan: { code: "RETAIL_START", active: true, productFamily: "RETAIL", stationLimit: 1, storageLimitGb: 5,
    listenerLimit: 100, maxBitrateKbps: 128, retailRadioEnabled: true } });
test("ordinary free-shop home works without a subscription or checkout and follows Rewards gating", () => {
  const value = freeMerchantWorkspace(membership(), user, {}, NOW);
  assert.equal(value.enabled, false); assert.match(value.message, /no Retail Radio subscription/);
  assert.equal(freeMerchantWorkspace(membership(), user, enabled, NOW).enabled, true);
  assert.equal(loginLandingRoute({ role: "OWNER", hasMembership: true, freeRewardsMerchant: true }), "/dashboard");
  assert.equal(loginLandingRoute({ role: "OWNER", hasMembership: false, freeRewardsMerchant: true }), "/register");
  assert.equal(loginLandingRoute({ role: "SUPER_ADMIN", freeRewardsMerchant: true }), "/admin/stations");
  assert.equal(loginLandingRoute({ role: "STUDENT", freeRewardsMerchant: true }), "/school-student");
});
test("paid tenants, foreign projections, malformed data and arbitrary roles retain their existing product route", () => {
  for (const change of [m => { m.organisation.subscription = radioSubscription(); }, m => { delete m.organisation.subscription; },
    m => { m.organisation.rewardMerchantParticipation.organisationId = "foreign"; }, m => { m.userId = "foreign"; },
    m => { m.organisationId = "foreign"; }, m => { m.role = "STUDENT"; },
    m => { m.organisation.rewardMerchantParticipation.policyVersion = 2; }, m => { m.organisation.rewardMerchantParticipation.version = 0; }]) {
    const m = membership(); change(m); assert.equal(freeMerchantWorkspace(m, user, enabled, NOW), null);
  }
  assert.equal(freeMerchantWorkspace(membership(), { ...user, role: "SUPER_ADMIN" }, enabled, NOW), null);
  assert.equal(loginLandingRoute({ role: "OWNER", hasMembership: true }), "/dashboard/account?reason=service-activation");
});
test("cancelled radio or an expired payment grace period does not put free Rewards behind media activation", () => {
  for (const subscription of [radioSubscription("CANCELLED"), { ...radioSubscription("PAST_DUE"),
    billingContract: { graceEndsAt: new Date(+NOW - 1) } }]) {
    const m = membership(); m.organisation.subscription = subscription;
    const workspace = freeMerchantWorkspace(m, user, enabled, NOW);
    assert.equal(workspace.enabled, true);
    const entitlements = resolveEntitlements(subscription, NOW);
    assert.equal(entitlements.serviceEnabled, false);
    assert.equal(loginLandingRoute({ role: "OWNER", hasMembership: true, freeRewardsMerchant: Boolean(workspace), entitlements }), "/dashboard");
    assert.equal(freeMerchantWorkspace(m, user, {}, NOW).enabled, false);
  }
});
test("genuine active and current trial media keep their product navigation", () => {
  for (const status of ["ACTIVE", "TRIAL"]) {
    const m = membership(); m.organisation.subscription = radioSubscription(status);
    assert.equal(freeMerchantWorkspace(m, user, enabled, NOW), null);
    assert.equal(loginLandingRoute({ role: "OWNER", hasMembership: true,
      entitlements: resolveEntitlements(m.organisation.subscription, NOW) }), "/dashboard/retail");
  }
});
test("pending, suspended, closed, expired, future and disabled-program merchants receive no functional navigation", () => {
  for (const change of [m => { m.organisation.rewardMerchantParticipation.status = "PENDING"; },
    m => { Object.assign(m.organisation.rewardMerchantParticipation, { status: "SUSPENDED", revokedAt: NOW }); },
    m => { Object.assign(m.organisation.rewardMerchantParticipation, { status: "CLOSED", revokedAt: NOW }); },
    m => { m.organisation.rewardMerchantParticipation.expiresAt = NOW; },
    m => { m.organisation.rewardMerchantParticipation.startsAt = new Date(+NOW + 1); },
    m => { m.organisation.rewardProgram.status = "DISABLED"; }, m => { m.organisation.rewardProgram.organisationId = "foreign"; }]) {
    const m = membership(); change(m); assert.equal(freeMerchantWorkspace(m, user, enabled, NOW).enabled, false);
  }
  assert.equal(freeMerchantWorkspace(membership(), user, { RUVANAS_RETAIL_REWARDS_ENABLED: "TRUE" }, NOW).enabled, false);
});
