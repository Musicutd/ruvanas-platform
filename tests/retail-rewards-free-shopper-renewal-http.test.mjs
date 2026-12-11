import assert from "node:assert/strict";
import test from "node:test";
import { createFreeShopperRenewalHttp } from "../lib/retail-rewards/free-shopper-renewal-http.mjs";
import { readFreeShopperRenewalPolicy, authorizeFreeShopperRenewalSession } from "../lib/retail-rewards/free-shopper-renewal-contracts.mjs";
import { freeShopperRenewalResultSchema } from "../lib/retail-rewards/free-shopper-renewal-dtos.mjs";
import { createFreeShopperRenewalService } from "../lib/retail-rewards/free-shopper-renewal-service.mjs";

const now = new Date("2026-12-11T12:00:00.000Z"), expiresAt = "2026-12-11T13:00:00.000Z";
const env = { NODE_ENV: "production", RUVANAS_ENVIRONMENT: "PRIVATE_PREVIEW", RUVANAS_PRIVATE_PREVIEW_ENABLED: "1",
  RUVANAS_PRIVATE_PREVIEW_PUBLIC_SITE: "1", RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: "admin@example.invalid",
  RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: "admin@example.invalid", RUVANAS_PUBLIC_URL: "https://www.ruvanas.com",
  RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: '["org-1"]' };
const session = { id: "session-1", userId: "admin-1", authMethod: "PREVIEW_PASSWORD", revokedAt: null,
  expiresAt: new Date("2026-12-12T12:00:00.000Z"), createdAt: new Date(+now - 1000), lastSeenAt: now,
  user: { id: "admin-1", email: "admin@example.invalid", role: "SUPER_ADMIN", privatePreviewAccess: {
    userId: "admin-1", enabled: true, passwordEnabled: true, organisationId: null, expiresAt: null, pillars: []
  } }, activeOrganisation: null };
const input = { organisationId: "org-1", shopperId: "shopper-1", expiresAt };
const review = { ok: true, ...input, email: "shopper@example.invalid", displayName: "Synthetic shopper", programId: "program-1",
  participation: { id: "participation-1", version: 2, expiresAt: null }, membership: { id: "membership-1", version: 7, expiresAt: "2026-12-10T12:00:00.000Z" },
  invitation: { id: "invitation-1", status: "ACCEPTED" }, expectedState: "a".repeat(64), checkedAt: now.toISOString() };
const confirmation = { ...input, expectedState: review.expectedState, requestId: "11111111-1111-4111-8111-111111111111", confirm: true };
const saved = { ok: true, shopperId: input.shopperId, programId: review.programId, participationId: review.participation.id, participationVersion: 2,
  membershipId: review.membership.id, membershipVersion: 8, expiresAt, requestId: confirmation.requestId };
const snapshot = { ok: true, organisation: { id: "org-1", name: "Synthetic free shop" }, participation: { ...review.participation, status: "ACTIVE" },
  shoppers: [{ shopperId: input.shopperId, email: review.email, displayName: review.displayName, membershipStatus: "ACTIVE", membershipSource: "MANUAL_INTERNAL",
    membershipExpiresAt: review.membership.expiresAt, accepted: true, eligible: true }], rewardsEnabled: false, webhookEnabled: false, endToEndTest: "NOT_VERIFIED" };
