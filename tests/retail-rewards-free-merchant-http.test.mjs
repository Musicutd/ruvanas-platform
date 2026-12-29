import assert from "node:assert/strict";
import test from "node:test";
import { createFreeMerchantSetupHttp } from "../lib/retail-rewards/free-merchant-setup-http.mjs";
import { FREE_MERCHANT_SETUP_LIMITS } from "../lib/retail-rewards/free-merchant-setup-contracts.mjs";
const env = { NODE_ENV: "production", RUVANAS_PUBLIC_URL: "https://rewards.example.invalid" };
const input = { operation: "transition", organisationId: "org-1", expectedVersion: 1, status: "ACTIVE", confirm: true };
const merchant = { id: "participation-1", organisationId: "org-1", name: "Synthetic shop", slug: "synthetic-shop", status: "ACTIVE", version: 2,
  policyVersion: 1, startsAt: "2026-12-07T10:00:00.000Z", expiresAt: null, limits: FREE_MERCHANT_SETUP_LIMITS, networkOptIn: false };
const saved = { ok: true, merchant, ownerId: null, locationId: null };
function setup(patch = {}) {
  const seen = [];
  return { seen, http: createFreeMerchantSetupHttp({ env,
    authorize: async () => { seen.push("auth"); return { ok: true, userId: "admin-1" }; },
    rateLimit: async ({ userId }) => { seen.push(userId ? "user-limit" : "ip-limit"); return { allowed: true }; },
    loadService: async () => { seen.push("load"); return { run: async value => { seen.push(value); return saved; }, list: async () => ({ ok: true,
      merchants: [{ ...merchant, onboarding: { prepareCashier: true, prepareShopper: true, reviewPilot: false, manageComplimentary: true } }], policy: FREE_MERCHANT_SETUP_LIMITS }) }; }, ...patch }) };
}
function request(body = input, { method = "POST", query = "", headers = {}, raw } = {}) {
  return new Request(`https://rewards.example.invalid/api/admin/retail-rewards/merchants${query}`, { method,
    headers: { origin: env.RUVANAS_PUBLIC_URL, "content-type": "application/json", ...headers },
    ...(["GET", "HEAD"].includes(method) ? {} : { body: raw ?? JSON.stringify(body) }) });
}
test("Super Admin preparation uses same-origin POST and strict bounded operation input", async () => {
  for (const settings of [{ method: "DELETE" }, { query: "?organisationId=foreign" }, { headers: { origin: "https://foreign.invalid" } },
    { headers: { origin: "" } }, { headers: { origin: "null" } }, { headers: { "sec-fetch-site": "cross-site" } }]) {
    const { http, seen } = setup(); assert.ok((await http.run(request(input, settings))).status >= 400); assert.deepEqual(seen, []);
  }
  for (const req of [request({ ...input, confirm: false }), request({ ...input, planId: "paid" }), request({ ...input, role: "SUPER_ADMIN" }),
    request(input, { headers: { "content-type": "text/plain" } }), request(input, { raw: "{" }),
    request(input, { raw: " ".repeat(8193) }), request(input, { headers: { "content-length": "9000" } }), request(input, { raw: new Uint8Array([255, 255]) })]) {
    const { http, seen } = setup(); assert.equal((await http.run(req)).status, 400); assert.ok(!seen.includes("load"));
  }
});
test("successful state update is exact, private and no-store", async () => {
  const { http, seen } = setup(), response = await http.run(request());
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), saved);
  assert.match(response.headers.get("cache-control"), /private.*no-store/); assert.equal(response.headers.get("vary"), "Cookie");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer"); assert.deepEqual(seen, ["ip-limit", "auth", "user-limit", "load", input]);
});
test("listing accepts no caller-supplied tenant selection and only emits the exact safe projection", async () => {
  const { http } = setup(), response = await http.run(request(null, { method: "GET" }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).merchants[0].onboarding, { prepareCashier: true, prepareShopper: true, reviewPilot: false, manageComplimentary: true });
  const unsafe = setup({ loadService: async () => ({ list: async () => ({ ok: true, merchants: [{ ...merchant,
    onboarding: { prepareCashier: true, prepareShopper: true, reviewPilot: false, manageComplimentary: true, details: {} } }], policy: FREE_MERCHANT_SETUP_LIMITS }) }) });
  assert.equal((await unsafe.http.run(request(null, { method: "GET" }))).status, 503);
  for (const bad of [{ ...saved, secret: "private-token" }, { ...saved, merchant: { ...merchant, passwordHash: "private-token" } },
    { ...saved, merchant: { ...merchant, limits: { ...merchant.limits, monthlyPrice: 1 } } }]) {
    const { http } = setup({ loadService: async () => ({ run: async () => bad }) });
    const response = await http.run(request()); assert.equal(response.status, 503); assert.ok(!(await response.text()).includes("private-token"));
  }
});
test("denials, throttles and exceptions never load mutators or expose raw implementation details", async () => {
  for (const code of ["AUTH_REQUIRED", "FORBIDDEN", "SETUP_UNAVAILABLE", "private-token"]) {
    const { http, seen } = setup({ authorize: async () => ({ ok: false, code, secret: "private-token" }) });
    const response = await http.run(request()); assert.ok(response.status >= 400); assert.ok(!(await response.text()).includes("private-token")); assert.ok(!seen.includes("load"));
  }
  for (const blockUser of [false, true]) {
    const { http, seen } = setup({ rateLimit: async ({ userId }) => ({ allowed: blockUser && !userId }) });
    assert.equal((await http.run(request())).status, 429); assert.ok(!seen.includes("load"));
  }
  const { http } = setup({ loadService: async () => { throw Error("private-token"); } });
  const response = await http.run(request()); assert.equal(response.status, 503); assert.ok(!(await response.text()).includes("private-token"));
});
