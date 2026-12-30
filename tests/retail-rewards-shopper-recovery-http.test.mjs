import test from "node:test";
import assert from "node:assert/strict";
import { pilotPreviewEnvironment, pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";
import { shopperRecoveryEnabled } from "../lib/retail-rewards/shopper-recovery-policy.mjs";
import { createShopperRecoveryHttp } from "../lib/retail-rewards/shopper-recovery-http.mjs";
import { pilotPreviewRoute } from "../lib/retail-rewards/pilot-preview-routes.mjs";

const origin = "https://preview.example.invalid";
const base = "/api/rewards/auth/password-recovery/";
const email = "shopper@example.invalid";
const token = "ab".repeat(32);
const input = { request: { email }, reset: { token, password: "A synthetic shopper passphrase" } };

function environment(overrides = {}) {
  return { ...pilotPreviewEnvironment(), NODE_ENV: "production",
    RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: "true",
    SESSION_SECRET: "test-only-".repeat(4),
    NOTIFICATION_EMAIL_ENDPOINT: "https://mail.example.invalid/endpoint",
    NOTIFICATION_EMAIL_FROM: "recovery@example.invalid",
    NOTIFICATION_EMAIL_TOKEN: "synthetic-".repeat(3), ...overrides };
}

function request(operation, { method = "POST", headers = {}, body = JSON.stringify(input[operation]), suffix = "" } = {}) {
  return new Request(origin + base + operation + suffix, {
    method, headers: { origin, "content-type": "application/json", ...headers },
    ...(method === "GET" ? {} : { body })
  });
}

function harness({ env = environment(), limit, send, reset, defer } = {}) {
  const limits = [], tasks = [], calls = [];
  const api = createShopperRecoveryHttp({
    env, defer: defer || (task => tasks.push(task)),
    rateLimit: async ({ operation, identity }) => {
      limits.push({ operation, identity });
      return limit ? limit(identity, operation) : { allowed: true };
    },
    service: {
      request: async body => { calls.push(body); return send?.(body); },
      reset: async body => { calls.push(body); return reset ? reset(body) : true; }
    }
  });
  return { limits, tasks, calls, run: (operation, options) => api[operation](request(operation, options)) };
}

async function check(response, status, code) {
  assert.equal(response.status, status);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("location"), null);
  assert.deepEqual(await response.json(), code ? { ok: false, code } : { ok: true });
}

test("private recovery requires explicit shopper opt-in, configured mail and a valid time-bound pilot", async () => {
  assert.equal(shopperRecoveryEnabled(), false);
  assert.equal(shopperRecoveryEnabled(null), false);
  assert.equal(shopperRecoveryEnabled(environment()), true);
  for (const patch of [
    ...[undefined, "false", "TRUE", "1", true].map(flag => ({ RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: flag })),
    { RUVANAS_RETAIL_REWARDS_ENABLED: "false" }, { RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "false" },
    { RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "false" }, { RUVANAS_PRIVATE_PREVIEW_ENABLED: "0" },
    { RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED: "false" }, { RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED: "false" },
    { RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: "[]" }, { RUVANAS_PUBLIC_URL: undefined },
    { RUVANAS_PUBLIC_URL: origin + "/path" }, { RUVANAS_PUBLIC_URL: "http://preview.example.invalid" },
    { SESSION_SECRET: "s".repeat(31) + " " }, { NOTIFICATION_EMAIL_TOKEN: "" },
    { ACCOUNT_RECOVERY_EMAIL_TRANSPORT: "smtps" }, { RUVANAS_RETAIL_REWARDS_PILOT_EXPIRES_AT: undefined },
    pilotWindowFixture(Date.now() - 180_000, 60_000), pilotWindowFixture(Date.now() + 180_000),
    pilotWindowFixture(Date.now(), 7_200_001)
  ]) {
    const env = environment(patch);
    assert.equal(shopperRecoveryEnabled(env), false, Object.keys(patch).join(", "));
    const h = harness({ env });
    for (const operation of ["request", "reset"]) await check(await h.run(operation), 403, "FEATURE_DISABLED");
    assert.deepEqual([h.limits, h.tasks, h.calls], [[], [], []]);
  }
});

