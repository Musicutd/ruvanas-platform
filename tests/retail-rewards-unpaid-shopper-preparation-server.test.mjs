import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as ids from "../lib/retail-rewards/contracts.mjs";
const require = createRequire(import.meta.url), { transformSync } = require("next/dist/build/swc");
const compile = path => transformSync(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
  filename: path, jsc: { parser: { syntax: "ecmascript" }, target: "es2022" }, module: { type: "commonjs" }
}).code;
const source = compile("lib/retail-rewards/unpaid-shopper-preparation-server.js"), route = compile("app/api/admin/retail-rewards/preparation/unpaid-shopper/route.js");
function load(source, mocks) {
  const module = { exports: {} }; vm.runInNewContext(source, { module, exports: module.exports, Date, process: { env: { RUVANAS_RETAIL_REWARDS_ENABLED: "false" } },
    require(name) { assert.ok(Object.hasOwn(mocks, name), `unexpected dependency:${name}`); return mocks[name]; }, fetch() { throw Error("No network permitted"); } });
  return module.exports;
}
function fixture({ token = "a".repeat(64), configured = true } = {}) {
  const calls = []; let http, service;
  const selected = { id: true }, session = { id: "session-test" }, config = { accountId: "acct_Synthetic" }, provider = { inspectCustomer() { throw Error("No provider call permitted"); } };
  const db = { session: { findUnique: async query => { calls.push(["session", query]); return session; } } };
  const mod = load(source, {
    "next/headers": { cookies: async () => ({ get(name) { assert.equal(name, "session"); return { value: token }; } }), headers: async () => new Headers() },
    "@/lib/prisma": { prisma: db }, "@/lib/session-lookup": { SESSION_COOKIE: "session", hashSessionToken(value) { calls.push(["hash", value]); return "hashed-synthetic"; } },
    "@/lib/rate-limit": { createRateLimitKey: () => "synthetic-ip", consumeRateLimit: async value => { calls.push(["rate", value]); return { allowed: true }; } },
    "./pilot-preparation-context.mjs": { PILOT_PREPARATION_SESSION_SELECT: selected }, "./contracts.mjs": ids,
    "./unpaid-shopper-preparation-contracts.mjs": { authorizeUnpaidShopperPreparationSession(value, now, env) { calls.push(["authority", value]); assert.ok(now instanceof Date); assert.equal(env.RUVANAS_RETAIL_REWARDS_ENABLED, "false"); return { ok: true, userId: "admin-test" }; } },
    "./unpaid-shopper-preparation-service.mjs": { createUnpaidShopperPreparationService(options) { service = options; return {}; } },
    "./unpaid-shopper-stripe-preparation-provider.mjs": {
      readUnpaidShopperStripePreparationConfig: () => configured ? config : null,
      createUnpaidShopperStripePreparationProvider(options) { assert.equal(options.config, config); assert.equal(options.env.RUVANAS_RETAIL_REWARDS_ENABLED, "false"); return provider; }
    },
    "./unpaid-shopper-preparation-http.mjs": { createUnpaidShopperPreparationHttp(options) { http = options; return { read: async request => { calls.push(["read", request]); return Response.json({ ok: false, code: "FORBIDDEN" }); } }; } }
  });
  return { mod, calls, db, selected, session, provider, config, get http() { return http; }, get service() { return service; } };
}
test("unpaid server uses ordinary DB session without extending it and preserves closed flags", async () => {
  const f = fixture(); await f.http.authorize(); await f.http.loadService(); assert.equal(await f.service.loadSession(), f.session);
  assert.equal(f.service.db, f.db); assert.equal(f.service.config, f.config); assert.equal(f.service.provider, f.provider);
  assert.equal(f.service.env.RUVANAS_RETAIL_REWARDS_ENABLED, "false");
  for (const [, query] of f.calls.filter(row => row[0] === "session")) { assert.equal(query.where.tokenHash, "hashed-synthetic"); assert.equal(query.select, f.selected); }
});
test("unpaid server rejects malformed cookies and supports missing sandbox configuration without provider access", async () => {
  for (const token of [null, "", "bad", "A".repeat(64)]) { const f = fixture({ token, configured: false }); await f.http.loadService();
    assert.equal(await f.service.loadSession(), null); assert.deepEqual(f.calls, []); assert.equal(f.service.config, null); assert.equal(f.service.provider, null); }
});
test("unpaid page scope and rate limits pass through guarded read", async () => {
  const f = fixture(); assert.equal((await f.mod.loadUnpaidShopperPreparationPage("../foreign")).code, "INVALID_REQUEST"); assert.deepEqual(f.calls, []);
  assert.equal((await f.mod.loadUnpaidShopperPreparationPage("org-test")).code, "FORBIDDEN");
  const req = f.calls[0][1]; assert.equal(req.method, "GET"); assert.equal(new URL(req.url).search, "?organisationId=org-test"); assert.equal(req.body, undefined);
  for (const [operation, principal, limit] of [["unpaidShopper:inspect", null, 60], ["unpaidShopper:inspect", "admin:test", 15], ["unpaidShopper:write", null, 20], ["unpaidShopper:write", "admin:test", 5]]) {
    await f.http.rateLimit({ request: req, operation, principal }); assert.equal(f.calls.at(-1)[1].limit, limit); assert.equal(f.calls.at(-1)[1].windowMs, 60000); }
});
test("unpaid route delegates only guarded GET and POST with dynamic Node runtime", async () => {
  const calls = [], mod = load(route, { "@/lib/retail-rewards/unpaid-shopper-preparation-server": { unpaidShopperPreparationHttp: {
    read: value => { calls.push(["read", value]); return "guarded-read"; }, write: value => { calls.push(["write", value]); return "guarded-write"; }
  } } });
  const request = {}; assert.equal(mod.GET(request), "guarded-read"); assert.equal(mod.POST(request), "guarded-write"); assert.equal(calls[0][1], request); assert.equal(calls[1][1], request);
  assert.equal(mod.dynamic, "force-dynamic"); assert.equal(mod.runtime, "nodejs"); assert.equal(mod.DELETE, undefined); assert.equal(mod.PATCH, undefined);
});
