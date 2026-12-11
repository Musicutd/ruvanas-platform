import assert from "node:assert/strict";
import test from "node:test";
import { resolveRewardsEntitlements } from "../lib/retail-rewards/entitlements.mjs";
import { requireRetailRewardsAccess } from "../lib/retail-rewards/access.mjs";
import { createRewardsDatabaseAdapter } from "../lib/retail-rewards/database-adapter.mjs";
import { resolveEntitlements } from "../lib/entitlements.mjs";
import { rewardsMerchantAuthority, sameRewardsMerchantAuthority, rewardsMerchantDeadline,
  lockRewardsMerchantAuthority } from "../lib/retail-rewards/merchant-authority.mjs";

const now = new Date("2026-12-07T10:00:00Z"), start = new Date("2026-12-01T10:00:00Z"), end = new Date("2027-01-01T10:00:00Z");
const limits = { activeOffers: 10, locations: 1, staffSeats: 3, monthlyRedemptions: 1000,
  analyticsRetentionDays: 90, exportEnabled: true, brandingEnabled: false };
function fixture() {
  const member = { id: "member", userId: "owner", organisationId: "org", role: "OWNER" };
  const context = { user: { id: "owner" }, session: { id: "session", userId: "owner", activeOrganisationId: "org",
    expiresAt: end, revokedAt: null, authMethod: "PASSWORD" }, membership: { ...member,
    organisation: { id: "org", subscription: null } }, memberships: [member] };
  const participation = { id: "free", organisationId: "org", status: "ACTIVE", policyVersion: 1,
    version: 2, startsAt: start, expiresAt: null, revokedAt: null, limits: { ...limits } };
  const state = { participation, grant: null, program: { id: "program", organisationId: "org", status: "ACTIVE" } };
  const input = { organisationId: "org", subscription: null, ...state, action: "MANAGE_OFFERS", now };
  const dependencies = { env: { RUVANAS_RETAIL_REWARDS_ENABLED: "true" }, clock: () => now,
    loadContext: async () => context, loadRewardsState: async scope => {
      assert.deepEqual(scope, { organisationId: "org", subscriptionId: context.membership.organisation.subscription?.id ?? null }); return state;
    }, loadStaffGrants: async () => [], loadLocation: async ({ locationId }) => ({ id: locationId, organisationId: "org", status: "ACTIVE" }) };
  return { context, participation, state, input, dependencies };
}
function legacy(f) {
  const subscription = { id: "sub", organisationId: "org", status: "ACTIVE", plan: { code: "RETAIL_START", active: true, retailRadioEnabled: true } };
  f.input.subscription = subscription; f.context.membership.organisation.subscription = subscription;
  f.input.grant = f.state.grant = { id: "old-grant", organisationId: "org", subscriptionId: "sub", capability: "RETAIL_REWARDS",
    source: "MANUAL_INTERNAL", tier: "REWARDS_STARTER", status: "ACTIVE", startsAt: start, expiresAt: end, revokedAt: null, limits };
  return subscription;
}

test("free owner manages Rewards with no radio subscription and no audio entitlement", async () => {
  const f = fixture(), before = resolveEntitlements(null, now);
  for (const action of ["READ", "MANAGE_OFFERS", "PUBLISH_OFFERS", "VIEW_INSIGHTS", "EXPORT", "MANAGE_STAFF"]) {
    const result = await requireRetailRewardsAccess({ action }, f.dependencies);
    assert.equal(result.ok, true, action); assert.equal(result.tier, "FREE_REWARDS");
  }
  assert.deepEqual(resolveEntitlements(null, now), before);
  assert.equal(before.retailRadioEnabled, false);
  assert.equal(f.context.membership.organisation.subscription, null);
  assert.equal(rewardsMerchantDeadline(f.state), null);
});

test("radio cancellation or expiry does not remove explicit free participation", () => {
  for (const status of ["CANCELLED", "EXPIRED", "PAST_DUE", "SUSPENDED"]) {
    const f = fixture(); const subscription = legacy(f); subscription.status = status;
    const before = structuredClone(subscription);
    assert.equal(resolveRewardsEntitlements(f.input).allowed, true);
    assert.deepEqual(subscription, before);
  }
});

test("pending suspended closed expired or malformed free authority never falls back to paid legacy", () => {
  const mutations = [p => { p.status = "PENDING"; }, p => { p.status = "SUSPENDED"; }, p => { p.status = "CLOSED"; },
    p => { p.revokedAt = now; }, p => { p.expiresAt = now; }, p => { p.startsAt = end; },
    p => { p.organisationId = "other"; }, p => { p.policyVersion = 2; }, p => { p.version = 0; },
    p => { p.limits.locations = -1; }, p => { p.limits.exportEnabled = "true"; }, p => { p.expiresAt = undefined; },
    p => { p.tier = "REWARDS_ENTERPRISE"; }];
  for (const mutate of mutations) {
    const f = fixture(); legacy(f); mutate(f.participation);
    assert.equal(resolveRewardsEntitlements(f.input).allowed, false);
  }
  const f = fixture(); legacy(f); f.input.participation = {};
  assert.equal(resolveRewardsEntitlements(f.input).allowed, false);
  f.input.participation = null;
  assert.equal(resolveRewardsEntitlements(f.input).allowed, true);
});

