import test from "node:test";
import assert from "node:assert/strict";
import { pilotOrganisations, pilotOverview, pilotPublishingReady, pilotMutationResult, pilotExpiry, pilotFormLimits, freePilotInvitationEnd } from "../lib/retail-rewards/pilot-admin-ui.mjs";
import { safePilotAdminResult } from "../lib/retail-rewards/pilot-admin-dtos.mjs";

const until = "2026-11-30T12:00:00.000Z";
const limits = { activeOffers: 5, locations: 2, staffSeats: 2, monthlyRedemptions: 100, analyticsRetentionDays: 30, exportEnabled: false, brandingEnabled: false };
function overview() { return { ok: true, participation: null, organisation: { id: "pilot-one", name: "Sample shop" }, program: { id: "program-one", status: "ACTIVE", timezone: "Europe/Malta", networkOptIn: true }, grant: { id: "grant-one", tier: "REWARDS_STARTER", status: "TRIAL", expiresAt: until, limits }, locations: [{ id: "shop-one", name: "Sample shop", status: "ACTIVE", profile: null }], offers: [{ id: "offer-one", title: "Save 10%", revision: 2, startsAt: "2026-11-14T00:00:00.000Z", endsAt: until, locationIds: ["shop-one"], discovery: null }], shoppers: [{ shopperId: "shopper-one", displayName: "Test shopper", status: "DISABLED", invitationStatus: "PENDING", invitationExpiresAt: "2026-11-15T08:00:00.000Z", membershipExpiresAt: until }], preparedShoppers: [], audit: [], checkedAt: "2026-11-14T08:00:00.000Z" }; }

test("the approval view accepts only a bounded day label alongside the existing fields", () => {
  const value = overview();
  value.offers[0].validDays = "Mon, Wed, Fri (Europe/Malta)";
  assert.equal(pilotOverview(value, "pilot-one"), value);
  value.offers[0].validDays = "x".repeat(111);
  assert.equal(pilotOverview(value, "pilot-one"), null);
});

test("free publishing readiness needs active participation and separate discovery consent", () => {
  const value = overview(), now = new Date(value.checkedAt); value.grant = null;
  value.participation = { id: "free-one", status: "ACTIVE", version: 2, startsAt: "2026-11-01T00:00:00.000Z", expiresAt: null, limits };
  assert.equal(pilotOverview(value, "pilot-one"), value); assert.equal(pilotPublishingReady(value, now), true);
  for (const change of [v => v.participation.status = "PENDING", v => v.participation.status = "SUSPENDED",
    v => v.participation.startsAt = until, v => v.participation.expiresAt = v.checkedAt,
    v => v.program.networkOptIn = false, v => v.program.status = "PAUSED"]) {
    const changed = structuredClone(value); change(changed); assert.equal(pilotPublishingReady(changed, now), false);
  }
  assert.equal(pilotOverview({ ...value, grant: overview().grant }, "pilot-one"), null);
  assert.equal(pilotOverview({ ...value, participation: { ...value.participation, version: 0 } }, "pilot-one"), null);
});

test("free invitation controls require a finite, active pilot even for a shop with no scheduled expiry", () => {
  const now = new Date("2026-11-14T08:00:00.000Z"), pilot = "2026-11-14T10:00:00.000Z", shop = "2026-11-14T09:00:00.000Z";
  assert.equal(freePilotInvitationEnd({ expiresAt: null }, pilot, now), pilot);
  assert.equal(freePilotInvitationEnd({ expiresAt: shop }, pilot, now), shop);
  assert.equal(freePilotInvitationEnd({ expiresAt: until }, pilot, now), pilot);
  for (const end of [null, undefined, "later", now.toISOString()]) {
    assert.equal(freePilotInvitationEnd({ expiresAt: null }, end, now), null);
  }
  assert.equal(freePilotInvitationEnd({ expiresAt: now.toISOString() }, pilot, now), null);
});

test("pilot overview is bound to its requested organisation and rejects secrets or duplicate rows", () => {
  const valid = overview(); assert.equal(pilotOverview(valid, "pilot-one"), valid);
  assert.equal(pilotOverview(valid, "pilot-two"), null);
  const secret = structuredClone(valid); secret.shoppers[0].emailCanonical = "private@example.test"; assert.equal(pilotOverview(secret, "pilot-one"), null);
  const duplicate = structuredClone(valid); duplicate.locations.push(duplicate.locations[0]); assert.equal(pilotOverview(duplicate, "pilot-one"), null);
  const badDate = structuredClone(valid); badDate.checkedAt = "11/14/2026"; assert.equal(pilotOverview(badDate, "pilot-one"), null);
});

