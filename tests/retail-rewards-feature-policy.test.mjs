import test from "node:test";
import assert from "node:assert/strict";
import { readRewardsFeaturePolicy } from "../lib/retail-rewards/feature-policy.mjs";
import { rewardsDenied } from "../lib/retail-rewards/errors.mjs";
import { pilotPreparationIsClosed } from "../lib/retail-rewards/pilot-preparation-context.mjs";
import { readPilotPreviewPolicy } from "../lib/retail-rewards/pilot-preview-policy.mjs";
import { pilotPreviewEnvironment, pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";

test("private Rewards access requires fixed, canonical UTC bounds of at most two hours", t => {
  const start = Date.parse("2026-12-12T10:45:00.000Z");
  t.mock.method(Date, "now", () => start);
  const enabled = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "true" };
  const off = { valid: false, enabled: false, publicClaimsEnabled: false };
  const bounds = pilotWindowFixture(start);
  for (const preview of [{ RUVANAS_ENVIRONMENT: "PRIVATE_PREVIEW" }, { RUVANAS_PRIVATE_PREVIEW_ENABLED: "1" },
    { RUVANAS_PRIVATE_PREVIEW_PUBLIC_SITE: "1" }, { RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED: "true" }]) {
    assert.deepEqual(readRewardsFeaturePolicy({ ...enabled, ...preview }), off);
    assert.equal(readRewardsFeaturePolicy({ ...enabled, ...preview, ...bounds }).enabled, true);
  }
  for (const key of Object.keys(bounds)) {
    for (const value of [undefined, null, false, 5, "", "2026-12-12T12:45:00+00:00", "2026-12-12T12:45:00Z",
      "2026-02-31T12:45:00.000Z", "2026-12-12T12:45:00.000Z ", {}, []]) {
      assert.deepEqual(readRewardsFeaturePolicy({ ...enabled, ...bounds, [key]: value }), off);
    }
  }
  for (const duration of [0, -1, 7_200_001]) {
    assert.deepEqual(readRewardsFeaturePolicy({ ...enabled, ...pilotWindowFixture(start, duration) }), off);
  }
  assert.equal(readRewardsFeaturePolicy({ ...enabled, ...pilotWindowFixture(start, 1_800_000) }).enabled, true);
  assert.equal(readRewardsFeaturePolicy({ ...enabled, NODE_ENV: "production" }).publicClaimsEnabled, true);
});

test("the same preview closes exactly at its end, without unlocking closed-only preparation", t => {
  const start = Date.parse("2026-12-12T10:45:00.000Z"), end = start + 7_200_000;
  let now = start;
  t.mock.method(Date, "now", () => now);
  const env = { ...pilotPreviewEnvironment(), RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "true" };
  for (const [at, open] of [[start - 1, false], [start, true], [end - 1, true], [end, false], [end + 1, false], [end + 86400000, false], [NaN, false]]) {
    now = at;
    assert.deepEqual(readRewardsFeaturePolicy(env), { enabled: open, valid: open, publicClaimsEnabled: open });
    assert.equal(readPilotPreviewPolicy({ ...env }).enabled, open);
    assert.equal(pilotPreparationIsClosed(env), false);
  }
  env.RUVANAS_RETAIL_REWARDS_ENABLED = "false";
  assert.equal(pilotPreparationIsClosed(env), true);
  assert.equal(readRewardsFeaturePolicy(env).publicClaimsEnabled, false);
});

test("Rewards flags are opt-in and public claims cannot bypass the module switch", () => {
  assert.deepEqual(readRewardsFeaturePolicy(), { enabled: false, publicClaimsEnabled: false, valid: true });
  for (const enabled of [undefined, "false", "true"]) {
    for (const publicClaims of [undefined, "false", "true"]) {
      const result = readRewardsFeaturePolicy({ RUVANAS_RETAIL_REWARDS_ENABLED: enabled, RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: publicClaims });
      assert.deepEqual(result, { enabled: enabled === "true", publicClaimsEnabled: enabled === "true" && publicClaims === "true", valid: true });
      assert.equal(Object.isFrozen(result), true);
    }
  }
});

test("misspelled, truthy or broken configuration disables both Rewards switches", () => {
  for (const bad of [null, true, false, 1, 0, "1", "TRUE", "yes", " true", "false ", "", [], {}]) {
    for (const field of ["RUVANAS_RETAIL_REWARDS_ENABLED", "RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED"]) {
      const result = readRewardsFeaturePolicy({ RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "true", [field]: bad });
      assert.deepEqual(result, { enabled: false, publicClaimsEnabled: false, valid: false });
    }
  }
  for (const env of [null, [], "true", 1, { get RUVANAS_RETAIL_REWARDS_ENABLED() { throw new Error("secret"); } }]) {
    assert.deepEqual(readRewardsFeaturePolicy(env), { enabled: false, publicClaimsEnabled: false, valid: false });
  }
});

test("Rewards denial contracts are stable, immutable and never echo unknown input", () => {
  for (const [code, status] of Object.entries({ FEATURE_DISABLED: 403, INVALID_REQUEST: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_ENTITLED: 403, LOCATION_UNAVAILABLE: 404, LIMIT_REACHED: 409, UNAVAILABLE: 503 })) {
    const result = rewardsDenied(code);
    assert.equal(result.ok, false);
    assert.equal(result.status, status);
    assert.equal(result.code, code);
    assert.equal(typeof result.error, "string");
    assert.equal(Object.isFrozen(result), true);
    assert.deepEqual(Object.keys(result), ["ok", "status", "code", "error"]);
  }
  for (const input of ["secret", "__proto__", "constructor", null, {}, new Error("database-password")]) {
    assert.deepEqual(rewardsDenied(input), rewardsDenied("UNAVAILABLE"));
  }
});