function complimentaryEnvironment() {
  return { NODE_ENV: "production", RUVANAS_PUBLIC_URL: origin + "/",
    RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED: "false", RUVANAS_PUBLIC_REGISTRATION_ENABLED: "false",
    SESSION_SECRET: "test-only-".repeat(4), NOTIFICATION_EMAIL_ENDPOINT: "https://mail.example.invalid/endpoint",
    NOTIFICATION_EMAIL_FROM: "recovery@example.invalid", NOTIFICATION_EMAIL_TOKEN: "synthetic-".repeat(3) };
}

test("ordinary recovery requires a trusted HTTPS origin and cannot reopen a closed or misconfigured rehearsal", async t => {
  t.mock.method(Date, "now", () => Date.parse("2027-03-21T00:00:00Z"));
  const active = complimentaryEnvironment();
  const h = harness({ env: active });
  await check(await h.run("request", { headers: { origin: "https://another.example.invalid" } }), 403, "INVALID_REQUEST");
  await check(await h.run("request"), 202);
  assert.equal(h.tasks.length, 1);
  assert.deepEqual(h.calls, []);
  await h.tasks[0]();
  assert.deepEqual(h.calls, [{ email }]);
  await check(await h.run("reset"), 200);
  for (const patch of [
    { RUVANAS_RETAIL_REWARDS_ENABLED: "false" }, { RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "false" },
    { RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "false" }, { RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: undefined },
    { RUVANAS_PRIVATE_PREVIEW_ENABLED: "1" }, { RUVANAS_PRIVATE_PREVIEW_PUBLIC_SITE: "1" },
    { RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: '["shop"]', RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED: "true" },
    { RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED: "invalid" }, pilotWindowFixture(),
    { RUVANAS_RETAIL_REWARDS_PILOT_EXPIRES_AT: new Date().toISOString() },
    { RUVANAS_ENVIRONMENT: "PRIVATE_PREVIEW" }, { NOTIFICATION_EMAIL_TOKEN: "" }, { SESSION_SECRET: "short" },
    ...[undefined, "http://localhost", "http://example.invalid", "https://user@example.invalid", origin + "/a",
      origin + "#", origin + "?", origin + "/../", " " + origin].map(value => ({ RUVANAS_PUBLIC_URL: value }))
  ]) {
    const disabled = harness({ env: { ...active, ...patch } });
    for (const op of ["request", "reset"]) await check(await disabled.run(op), 403, "FEATURE_DISABLED");
    assert.deepEqual([disabled.limits, disabled.tasks, disabled.calls], [[], [], []]);
  }
});

test("the shopper link and both endpoints follow the exact Malta term without affecting private pilots", async t => {
  const start = Date.parse("2027-03-20T23:00:00Z"), end = Date.parse("2028-03-20T23:00:00Z");
  let now;
  t.mock.method(Date, "now", () => now);
  const env = complimentaryEnvironment();
  for (const [instant, available] of [[start - 1, false], [start, true], [end - 1, true], [end, false]]) {
    now = instant;
    assert.equal(shopperRecoveryEnabled(env), available);
    assert.equal(shopperRecoveryEnabled(environment()), true);
    const h = harness({ env });
    for (const op of ["request", "reset"]) {
      await check(await h.run(op), available ? (op === "request" ? 202 : 200) : 403, available ? undefined : "FEATURE_DISABLED");
    }
    if (!available) assert.deepEqual([h.limits, h.tasks, h.calls], [[], [], []]);
  }
});