test("pilot overview accepts distinct free-shopper and legacy renewal audits without exposing metadata", () => {
  const value = overview();
  value.audit = [
    { id: "free-shopper-renewal", action: "FREE_SHOPPER_ACCESS_RENEWED", targetType: "SHOPPER", targetId: "shopper-one", createdAt: value.checkedAt },
    { id: "legacy-pilot-renewal", action: "PILOT_ACCESS_RENEWED", targetType: "PROGRAM", targetId: "program-one", createdAt: value.checkedAt }
  ];
  assert.deepEqual(safePilotAdminResult("overview", value), value);
  assert.equal(pilotOverview(value, "pilot-one"), value);
  for (const change of [v => v.audit[0].metadataJson = { requestHash: "a".repeat(64) },
    v => v.audit[0].passwordHash = "private", v => v.audit[0].action = "UNRECOGNIZED_RENEWAL"]) {
    const changed = structuredClone(value); change(changed);
    assert.equal(safePilotAdminResult("overview", changed), null);
    assert.equal(pilotOverview(changed, "pilot-one"), null);
  }
});
test("organisation choices reject unbounded, duplicate and extra authority fields", () => {
  assert.equal(pilotOrganisations([{ id: "one", name: "One" }]).length, 1);
  assert.equal(pilotOrganisations([{ id: "one", name: "One", admin: true }]).length, 0);
  assert.equal(pilotOrganisations([{ id: "one", name: "One" }, { id: "one", name: "Two" }]).length, 0);
  assert.equal(pilotOrganisations(Array.from({ length: 11 }, (_, i) => ({ id: `org-${i}`, name: "Sample" }))).length, 0);
});
test("one-time responses require exact token shape and expected pending shopper", () => {
  const response = { ok: true, shopperId: "shopper-one", invitationToken: "a".repeat(64), invitationExpiresAt: "2026-11-15T08:00:00.000Z", membershipExpiresAt: until };
  assert.equal(pilotMutationResult("invite", response), response);
  assert.equal(pilotMutationResult("reissue", response, { shopperId: "someone-else" }), null);
  assert.equal(pilotMutationResult("invite", { ...response, email: "private@example.test" }), null);
  assert.equal(pilotMutationResult("invite", { ...response, invitationToken: "not-a-code" }), null);
  assert.equal(pilotMutationResult("approveOffer", { ok: true, offerId: "offer-one", revision: 3 }, { offerId: "offer-one", revision: 2 }), null);
});
test("Malta expiry is explicit, limited and never silently shifts DST ambiguity", () => {
  const now = new Date("2026-11-14T08:00:00Z");
  assert.equal(pilotExpiry("2026-11-20T09:00", now), "2026-11-20T08:00:00.000Z");
  assert.throws(() => pilotExpiry("2026-11-14T08:00", now));
  assert.throws(() => pilotExpiry("2027-01-01T09:00", now));
  assert.throws(() => pilotExpiry("2026-11-20T09:00", now, "2026-11-19T08:00:00.000Z"));
  assert.throws(() => pilotExpiry("2027-03-28T02:30", new Date("2027-03-20T08:00:00Z")));
});
test("allowances are explicit whole numbers and not tier-derived", () => {
  const form = Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, typeof v === "number" ? String(v) : v]));
  assert.deepEqual(pilotFormLimits(form), limits);
  for (const bad of ["", "1.5", "-1", "1e2", "1000000001"]) assert.throws(() => pilotFormLimits({ ...form, locations: bad }));
});

test("prepared shopper overview pins provenance and rejects duplicate or credential-bearing rows", () => {
  const valid = overview();
  valid.preparedShoppers = [{ shopperId: "prepared-one", email: "prepared@example.invalid", displayName: "Prepared shopper", authVersion: 1, preparedAt: "2026-11-14T07:00:00.000Z" }];
  valid.locations[0].status = "DRAFT";
  assert.equal(pilotOverview(valid, "pilot-one"), valid);
  for (const change of [v => v.preparedShoppers[0].authVersion = 2, v => v.preparedShoppers[0].passwordHash = "private", v => v.preparedShoppers[0].shopperId = "shopper-one", v => v.preparedShoppers.push(v.preparedShoppers[0]), v => v.locations[0].status = "ARCHIVED"]) {
    const changed = structuredClone(valid); change(changed); assert.equal(pilotOverview(changed, "pilot-one"), null);
  }
});

test("new pilot operation results are bound to the exact selected shopper and location", () => {
  const invite = { ok: true, shopperId: "prepared-one", invitationToken: "a".repeat(64), invitationExpiresAt: "2026-11-15T08:00:00.000Z", membershipExpiresAt: until };
  assert.equal(pilotMutationResult("invitePrepared", invite, { shopperId: "prepared-one" }), invite);
  assert.equal(pilotMutationResult("invitePrepared", invite, { shopperId: "foreign" }), null);
  assert.equal(pilotMutationResult("invitePrepared", { ...invite, invitationExpiresAt: "2026-12-01T00:00:00.000Z" }), null);
  const location = { ok: true, locationId: "shop-one", status: "ACTIVE" };
  assert.equal(pilotMutationResult("activateLocation", location, { locationId: "shop-one" }), location);
  assert.equal(pilotMutationResult("activateLocation", location, { locationId: "foreign" }), null);
  assert.equal(pilotMutationResult("activateLocation", { ...location, channelId: "unexpected" }, { locationId: "shop-one" }), null);
});
