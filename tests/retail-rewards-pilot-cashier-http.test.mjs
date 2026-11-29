import test from "node:test";
import assert from "node:assert/strict";
import { createPilotCashierHttp } from "../lib/retail-rewards/pilot-cashier-http.mjs";

const env = { NODE_ENV: "production", RUVANAS_PUBLIC_URL: "https://synthetic.example.invalid" };
const input = { organisationId: "org-test", name: "Synthetic cashier", email: "cashier@example.invalid",
  password: "synthetic test password only", confirmCreate: true };
const cashier = { id: "member-new", userId: "user-new", name: input.name, email: input.email, role: "VIEWER" };
const organisation = { id: input.organisationId, name: "Synthetic Test Shop" };
const created = { ok: true, organisation, cashier, accessGranted: false };
const inspected = { ok: true, organisation, cashiers: [cashier] };
function request(body = input, { method = "POST", headers = {}, query = "", raw } = {}) {
  return new Request(`${env.RUVANAS_PUBLIC_URL}/api/admin/retail-rewards/preparation/cashier${query}`, {
    method, headers: { origin: env.RUVANAS_PUBLIC_URL, "content-type": "application/json", ...headers },
    ...(["GET", "HEAD"].includes(method) ? {} : { body: raw ?? JSON.stringify(body) })
  });
}
function setup(overrides = {}) {
  const calls = [];
  const http = createPilotCashierHttp({ env,
    authorize: async () => { calls.push("auth"); return { ok: true, userId: "admin-one" }; },
    rateLimit: async ({ principal }) => { calls.push(principal ? "user-limit" : "ip-limit"); return { allowed: true }; },
    loadService: async () => { calls.push("load"); return {
      create: async value => { calls.push(value); return created; }, inspect: async value => { calls.push(value); return inspected; }
    }; }, ...overrides });
  return { http, calls };
}
test("cashier mutation requires POST, no query values and canonical same-origin before dependencies", async () => {
  for (const [options, status] of [[{ method: "GET" }, 405], [{ query: "?password=private-marker" }, 400],
    [{ headers: { origin: "https://foreign.invalid" } }, 403], [{ headers: { origin: "null" } }, 403],
    [{ headers: { "sec-fetch-site": "cross-site" } }, 403]]) {
    const { http, calls } = setup(); const response = await http.run(request(input, options));
    assert.equal(response.status, status); assert.deepEqual(calls, []); assert.doesNotMatch(await response.text(), /private-marker/);
  }
});
test("cashier authority and both throttles precede credential reads", async () => {
  for (const access of [{ ok: false, code: "AUTH_REQUIRED" }, { ok: false, code: "FORBIDDEN" }]) {
    const { http, calls } = setup({ authorize: async () => access }); const req = request();
    req.body.getReader = () => { throw Error("credential body read"); };
    assert.equal((await http.run(req)).status, access.code === "AUTH_REQUIRED" ? 401 : 403);
    assert.deepEqual(calls, ["ip-limit"]);
  }
  for (const phase of ["ip", "user"]) {
    const { http, calls } = setup({ rateLimit: async ({ principal }) => ({ allowed: phase === "user" && !principal, retryAfterSeconds: 3.1 }) });
    const response = await http.run(request()); assert.equal(response.status, 429); assert.equal(response.headers.get("retry-after"), "4");
    assert.deepEqual(calls, phase === "ip" ? [] : ["auth"]);
  }
});
test("cashier body is strict and bounded including streamed bytes", async () => {
  for (const req of [request({ ...input, role: "OWNER" }), request({ ...input, grant: { capabilities: ["REDEEM"] } }),
    request({ ...input, confirmCreate: false }), request({ ...input, password: "short" }), request(null), request([]),
    request(input, { raw: "{" }), request(input, { raw: new Uint8Array([255]) }), request(input, { headers: { "content-type": "text/plain" } }),
    request(input, { headers: { "content-length": "8193" } }), request(input, { raw: " ".repeat(8193) })]) {
    const { http, calls } = setup(); const response = await http.run(req); assert.equal(response.status, 400);
    assert.ok(!calls.includes("load")); assert.doesNotMatch(await response.text(), /synthetic test password only/);
  }
  let cancelled = false;
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(8193)); }, cancel() { cancelled = true; } });
  const req = new Request(`${env.RUVANAS_PUBLIC_URL}/api/admin/retail-rewards/preparation/cashier`, {
    method: "POST", headers: { origin: env.RUVANAS_PUBLIC_URL, "content-type": "application/json" }, body: stream, duplex: "half" });
  assert.equal((await setup().http.run(req)).status, 400); assert.equal(cancelled, true);
});
test("cashier success is bound to exact requested identity and never sets a session", async () => {
  const { http, calls } = setup(); const response = await http.run(request());
  assert.equal(response.status, 201); assert.deepEqual(await response.json(), created);
  assert.deepEqual(calls, ["ip-limit", "auth", "user-limit", "load", input]);
  assert.equal(response.headers.get("set-cookie"), null); assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer"); assert.equal(response.headers.get("vary"), "Cookie");
  for (const result of [{ ...created, accessGranted: true }, { ...created, passwordHash: "private-hash" },
    { ...created, organisation: { ...organisation, id: "foreign" } }, { ...created, cashier: { ...cashier, role: "OWNER" } },
    { ...created, cashier: { ...cashier, email: "foreign@example.invalid" } }, { ...created, cashier: { ...cashier, name: "Different" } }]) {
    const { http: bad } = setup({ loadService: async () => ({ create: async () => result }) }); const reply = await bad.run(request());
    assert.equal(reply.status, 503); assert.doesNotMatch(await reply.text(), /private-hash|foreign@example/);
  }
});
test("cashier failures expose only reviewed codes and guidance", async () => {
  for (const [code, status] of [["PREPARATION_UNAVAILABLE", 409], ["REVIEW_TOO_LARGE", 409], ["EMAIL_EXISTS", 409], ["CONFLICT", 409], ["constructor", 503]]) {
    const { http } = setup({ loadService: async () => ({ create: async () => ({ ok: false, code, status: 200, error: "private-database-secret" }) }) });
    const response = await http.run(request()); assert.equal(response.status, status); assert.doesNotMatch(await response.text(), /private-database-secret/);
  }
});
test("page inspection is a scoped throttled read with strict saved-account output", async () => {
  const { http, calls } = setup(); const response = await http.read(request(undefined, { method: "GET", query: "?organisationId=org-test" }));
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), inspected);
  assert.deepEqual(calls, ["ip-limit", "auth", "user-limit", "load", { organisationId: "org-test" }]);
  for (const query of ["", "?organisationId=org-test&organisationId=foreign", "?organisationId=org-test&password=private", "?organisationId=../foreign"]) {
    const { http: bad, calls: seen } = setup(); assert.equal((await bad.read(request(undefined, { method: "GET", query }))).status, 400); assert.deepEqual(seen, []);
  }
  for (const result of [{ ...inspected, organisation: { ...organisation, id: "foreign" } },
    { ...inspected, cashiers: [cashier, cashier] }, { ...inspected, cashiers: [{ ...cashier, passwordHash: "private" }] }]) {
    const { http: bad } = setup({ loadService: async () => ({ inspect: async () => result }) });
    assert.equal((await bad.read(request(undefined, { method: "GET", query: "?organisationId=org-test" }))).status, 503);
  }
});