test("a request cannot switch recovery authority during throttling or before deferred delivery", async t => {
  t.mock.method(Date, "now", () => Date.parse("2027-04-04T12:00:00Z"));
  for (const patch of [
    { RUVANAS_PUBLIC_URL: "https://new-site.example.invalid" },
    { SESSION_SECRET: "different-test-secret".repeat(2) },
    pilotPreviewEnvironment()
  ]) {
    for (const operation of ["request", "reset"]) {
      const env = complimentaryEnvironment();
      const h = harness({ env, limit: identity => {
        if (identity) Object.assign(env, patch);
        return { allowed: true };
      } });
      await check(await h.run(operation), 403, "FEATURE_DISABLED");
      assert.equal(shopperRecoveryEnabled(env), true);
      assert.deepEqual([h.tasks, h.calls], [[], []]);
    }
    const env = complimentaryEnvironment(), queued = harness({ env });
    await check(await queued.run("request"), 202);
    Object.assign(env, patch);
    await queued.tasks[0]();
    assert.deepEqual(queued.calls, []);
  }
  const pilot = environment(), queued = harness({ env: pilot });
  await check(await queued.run("request"), 202);
  pilot.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = '["another-shop"]';
  assert.equal(shopperRecoveryEnabled(pilot), true);
  await queued.tasks[0]();
  assert.deepEqual(queued.calls, []);
});

test("only exact shopper recovery page reads and API posts classify as pilot bootstrap routes", () => {
  for (const [path, methods] of [["/rewards/forgot-password", ["GET", "HEAD"]],
    ["/rewards/reset-password", ["GET", "HEAD"]], [base + "request", ["POST"]], [base + "reset", ["POST"]]]) {
    for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"]) {
      assert.equal(pilotPreviewRoute(path, method), methods.includes(method) ? "BOOTSTRAP" : null);
      assert.equal(pilotPreviewRoute(path, method, true), null);
    }
    for (const suffix of ["/", "/extra", "%2Fextra", "?token=private"]) {
      assert.equal(pilotPreviewRoute(path + suffix, methods[0]), null);
    }
  }
  assert.equal(pilotPreviewRoute("/forgot-password", "GET"), null);
  assert.equal(pilotPreviewRoute("/api/auth/password-recovery/request", "POST"), null);
  assert.equal(pilotPreviewRoute(base + "login", "POST"), null);
});

test("method, origin and query checks run before throttling and processing private data", async () => {
  for (const operation of ["request", "reset"]) {
    const h = harness();
    const wrongMethod = await h.run(operation, { method: "GET" });
    assert.equal(wrongMethod.headers.get("allow"), "POST");
    await check(wrongMethod, 405, "INVALID_REQUEST");
    for (const headers of [{ origin: "" }, { origin: "null" }, { origin: "https://other.example.invalid" },
      { "sec-fetch-site": "cross-site" }]) {
      await check(await h.run(operation, { headers }), 403, "INVALID_REQUEST");
    }
    await check(await h.run(operation, { suffix: "?token=" + token }), 400, "INVALID_REQUEST");
    assert.deepEqual([h.limits, h.tasks, h.calls], [[], [], []]);
  }
});

test("bad JSON, excess bytes and non-shopper payloads stop after the IP check", async () => {
  for (const operation of ["request", "reset"]) {
    const h = harness();
    const invalid = operation === "request" ? [{ email: "broken" }, { email, role: "OWNER" }, { ...input.reset }] :
      [{ ...input.reset, token: token.toUpperCase() }, { ...input.reset, token: token.slice(1) },
        { ...input.reset, password: "a".repeat(14) }, { ...input.reset, password: "é".repeat(37) },
        { ...input.reset, shopperId: "other" }, { ...input.reset, email }, { email }];
    const cases = [{ headers: { "content-type": "text/plain" } }, { headers: { "content-length": "8193" } },
      { body: "{" }, { body: new Uint8Array([0xff]) }, { body: " ".repeat(8192) + JSON.stringify(input[operation]) },
      ...invalid.map(value => ({ body: JSON.stringify(value) }))];
    for (const options of cases) await check(await h.run(operation, options), 400, "INVALID_REQUEST");
    assert.equal(h.limits.length, cases.length);
    assert.ok(h.limits.every(entry => entry.identity === undefined));
    assert.deepEqual([h.tasks, h.calls], [[], []]);
  }
});