test("free shop retains session, tenant, staff and feature gates", async () => {
  for (const mutate of [f => { f.context.session.expiresAt = now; }, f => { f.context.session.revokedAt = now; },
    f => { f.context.session.activeOrganisationId = "other"; }, f => { f.context.memberships = []; },
    f => { f.context.user.privatePreviewAccess = {}; }, f => { f.state.program.status = "DISABLED"; },
    f => { f.dependencies.env = {}; }, f => { f.state.participation.organisationId = "other"; }]) {
    const f = fixture(); mutate(f);
    assert.equal((await requireRetailRewardsAccess({ action: "READ" }, f.dependencies)).ok, false);
  }
  const f = fixture(); f.context.membership.role = f.context.memberships[0].role = "VIEWER";
  assert.equal((await requireRetailRewardsAccess({ action: "REDEEM", locationId: "shop" }, f.dependencies)).code, "FORBIDDEN");
  assert.equal((await requireRetailRewardsAccess({ action: "MANAGE_OFFERS" }, f.dependencies)).code, "FORBIDDEN");
  f.dependencies.loadStaffGrants = async () => [{ id: "staff", organisationId: "org", organisationMemberId: "member", scope: "LOCATIONS",
    locationIds: ["shop"], capabilities: ["READ", "REDEEM"], startsAt: start, expiresAt: end, revokedAt: null }];
  assert.equal((await requireRetailRewardsAccess({ action: "REDEEM", locationId: "shop" }, f.dependencies)).ok, true);
  assert.equal((await requireRetailRewardsAccess({ action: "REDEEM", locationId: "other-shop" }, f.dependencies)).code, "LOCATION_UNAVAILABLE");
});

test("free limits still deny unavailable actions without changing core plan limits", () => {
  for (const [action, key, value] of [["EXPORT", "exportEnabled", false], ["VIEW_INSIGHTS", "analyticsRetentionDays", 0],
    ["PUBLISH_OFFERS", "activeOffers", 0], ["REDEEM", "monthlyRedemptions", 0], ["REDEEM", "locations", 0]]) {
    const f = fixture(); f.input.action = action; f.participation.limits[key] = value;
    assert.equal(resolveRewardsEntitlements(f.input).allowed, false);
  }
});

test("private authority identity pins source row and version", async () => {
  const f = fixture(), authority = rewardsMerchantAuthority(f.context, f.state);
  assert.deepEqual(authority, { kind: "FREE_MERCHANT", id: "free", version: 2, subscriptionId: null, expiresAt: null });
  assert.equal(sameRewardsMerchantAuthority(authority, { ...authority }), true);
  for (const change of [{ id: "other" }, { version: 3 }, { kind: "RETAIL_SUBSCRIPTION" }, { subscriptionId: "sub" }, { expiresAt: end }]) {
    assert.equal(sameRewardsMerchantAuthority(authority, { ...authority, ...change }), false);
  }
  let queries = 0;
  const tx = { $queryRaw: async (strings, ...values) => { queries++; assert.match(strings.join("?"), /RewardMerchantParticipation/);
    assert.deepEqual(values, ["org", "free", 2]); return [{ id: "free", version: 2 }]; } };
  assert.equal(await lockRewardsMerchantAuthority(tx, { organisationId: "org", authority }), true); assert.equal(queries, 1);
  tx.$queryRaw = async () => [{ id: "free", version: 3 }];
  assert.equal(await lockRewardsMerchantAuthority(tx, { organisationId: "org", authority }), false);
  f.state.participation = {};
  assert.equal(rewardsMerchantAuthority(f.context, f.state), null);
});

test("adapter trusts only a tenant-filtered explicit row; no legacy lookup for pending free shop", async () => {
  const f = fixture(); const { limits: values, ...p } = f.participation;
  let row = { ...p, ...values, status: "PENDING" };
  const db = { rewardMerchantParticipation: { findUnique: async query => { assert.deepEqual(query.where, { organisationId: "org" }); return row; } },
    rewardProgram: { findFirst: async () => f.state.program },
    rewardEntitlementGrant: { findFirst: async () => { throw new Error("Legacy authority must not be loaded"); } } };
  const adapter = createRewardsDatabaseAdapter(db);
  const state = await adapter.loadRewardsState({ organisationId: "org", subscriptionId: null });
  assert.equal(state.grant, null); assert.equal(state.participation.status, "PENDING");
  row.organisationId = "other";
  await assert.rejects(adapter.loadRewardsState({ organisationId: "org" }));
  row = undefined;
  await assert.rejects(adapter.loadRewardsState({ organisationId: "org" }));
  delete db.rewardMerchantParticipation;
  await assert.rejects(adapter.loadRewardsState({ organisationId: "org" }));
});
