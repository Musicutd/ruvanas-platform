import test from "node:test";
import assert from "node:assert/strict";
import { connectedRequest } from "../lib/retail-rewards/connected-voucher-ui.mjs";
import { createShopperSavedWalletHttp } from "../lib/retail-rewards/shopper-saved-wallet-http.mjs";
import { createShopperSavedWalletService } from "../lib/retail-rewards/shopper-saved-wallet-service.mjs";
import { savedWalletNextRequest, SAVED_WALLET_TEST_ORIGIN } from "./fixtures/saved-wallet-next-request.mjs";

const BASE = "/api/rewards/saved-wallet";
const ON = Object.freeze({ RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_PUBLIC_URL: SAVED_WALLET_TEST_ORIGIN });
const shopper = Object.freeze({ ok: true, shopperId: "shopper-own", sessionId: "session-own", membershipId: "membership-own" });

function fixture(env = ON) {
  const calls = [], deletions = [];
  const rows = new Map([
    ["saved-own", { id: "saved-own", shopperId: shopper.shopperId }],
    ["saved-other", { id: "saved-other", shopperId: "shopper-other" }]
  ]);
  const db = {
    async $transaction(work) { calls.push("transaction"); return work(db); },
    rewardSavedVoucher: {
      async deleteMany({ where }) {
        calls.push("delete"); deletions.push(where);
        const row = rows.get(where.id);
        if (!row || row.shopperId !== where.shopperId) return { count: 0 };
        rows.delete(where.id); return { count: 1 };
      }
    }
  };
  const service = createShopperSavedWalletService({ db, env,
    loadShopper: async () => { calls.push("service-auth"); return shopper; } });
  const http = createShopperSavedWalletHttp({ env,
    authorize: async () => { calls.push("http-auth"); return shopper; },
    rateLimit: async ({ access }) => { calls.push(access ? "shopper-limit" : "ip-limit"); return { allowed: true }; },
    loadService: async () => { calls.push("load-service"); return service; }
  });
  return { http, rows, calls, deletions };
}

function jsonDelete(body = "{}", headers = {}) {
  return { method: "DELETE", headers: { "Content-Type": "application/json", ...headers }, body };
}

function assertNoRemoval(h) {
  assert.equal(h.calls.includes("http-auth"), false);
  assert.equal(h.calls.includes("load-service"), false);
  assert.equal(h.calls.includes("transaction"), false);
  assert.equal(h.calls.includes("delete"), false);
  assert.deepEqual([...h.rows.keys()], ["saved-own", "saved-other"]);
}

test("Next adapts bodyless DELETE to a non-null empty stream that the wallet handler rejects", async () => {
  const native = new Request(`${SAVED_WALLET_TEST_ORIGIN}${BASE}/saved-own`, { method: "DELETE" });
  assert.equal(native.body, null);
  const request = savedWalletNextRequest(`${BASE}/saved-own`, { method: "DELETE" });
  assert.notEqual(request.body, null);
  const h = fixture(), response = await h.http.remove(request, "saved-own");
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "INVALID_REQUEST");
  assertNoRemoval(h);
});

test("connectedRequest JSON empty-object DELETE survives Next adaptation and removes only the owned bookmark", async () => {
  const h = fixture(), emitted = [];
  const transport = async (path, options) => {
    emitted.push({ path, options });
    const request = savedWalletNextRequest(path, options);
    assert.notEqual(request.body, null);
    assert.equal(request.headers.get("content-type"), "application/json");
    assert.equal(await request.clone().text(), "{}");
    return h.http.remove(request, "saved-own");
  };
  const result = await connectedRequest(transport, `${BASE}/saved-own`, { method: "DELETE", body: {} });
  assert.deepEqual(result, { ok: true, removed: true });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].options.credentials, "same-origin");
  assert.deepEqual(h.deletions, [{ id: "saved-own", shopperId: shopper.shopperId }]);
  assert.deepEqual([...h.rows.keys()], ["saved-other"]);
});

test("adapted empty-object DELETE keeps repeat, absent and foreign bookmark responses indistinguishable", async () => {
  const h = fixture();
  for (const id of ["saved-own", "saved-own", "saved-absent", "saved-other"]) {
    const response = await h.http.remove(savedWalletNextRequest(`${BASE}/${id}`, jsonDelete()), id);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, removed: true });
    assert.deepEqual(h.deletions.at(-1), { id, shopperId: shopper.shopperId });
  }
  assert.deepEqual([...h.rows.keys()], ["saved-other"]);
});

for (const [label, body] of [
  ["malformed JSON", "{"],
  ["empty JSON stream", ""],
  ["null", "null"],
  ["array", "[]"],
  ["nonempty object", '{"unexpected":true}'],
  ["shopper selector", '{"shopperId":"shopper-other"}'],
  ["tenant selector", '{"organisationId":"organisation-other"}'],
  ["bookmark selector", '{"id":"saved-other"}']
]) {
  test(`Next-adapted DELETE rejects ${label} before authorisation or deletion`, async () => {
    const h = fixture();
    const response = await h.http.remove(savedWalletNextRequest(`${BASE}/saved-own`, jsonDelete(body)), "saved-own");
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "INVALID_REQUEST");
    assertNoRemoval(h);
  });
}

test("Next-adapted DELETE rejects non-JSON content without reaching the service", async () => {
  const h = fixture();
  const response = await h.http.remove(savedWalletNextRequest(`${BASE}/saved-own`, jsonDelete("{}", { "Content-Type": "text/plain" })), "saved-own");
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "INVALID_REQUEST");
  assertNoRemoval(h);
});

test("Next-adapted DELETE cannot choose another shopper or tenant through the query string", async () => {
  for (const query of ["shopperId=shopper-other", "organisationId=organisation-other"]) {
    const h = fixture();
    const response = await h.http.remove(savedWalletNextRequest(`${BASE}/saved-own?${query}`, jsonDelete()), "saved-own");
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "INVALID_REQUEST");
    assert.deepEqual(h.calls, []);
    assertNoRemoval(h);
  }
});

test("Next-adapted DELETE retains same-origin and same-site enforcement", async () => {
  for (const headers of [{ Origin: "https://other.invalid" }, { "Sec-Fetch-Site": "cross-site" }]) {
    const h = fixture();
    const response = await h.http.remove(savedWalletNextRequest(`${BASE}/saved-own`, jsonDelete("{}", headers)), "saved-own");
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "FORBIDDEN");
    assert.deepEqual(h.calls, []);
    assertNoRemoval(h);
  }
});

test("disabled Rewards or shopper feature blocks adapted DELETE before every dependency", async () => {
  for (const env of [{}, { ...ON, RUVANAS_RETAIL_REWARDS_ENABLED: "false" }, { ...ON, RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "false" }]) {
    const h = fixture(env);
    const response = await h.http.remove(savedWalletNextRequest(`${BASE}/saved-own`, jsonDelete()), "saved-own");
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "FEATURE_DISABLED");
    assert.deepEqual(h.calls, []);
    assertNoRemoval(h);
  }
});

test("saved-wallet removal does not accept PATCH through the Next adapter", async () => {
  const h = fixture();
  const response = await h.http.remove(savedWalletNextRequest(`${BASE}/saved-own`, { ...jsonDelete(), method: "PATCH" }), "saved-own");
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "DELETE");
  assert.deepEqual(h.calls, []);
  assertNoRemoval(h);
});