function fixture(patch = {}) {
  const seen = [];
  return { seen, http: createFreeShopperRenewalHttp({ env,
    authorize: async organisationId => { seen.push(["auth", organisationId]); return { ok: true, userId: "admin-1" }; },
    rateLimit: async ({ userId }) => { seen.push(userId ? "user-limit" : "ip-limit"); return { allowed: true }; },
    loadService: async () => { seen.push("load"); return Object.fromEntries(Object.entries({ snapshot, review, renew: saved }).map(([op, result]) =>
      [op, async value => { seen.push([op, value]); return result; }])); }, ...patch }) };
}
function request(operation = "review", options = {}) {
  const { method = operation === "snapshot" ? "GET" : "POST", query = operation === "snapshot" ? "?organisationId=org-1" : "", headers = {}, body } = options;
  return new Request(`https://www.ruvanas.com/api/admin/retail-rewards/merchants/shopper-renewal${query}`, { method,
    headers: { origin: "https://www.ruvanas.com", "content-type": "application/json", ...headers },
    ...(["GET", "HEAD"].includes(method) ? {} : { body: body ?? JSON.stringify({ operation, ...(operation === "renew" ? confirmation : input) }) }) });
}
test("closed preparation requires valid private preview and exact bounded allowlist", () => {
  assert.equal(readFreeShopperRenewalPolicy(env).available, true);
  for (const patch of [{ RUVANAS_PRIVATE_PREVIEW_ENABLED: "0" }, { RUVANAS_PUBLIC_REGISTRATION_ENABLED: "true" },
    { RUVANAS_RETAIL_REWARDS_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "true" },
    { RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "true" }, { RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED: "true" },
    { RUVANAS_RETAIL_REWARDS_SOMETHING_ENABLED: "typo" }, { RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: undefined },
    { RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: '["org-1","org-1"]' }, { RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: "[]" }])
    assert.equal(readFreeShopperRenewalPolicy({ ...env, ...patch }).available, false, JSON.stringify(patch));
});
test("only the established private-preview Super Admin and exact allowed shop can prepare", () => {
  assert.equal(authorizeFreeShopperRenewalSession(session, now, env, "org-1").ok, true);
  assert.equal(authorizeFreeShopperRenewalSession(session, now, env, "foreign").code, "FORBIDDEN");
  for (const other of [null, { ...session, expiresAt: now }, { ...session, revokedAt: now },
    { ...session, user: { ...session.user, role: "OWNER" } }, { ...session, user: { ...session.user, email: "other@example.invalid" } },
    { ...session, user: { ...session.user, privatePreviewAccess: { enabled: true } } }])
    assert.equal(authorizeFreeShopperRenewalSession(other, now, env, "org-1").ok, false);
});
test("blocked policy or scope never reaches a database mutation", async () => {
  let touched = false;
  const db = new Proxy({}, { get() { touched = true; throw Error("No database expected"); } });
  const service = createFreeShopperRenewalService({ db, env, loadContext: async () => session, clock: () => now });
  assert.equal((await service.renew({ ...confirmation, organisationId: "foreign" })).code, "FORBIDDEN");
  assert.equal((await service.renew({ ...confirmation, confirm: false })).code, "INVALID_REQUEST");
  assert.equal(touched, false);
});
test("GET is read-only and review and confirmation dispatch to distinct operations", async () => {
  for (const operation of ["snapshot", "review", "renew"]) {
    const { http, seen } = fixture(), response = await http.run(request(operation));
    assert.equal(response.status, 200); assert.deepEqual(await response.json(), { snapshot, review, renew: saved }[operation]);
    assert.equal(seen.at(-1)[0], operation); assert.match(response.headers.get("cache-control"), /private.*no-store/);
    assert.equal(response.headers.get("vary"), "Cookie"); assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  }
});
test("CSRF, unsupported methods and ambiguous queries are rejected before service loading", async () => {
  for (const settings of [{ method: "DELETE" }, { query: "?operation=renew" }, { headers: { origin: "https://foreign.invalid" } },
    { headers: { origin: "" } }, { headers: { origin: "null" } }, { headers: { "sec-fetch-site": "cross-site" } }]) {
    const { http, seen } = fixture(); assert.ok((await http.run(request("renew", settings))).status >= 400); assert.ok(!seen.includes("load"));
  }
  for (const query of ["?organisationId=org-1&organisationId=foreign", "?organisationId=org-1&operation=renew"]) {
    const { http, seen } = fixture(); assert.equal((await http.run(request("snapshot", { query }))).status, 400); assert.ok(!seen.includes("load"));
  }
});
test("strict bounded input rejects added authority, missing confirmation and malformed bodies", async () => {
  const bad = [{ ...confirmation, confirm: false }, { ...confirmation, source: "MANUAL_INTERNAL" },
    { ...confirmation, participationVersion: 2 }, { ...confirmation, expectedState: "bad" }, { ...confirmation, expiresAt: "2026-12-11T13:00:00Z" }];
  for (const value of bad) {
    const { http, seen } = fixture(); assert.equal((await http.run(request("renew", { body: JSON.stringify({ operation: "renew", ...value }) }))).status, 400);
    assert.ok(!seen.includes("load"));
  }
  for (const options of [{ body: "{" }, { body: " ".repeat(4097) }, { body: new Uint8Array([255]) },
    { headers: { "content-length": "4097" } }, { headers: { "content-type": "text/plain" } }]) {
    const { http, seen } = fixture(); assert.equal((await http.run(request("review", options))).status, 400); assert.ok(!seen.includes("load"));
  }
});
test("malformed or mismatched service DTOs cannot disclose extra data or a different outcome", async () => {
  for (const result of [{ ...review, passwordHash: "sensitive-marker" }, { ...review, organisationId: "foreign" },
    { ...review, shopperId: "other" }, { ...review, expiresAt: "2026-12-11T13:30:00.000Z" }, { ...review, membership: { ...review.membership, tokenHash: "sensitive-marker" } }]) {
    const { http } = fixture({ loadService: async () => ({ review: async () => result }) });
    const response = await http.run(request()); assert.equal(response.status, 503); assert.ok(!(await response.text()).includes("sensitive-marker"));
  }
  for (const result of [{ ...saved, shopperId: "other" }, { ...saved, requestId: "22222222-2222-4222-8222-222222222222" }]) {
    const { http } = fixture({ loadService: async () => ({ renew: async () => result }) }); assert.equal((await http.run(request("renew"))).status, 503);
  }
});
test("denials, throttles and exceptions stay closed and omit raw errors", async () => {
  for (const patch of [{ authorize: async () => ({ ok: false, code: "AUTH_REQUIRED" }) },
    { authorize: async () => ({ ok: false, code: "sensitive-marker" }) }, { rateLimit: async () => ({ allowed: false }) },
    { rateLimit: async ({ userId }) => ({ allowed: !userId }) }, { env: { ...env, RUVANAS_RETAIL_REWARDS_ENABLED: "true" } }]) {
    const { http, seen } = fixture(patch), response = await http.run(request()); assert.ok(response.status >= 400);
    assert.ok(!seen.includes("load")); assert.ok(!(await response.text()).includes("sensitive-marker"));
  }
  const { http } = fixture({ loadService: async () => { throw Error("sensitive-marker"); } });
  const response = await http.run(request()); assert.equal(response.status, 503); assert.ok(!(await response.text()).includes("sensitive-marker"));
});
test("last valid membership increment remains representable in the safe result", () => {
  assert.equal(freeShopperRenewalResultSchema.safeParse({ ...saved, membershipVersion: 2_147_483_647 }).success, true);
  assert.equal(freeShopperRenewalResultSchema.safeParse({ ...saved, membershipVersion: 2_147_483_648 }).success, false);
});