test("lookup and delivery wait until after an identical response for known, unknown and throttled emails", async () => {
  let expectedHeaders;
  for (const outcome of ["eligible", "unknown", "throttled", "mail failed"]) {
    const h = harness({
      limit: identity => ({ allowed: !identity || outcome !== "throttled", retryAfterSeconds: 30 }),
      send: () => {
        if (outcome === "mail failed") throw new Error("private provider failure " + email);
        return outcome === "eligible" ? { privateLink: token } : undefined;
      }
    });
    const response = await h.run("request", { body: JSON.stringify({ email: " SHOPPER@Example.Invalid " }) });
    await check(response, 202);
    expectedHeaders ??= [...response.headers];
    assert.deepEqual([...response.headers], expectedHeaders);
    assert.equal(response.headers.has("retry-after"), false);
    assert.deepEqual(h.limits, [{ operation: "request", identity: undefined }, { operation: "request", identity: email }]);
    assert.deepEqual(h.calls, []);
    if (outcome === "throttled") assert.equal(h.tasks.length, 0);
    else {
      assert.equal(h.tasks.length, 1);
      await h.tasks[0]();
      assert.deepEqual(h.calls, [{ email }]);
    }
  }
});

test("IP limits hide body validity and reset throttling is scoped to the token", async () => {
  for (const operation of ["request", "reset"]) {
    const h = harness({ limit: () => ({ allowed: false, retryAfterSeconds: 37 }) });
    const result = await h.run(operation, { body: "invalid" });
    await check(result, 429, "RATE_LIMITED");
    assert.equal(result.headers.get("retry-after"), "37");
    assert.deepEqual(h.limits, [{ operation, identity: undefined }]);
    assert.deepEqual([h.tasks, h.calls], [[], []]);
  }
  const h = harness({ limit: identity => ({ allowed: !identity, retryAfterSeconds: 12 }) });
  const result = await h.run("reset");
  await check(result, 429, "RATE_LIMITED");
  assert.equal(result.headers.get("retry-after"), "12");
  assert.deepEqual(h.limits, [{ operation: "reset", identity: undefined }, { operation: "reset", identity: token }]);
  assert.deepEqual([h.tasks, h.calls], [[], []]);
});

test("reset waits for a verified password change, with no login, redirect or secret in either reply", async () => {
  const same = harness({ reset: () => "PASSWORD_UNCHANGED" });
  await check(await same.run("reset"), 400, "PASSWORD_UNCHANGED");
  const unexpected = harness({ reset: () => ({}) });
  await check(await unexpected.run("reset"), 400, "RESET_UNAVAILABLE");
  for (const changed of [true, false]) {
    const h = harness({ reset: () => changed });
    await check(await h.run("reset"), changed ? 200 : 400, changed ? undefined : "RESET_UNAVAILABLE");
    assert.deepEqual(h.calls, [input.reset]);
    assert.deepEqual(h.tasks, []);
  }
});

test("rate, dispatch and reset failures have one sanitised response", async () => {
  const fail = () => { throw new Error([email, token, input.reset.password, "PRIVATE_DIAGNOSTIC"].join(" ")); };
  for (const [operation, options] of [["request", { limit: fail }], ["reset", { limit: fail }],
    ["request", { defer: fail }], ["reset", { reset: fail }]]) {
    await check(await harness(options).run(operation), 503, "UNAVAILABLE");
  }
});

test("when the pilot expires during the identity check neither recovery operation proceeds", async t => {
  const start = Date.now();
  let now = start;
  t.mock.method(Date, "now", () => now);
  for (const operation of ["request", "reset"]) {
    now = start;
    const h = harness({ env: environment(pilotWindowFixture(start, 60_000)),
      limit: identity => { if (identity) now += 60_000; return { allowed: true }; } });
    await check(await h.run(operation), 403, "FEATURE_DISABLED");
    assert.equal(h.limits.length, 2);
    assert.deepEqual([h.tasks, h.calls], [[], []]);
  }
});
