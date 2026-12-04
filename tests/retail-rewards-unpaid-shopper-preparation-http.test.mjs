import test from "node:test";
import assert from "node:assert/strict";
import { createUnpaidShopperPreparationHttp } from "../lib/retail-rewards/unpaid-shopper-preparation-http.mjs";
const env = { NODE_ENV: "production", RUVANAS_PUBLIC_URL: "https://synthetic.example.invalid" };
const input = { operation: "prepare", organisationId: "org-test", displayName: "Synthetic applicant", email: "unpaid@example.invalid", customerId: "cus_Synthetic", confirmCreate: true };
const prepared = { ok: true, organisationId: input.organisationId, shopper: { id: "shopper-test", email: input.email, displayName: input.displayName, status: "DISABLED" }, binding: { id: "binding-test", accountId: "acct_Synthetic", customerId: input.customerId } };
const inspection = { ok: true, organisationId: input.organisationId, mode: "PRIVATE_UNPAID_PREPARATION", rewardsEnabled: false, configurationReady: true, organisation: { id: input.organisationId, name: "Synthetic Shop" }, shoppers: [], checkedAt: "2026-12-03T10:00:00.000Z" };
const invitation = { ok: true, organisationId: input.organisationId, shopperId: prepared.shopper.id, invitationToken: "a".repeat(64), checkedAt: "2026-12-03T10:00:00.000Z", invitationExpiresAt: "2026-12-03T10:30:00.000Z", checkoutOnly: true };
function request(body = input, { method = "POST", query = "", headers = {}, raw } = {}) {
  return new Request(`${env.RUVANAS_PUBLIC_URL}/api/admin/retail-rewards/preparation/unpaid-shopper${query}`, { method,
    headers: { origin: env.RUVANAS_PUBLIC_URL, "content-type": "application/json", ...headers },
    ...(["GET", "HEAD"].includes(method) ? {} : { body: raw ?? JSON.stringify(body) }) });
}
function fixture(overrides = {}) {
  const calls = [];
  const http = createUnpaidShopperPreparationHttp({ env,
    authorize: async () => { calls.push("auth"); return { ok: true, userId: "admin-test" }; },
    rateLimit: async ({ principal }) => { calls.push(principal ? "user-limit" : "ip-limit"); return { allowed: true }; },
    loadService: async () => { calls.push("load"); return {
      prepare: async value => { calls.push(value); return prepared; },
      inspect: async value => { calls.push(value); return inspection; },
      issueInvitation: async value => { calls.push(value); return invitation; }
    }; }, ...overrides });
  return { http, calls };
}
test("unpaid preparation denies cross-origin, query writes and other methods before dependencies", async () => {
  for (const [options, status] of [[{ method: "GET" }, 405], [{ query: "?customerId=private" }, 403],
    [{ headers: { origin: "https://foreign.invalid" } }, 403], [{ headers: { origin: "null" } }, 403],
    [{ headers: { "sec-fetch-site": "cross-site" } }, 403]]) {
    const { http, calls } = fixture(); assert.equal((await http.write(request(input, options))).status, status); assert.deepEqual(calls, []);
  }
});
test("unpaid preparation authorizes and throttles before body or service access", async () => {
  for (const [code, status] of [["AUTH_REQUIRED", 401], ["FORBIDDEN", 403], ["PREPARATION_UNAVAILABLE", 409]]) {
    const { http, calls } = fixture({ authorize: async () => ({ ok: false, code }) }); const req = request();
    req.body.getReader = () => { throw Error("Body must remain unread"); };
    assert.equal((await http.write(req)).status, status); assert.deepEqual(calls, ["ip-limit"]);
  }
  for (const phase of ["ip", "user"]) {
    const { http, calls } = fixture({ rateLimit: async ({ principal }) => ({ allowed: phase === "user" && !principal, retryAfterSeconds: 3.1 }) });
    const result = await http.write(request()); assert.equal(result.status, 429); assert.equal(result.headers.get("retry-after"), "4");
    assert.deepEqual(calls, phase === "ip" ? [] : ["auth"]);
  }
});
test("unpaid setup rejects role, membership, secrets, malformed and oversized bodies", async () => {
  for (const req of [request({ ...input, membership: { status: "ACTIVE" } }), request({ ...input, apiKey: "private" }), request({ ...input, confirmCreate: false }),
    request({ ...input, operation: "constructor" }), request({ ...input, displayName: "x" }), request(null), request([]),
    request(input, { raw: "{" }), request(input, { raw: new Uint8Array([255]) }), request(input, { raw: " ".repeat(8193) }),
    request(input, { headers: { "content-length": "8193" } }), request(input, { headers: { "content-type": "text/plain" } })]) {
    const { http, calls } = fixture(); assert.equal((await http.write(req)).status, 400); assert.ok(!calls.includes("load"));
  }
  let cancelled = false;
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(8193)); }, cancel() { cancelled = true; } });
  const req = new Request(`${env.RUVANAS_PUBLIC_URL}/api/admin/retail-rewards/preparation/unpaid-shopper`, { method: "POST", headers: { origin: env.RUVANAS_PUBLIC_URL, "content-type": "application/json" }, body: stream, duplex: "half" });
  assert.equal((await fixture().http.write(req)).status, 400); assert.equal(cancelled, true);
});
test("unpaid preparation returns only exact disabled identity and binding, never a session", async () => {
  const { http, calls } = fixture(); const response = await http.write(request()); assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), prepared);
  const { operation: _operation, ...body } = input; assert.deepEqual(calls, ["ip-limit", "auth", "user-limit", "load", body]);
  assert.equal(response.headers.get("set-cookie"), null); assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer"); assert.equal(response.headers.get("vary"), "Cookie");
  for (const value of [{ ...prepared, organisationId: "foreign" }, { ...prepared, secret: "private" },
    { ...prepared, shopper: { ...prepared.shopper, status: "ACTIVE" } }, { ...prepared, shopper: { ...prepared.shopper, email: "foreign@example.invalid" } },
    { ...prepared, binding: { ...prepared.binding, customerId: "cus_Other" } }]) {
    const { http: other } = fixture({ loadService: async () => ({ prepare: async () => value }) }); const result = await other.write(request());
    assert.equal(result.status, 503); assert.doesNotMatch(await result.text(), /foreign@example|private"|cus_Other/);
  }
});
test("unpaid invitation is explicitly separate, scoped and no-store", async () => {
  const body = { operation: "issueInvitation", organisationId: input.organisationId, shopperId: prepared.shopper.id, confirmIssue: true };
  const { http } = fixture(); const result = await http.write(request(body)); assert.equal(result.status, 201); assert.deepEqual(await result.json(), invitation);
  for (const value of [{ ...invitation, organisationId: "foreign" }, { ...invitation, shopperId: "foreign" }, { ...invitation, checkoutOnly: false }, { ...invitation, passwordHash: "private" }]) {
    const { http: other } = fixture({ loadService: async () => ({ issueInvitation: async () => value }) }); const res = await other.write(request(body));
    assert.equal(res.status, 503); assert.doesNotMatch(await res.text(), new RegExp(invitation.invitationToken));
  }
});
test("unpaid inspection accepts only one scope and works with configuration absent", async () => {
  const { http, calls } = fixture(); const result = await http.read(request(null, { method: "GET", query: "?organisationId=org-test" }));
  assert.equal(result.status, 200); assert.deepEqual(await result.json(), inspection);
  assert.deepEqual(calls.at(-1), { organisationId: "org-test" });
  for (const query of ["", "?organisationId=org-test&organisationId=foreign", "?organisationId=org-test&token=private", "?organisationId=../foreign"]) {
    const f = fixture(); assert.equal((await f.http.read(request(null, { method: "GET", query }))).status, 400); assert.deepEqual(f.calls, []);
  }
  const f = fixture({ loadService: async () => ({ inspect: async () => ({ ...inspection, configurationReady: false }) }) });
  assert.equal((await f.http.read(request(null, { method: "GET", query: "?organisationId=org-test" }))).status, 200);
});
test("unpaid preparation scrubs all upstream errors and unknown codes", async () => {
  for (const [code, status] of [["STRIPE_PREPARATION_UNAVAILABLE", 409], ["CONFLICT", 409], ["EMAIL_EXISTS", 409], ["INVITATION_UNAVAILABLE", 409], ["constructor", 503]]) {
    const f = fixture({ loadService: async () => ({ prepare: async () => ({ ok: false, code, error: "private-data", status: 200 }) }) });
    const res = await f.http.write(request()); assert.equal(res.status, status); assert.doesNotMatch(await res.text(), /private-data/);
  }
});
test("unpaid preparation bounds stalled bodies and never waits on hanging cancel", async () => {
  let cancelled = false;
  const stream = new ReadableStream({ cancel() { cancelled = true; return new Promise(() => {}); } });
  const req = new Request(`${env.RUVANAS_PUBLIC_URL}/api/admin/retail-rewards/preparation/unpaid-shopper`, { method: "POST",
    headers: { origin: env.RUVANAS_PUBLIC_URL, "content-type": "application/json" }, body: stream, duplex: "half" });
  const f = fixture(), started = Date.now(); const response = await f.http.write(req);
  assert.equal(response.status, 400); assert.ok(Date.now() - started < 4500); assert.equal(cancelled, true); assert.ok(!f.calls.includes("load"));
});
