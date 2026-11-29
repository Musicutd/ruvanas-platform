import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as contracts from "../lib/retail-rewards/contracts.mjs";

const require = createRequire(import.meta.url), { transformSync } = require("next/dist/build/swc");
function code(path) { return transformSync(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
  filename: path, jsc: { parser: { syntax: "ecmascript" }, target: "es2022" }, module: { type: "commonjs" }
}).code; }
const server = code("lib/retail-rewards/pilot-cashier-server.js"), route = code("app/api/admin/retail-rewards/preparation/cashier/route.js");
function load(source, mocks) {
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, Date, process: { env: { RUVANAS_RETAIL_REWARDS_ENABLED: "false" } },
    require(name) { assert.ok(Object.hasOwn(mocks, name), `unexpected dependency:${name}`); return mocks[name]; },
    fetch() { throw Error("No network permitted"); } });
  return module.exports;
}
function fixture(...tokens) {
  const token = tokens.length ? tokens[0] : "a".repeat(64);
  const calls = []; let http, service;
  const selected = { id: true, userId: true }, session = { id: "session-one" };
  const db = { session: { findUnique: async input => { calls.push(["session", input]); return session; } } };
  const mod = load(server, {
    "next/headers": { cookies: async () => ({ get(name) { assert.equal(name, "session"); return { value: token }; } }), headers: async () => new Headers() },
    "@/lib/prisma": { prisma: db },
    "@/lib/session-lookup": { SESSION_COOKIE: "session", hashSessionToken(value) { calls.push(["hash", value]); return "hashed-local-token"; } },
    "@/lib/rate-limit": { createRateLimitKey: () => "synthetic-ip", consumeRateLimit: async input => { calls.push(["rate", input]); return { allowed: true }; } },
    "./pilot-preparation-context.mjs": { PILOT_PREPARATION_SESSION_SELECT: selected },
    "./pilot-cashier-provisioning.mjs": {
      authorizePilotCashierSession: (value, now, env) => { calls.push(["authority", value]); assert.ok(now instanceof Date); assert.equal(env.RUVANAS_RETAIL_REWARDS_ENABLED, "false"); return { ok: true, userId: "admin-one" }; },
      createPilotCashierService: options => { service = options; return { inspect: () => null }; }
    },
    "./contracts.mjs": contracts,
    "./pilot-cashier-http.mjs": { createPilotCashierHttp: options => { http = options; return { read: async request => { calls.push(["read", request]); return Response.json({ ok: false, code: "FORBIDDEN" }); } }; } }
  });
  return { mod, calls, get http() { return http; }, get service() { return service; }, selected, session, db };
}
test("cashier server uses awaited ordinary cookie lookup with no session extension", async () => {
  const f = fixture(); await f.http.authorize(); await f.http.loadService();
  const loaded = await f.service.loadSession(); assert.equal(loaded, f.session); assert.equal(f.service.db, f.db);
  const queries = f.calls.filter(row => row[0] === "session"); assert.equal(queries.length, 2);
  for (const [, query] of queries) { assert.equal(query.where.tokenHash, "hashed-local-token"); assert.equal(query.select, f.selected); }
  assert.equal(f.service.env.RUVANAS_RETAIL_REWARDS_ENABLED, "false");
});
test("cashier server rejects malformed cookies before any database or hash call", async () => {
  for (const token of [undefined, "", "not-a-token", "A".repeat(64)]) {
    const f = fixture(token); await f.http.loadService(); assert.equal(await f.service.loadSession(), null);
    assert.deepEqual(f.calls, []);
  }
});
test("cashier page inspection passes exact target through the shared read throttle", async () => {
  const f = fixture(); assert.equal((await f.mod.loadPilotCashierPage("../invalid")).code, "INVALID_REQUEST"); assert.deepEqual(f.calls, []);
  const result = await f.mod.loadPilotCashierPage("org-one"); assert.equal(result.code, "FORBIDDEN");
  const req = f.calls[0][1]; assert.equal(req.method, "GET"); assert.equal(new URL(req.url).search, "?organisationId=org-one");
  assert.equal(req.body, undefined);
  for (const [operation, principal, limit] of [["inspectPilotCashier", null, 60], ["inspectPilotCashier", "admin:one", 15],
    ["createPilotCashier", null, 20], ["createPilotCashier", "admin:one", 5]]) {
    await f.http.rateLimit({ request: req, operation, principal }); const value = f.calls.at(-1)[1];
    assert.equal(value.limit, limit); assert.equal(value.windowMs, 60000);
  }
});
test("cashier API route exposes only the guarded POST and dynamic Node handler", async () => {
  let received;
  const mod = load(route, { "@/lib/retail-rewards/pilot-cashier-server": { pilotCashierHttp: { run: async value => { received = value; return "guarded"; } } } });
  assert.equal(mod.dynamic, "force-dynamic"); assert.equal(mod.runtime, "nodejs");
  assert.equal(mod.GET, undefined); const request = {}; assert.equal(await mod.POST(request), "guarded"); assert.equal(received, request);
});
