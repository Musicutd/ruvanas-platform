import test from "node:test";
import assert from "node:assert/strict";
import { createComplimentaryHttp } from "../lib/retail-rewards/complimentary-http.mjs";
import { createComplimentaryService } from "../lib/retail-rewards/complimentary-service.mjs";
import { COMPLIMENTARY_START_MS as START, COMPLIMENTARY_END_MS as END } from "../lib/retail-rewards/complimentary-term.mjs";

const origin = "https://local.example.invalid";
const path = origin + "/api/admin/retail-rewards/merchants/complimentary";
const env = { RUVANAS_PUBLIC_URL: origin, RUVANAS_RETAIL_REWARDS_ENABLED: "false",
  RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false", RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false" };
const organisationId = "shop-one";
const email = "customer@example.invalid";
const assign = { operation: "assign", organisationId, slot: 1, email, confirm: true };
const invite = { operation: "invite", organisationId, slot: 1, grantId: "grant-one", expectedInvitationId: null, confirm: true };
const result = {
  ok: true, organisationId, shopName: "Example", startsAt: new Date(START).toISOString(),
  expiresAt: new Date(END).toISOString(), canAssign: true, canInvite: false,
  slots: Array.from({ length: 5 }, (_, i) => i ? { slot: i + 1, status: "empty", grantId: null, email: null, invitationId: null }
    : { slot: 1, status: "scheduled", grantId: "grant-one", email, invitationId: null })
};
function get(query = "?organisationId=shop-one") { return new Request(path + query); }
function post(input = assign, headers = {}, query = "") {
  return new Request(path + query, { method: "POST", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(input) });
}
function api(value = result, overrides = {}) {
  let calls = 0;
  const invoke = async () => { calls++; return value; };
  const http = createComplimentaryHttp({ env, authorize: () => ({ ok: true, userId: "admin" }),
    rateLimit: () => ({ allowed: true }), loadService: () => ({ snapshot: invoke, change: invoke }), ...overrides });
  return { run: http.run, calls: () => calls };
}

test("fixed launch dates include 29 February and cover exactly one Malta calendar year", () => {
  const local = ms => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Malta", day: "2-digit", month: "2-digit",
    year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);
  assert.equal(local(START), "21/03/2027, 00:00");
  assert.equal(local(END - 1), "20/03/2028, 23:59");
  assert.equal(local(END), "21/03/2028, 00:00");
  assert.equal(END - START, 366 * 86400000);
});

test("Super Admin preparation works without checkout, public registration or payments", async () => {
  const h = api();
  for (const request of [get(), post()]) {
    const response = await h.run(request);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /private, no-store/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.deepEqual(await response.json(), result);
  }
  assert.equal(h.calls(), 2);
});

test("strict bodies and same-origin requests only, no supplied prices, dates or recipients from another shop", async () => {
  const h = api();
  for (const body of [{ ...assign, slot: 6 }, { ...assign, slot: 0 }, { ...assign, confirm: false },
    { ...assign, email: "bad" }, { ...assign, amount: 0 }, { ...assign, source: "MANUAL_INTERNAL" },
    { ...assign, expiresAt: result.expiresAt }, { ...assign, shopperId: "existing" }, { ...invite, email },
    { ...invite, expectedInvitationId: undefined }, { ...invite, expectedInvitationId: "invalid" },
    { ...invite, grantId: null }, { ...assign, email: "x".repeat(9000) }]) {
    assert.equal((await h.run(post(body))).status, 400);
  }
  for (const request of [get("?organisationId=a&organisationId=b"), get("?token=invalid"), post(assign, {}, "?email=test"),
    post(assign, { "content-type": "text/plain" })]) assert.equal((await h.run(request)).status, 400);
  for (const headers of [{ origin: "https://other.invalid" }, { "sec-fetch-site": "cross-site" }, { origin: "null" }])
    assert.equal((await h.run(post(assign, headers))).status, 403);
  assert.equal((await h.run(new Request(path, { method: "DELETE" }))).status, 405);
  assert.equal(h.calls(), 0);
});

test("only authorized, rate-limited Super Admin requests reach the service", async () => {
  for (const [options, expected] of [
    [{ authorize: () => ({ ok: false, code: "FORBIDDEN" }) }, 403],
    [{ authorize: () => ({ ok: false, code: "AUTH_REQUIRED" }) }, 401],
    [{ rateLimit: ({ userId }) => ({ allowed: !userId }) }, 429],
    [{ rateLimit: () => ({ allowed: false }) }, 429]
  ]) {
    const h = api(result, options);
    assert.equal((await h.run(get())).status, expected);
    assert.equal((await h.run(post())).status, expected);
    assert.equal(h.calls(), 0);
  }
  const now = new Date(START);
  const admin = { id: "s", userId: "user", authMethod: "PASSWORD", expiresAt: new Date(END), createdAt: now,
    lastSeenAt: now, revokedAt: null, user: { id: "user", role: "SUPER_ADMIN", privatePreviewAccess: null } };
  for (const context of [null, { ...admin, revokedAt: now }, { ...admin, expiresAt: now },
    ...["OWNER","CASHIER","MANAGER"].map(role => ({ ...admin, user: { ...admin.user, role } }))]) {
    const service = createComplimentaryService({ env, loadSession: () => context, clock: () => now });
    assert.ok([401,403].includes((await service.change(assign)).status));
  }
});

test("one-time token visible only in an explicit invitation for the correct slot and shop", async () => {
  const invited = { ...result, canInvite: true, slots: [{ ...result.slots[0], status: "invited", invitationId: "a".repeat(43) }, ...result.slots.slice(1)],
    invitation: { token: "1".repeat(64), slot: 1, expiresAt: new Date(START + 1800000).toISOString() } };
  assert.deepEqual(await (await api(invited).run(post(invite))).json(), invited);
  for (const [value, request] of [[invited, get()], [invited, post()], [result, post(invite)],
    [invited, post({ ...invite, expectedInvitationId: invited.slots[0].invitationId })],
    [invited, post({ ...invite, grantId: "other" })], [{ ...invited, organisationId: "other" }, post(invite)],
    [{ ...result, tokenHash: "private" }, get()], [{ ...result, slots: [...result.slots, result.slots[0]] }, get()]]) {
    const response = await api(value).run(request);
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /private|11111111|customer@/);
  }
});
