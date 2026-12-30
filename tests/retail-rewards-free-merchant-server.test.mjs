import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import * as contracts from "../lib/retail-rewards/free-merchant-setup-contracts.mjs";
import * as http from "../lib/retail-rewards/free-merchant-setup-http.mjs";

const require = createRequire(import.meta.url);
const filename = "lib/retail-rewards/free-merchant-setup-server.js";
const code = require("next/dist/build/swc").transformSync(readFileSync(new URL(`../${filename}`, import.meta.url), "utf8"), {
  filename, jsc: { parser: { syntax: "ecmascript" }, target: "es2022" }, module: { type: "commonjs" }
}).code;
const origin = "https://rewards.example.invalid";
const create = { operation: "create", name: "Synthetic shop", ownerName: "Example owner",
  ownerEmail: "owner@example.invalid", password: "synthetic fixture only", locationName: "Example location",
  timezone: "Europe/Malta", city: "Hamrun", countryCode: "MT", confirmCreate: true };
const activate = { operation: "transition", organisationId: "org-1", expectedVersion: 1, status: "ACTIVE", confirm: true };
const consent = { operation: "setDiscoveryConsent", organisationId: "org-1", expectedVersion: 2,
  expectedNetworkOptIn: false, networkOptIn: true, confirm: true };

// Use the real server composition and HTTP validation with one simulated rate-limit window.
function fixture() {
  const counts = new Map(), writes = [];
  let userId;
  const service = {
    list: () => ({ ok: true, merchants: [], page: 1, total: 0, pageSize: 20, policy: contracts.FREE_MERCHANT_SETUP_LIMITS }),
    run(input) {
      writes.push(input.operation);
      return { ok: true, ownerId: null, locationId: null, merchant: {
        id: "participation-1", organisationId: "org-1", name: create.name, slug: "synthetic-shop",
        status: input.operation === "create" ? "PENDING" : "ACTIVE", version: input.operation === "create" ? 1 : 2,
        policyVersion: 1, startsAt: "2026-12-07T10:00:00.000Z", expiresAt: null,
        limits: contracts.FREE_MERCHANT_SETUP_LIMITS, networkOptIn: input.networkOptIn ?? false
      } };
    }
  };
  const deps = {
    "@/lib/auth": { getCurrentSession: async () => ({ userId }) },
    "@/lib/prisma": { prisma: {} },
    "@/lib/rate-limit": {
      createRateLimitKey: scope => `${scope}:same-ip`,
      consumeRateLimit({ key, limit, windowMs }) {
        assert.equal(windowMs, 60_000);
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return { allowed: count <= limit };
      }
    },
    "./free-merchant-setup-contracts.mjs": { authorizeFreeMerchantSetup: session => ({ ok: true, userId: session.userId }) },
    "./free-merchant-setup-http.mjs": http,
    "./free-merchant-setup-service.mjs": { createFreeMerchantSetupService: () => service }
  };
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, process: { env: { RUVANAS_PUBLIC_URL: origin } },
    require(name) { assert.ok(Object.hasOwn(deps, name), name); return deps[name]; } }, { filename });
  async function send(input, admin = "admin-1") {
    userId = admin;
    const request = new Request(`${origin}/api/admin/retail-rewards/merchants`, input ? {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(input)
    } : {});
    return (await module.exports.freeMerchantSetupHttp.run(request)).status;
  }
  return { send, writes };
}

test("merchant refreshes leave all five writes available to the same Super Admin", async () => {
  const { send, writes } = fixture();
  assert.equal(await send(), 200);
  for (const operation of [create, activate, consent]) {
    assert.equal(await send(operation), operation === create ? 201 : 200);
    assert.equal(await send(), 200);
  }
  assert.equal(await send(activate), 200);
  assert.equal(await send(activate), 200);
  assert.equal(await send(activate), 429);
  assert.deepEqual(writes, ["create", "transition", "setDiscoveryConsent", "transition", "transition"]);
  assert.equal(await send(), 200);
});

test("the shared IP retains separate 60-read and 20-write limits across administrators", async () => {
  const { send, writes } = fixture();
  for (let i = 0; i < 60; i++) assert.equal(await send(), 200);
  assert.equal(await send(null, "another-admin"), 429);
  for (let i = 0; i < 20; i++) assert.equal(await send(activate, `admin-${i}`), 200);
  assert.equal(await send(activate, "another-admin"), 429);
  assert.equal(writes.length, 20);
});
