import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { isFreeRewardsOnlyOrganisation } from "../lib/rewards-only-audio-boundary.mjs";
import { resolveEntitlements } from "../lib/entitlements.mjs";
import { subscriberLocationAllowance } from "../lib/subscriber-locations.mjs";

test("participation presence cannot imply audio, music, uploads or zones; genuine radio and legacy remain separate", () => {
  for (const record of [{ id: "free-1", status: "ACTIVE" }, { status: "PENDING" }, { status: "CLOSED" }, {}, false, "invalid"]) {
    assert.equal(isFreeRewardsOnlyOrganisation({ subscription: null, rewardMerchantParticipation: record }), true);
    assert.equal(isFreeRewardsOnlyOrganisation({ subscription: { id: "paid-radio" }, rewardMerchantParticipation: record }), false);
  }
  assert.equal(isFreeRewardsOnlyOrganisation({ subscription: null, rewardMerchantParticipation: null }), false);
  assert.equal(isFreeRewardsOnlyOrganisation({ subscription: null }), false);
  const entitlements = resolveEntitlements(null);
  for (const flag of ["serviceEnabled", "retailRadioEnabled", "licensedMusicCatalogueEnabled", "promoUploadEnabled", "studioBasicEnabled", "schoolRadioEnabled", "digitalSignageEnabled"]) assert.equal(entitlements[flag], false);
  assert.equal(entitlements.streamLimit, 0); assert.equal(subscriberLocationAllowance(null).enabled, false);
});

test("device authentication loads current participation and denies free-only before either normal or Retail test fallback", async () => {
  const source = await readFile(new URL("../lib/player-auth.js", import.meta.url), "utf8");
  assert.match(source, /rewardMerchantParticipation: \{ select: \{ id: true \} \}/);
  const blocked = source.indexOf("if (player && isFreeRewardsOnlyOrganisation(player.organisation)) return null;");
  assert.ok(blocked > 0);
  assert.ok(blocked < source.indexOf("if (player && resolveEntitlements"));
  assert.ok(blocked < source.indexOf("return loadRetailTestPlayerByTokenHash"));
});
