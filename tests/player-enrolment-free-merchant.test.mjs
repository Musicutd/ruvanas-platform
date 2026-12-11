import assert from "node:assert/strict";
import test from "node:test";
import { enrolPlayerCode } from "../lib/player-enrolment.mjs";
const now = new Date("2026-12-11T08:00:00Z"), enrolmentTokenHash = "aa".repeat(32), sessionTokenHash = "bb".repeat(32);
function fixture({ subscription = null, participation = null, afterLock } = {}) {
  const effects = [], organisation = { subscription, rewardMerchantParticipation: participation };
  const player = { id: "player-1", organisationId: "shop-1", zoneId: "zone-1", status: "PENDING_ENROLMENT",
    enrolmentTokenHash, enrolmentExpiresAt: new Date(+now + 60000), retiredAt: null, sessionRevokedAt: null };
  const tx = {
    async $queryRaw(strings, ...values) { assert.match(strings.join("?"), /FROM "Organisation".*FOR SHARE/); assert.deepEqual(values, ["shop-1"]);
      effects.push("organisation-lock"); afterLock?.(organisation); return [{ id: "shop-1" }]; },
    organisation: { async findUnique({ where, select }) { assert.equal(where.id, "shop-1");
      assert.deepEqual(select, { subscription: { select: { id: true } }, rewardMerchantParticipation: { select: { id: true } } });
      assert.deepEqual(effects, ["organisation-lock"]); return organisation; } },
    player: { async findUnique() { return player; }, async updateMany({ data }) { effects.push("consume-code"); Object.assign(player, data); return { count: 1 }; } },
    auditLog: { async create() { effects.push("audit"); } }
  };
  return { effects, player, async $transaction(operation, options) { assert.equal(options.isolationLevel, "Serializable"); return operation(tx); } };
}
const run = db => enrolPlayerCode(db, { enrolmentTokenHash, sessionTokenHash, now, env: {} });
test("historical enrolment codes cannot enrol a Rewards-only shop or mutate its device", async () => {
  for (const participation of [{ id: "free-1" }, { status: "CLOSED" }, {}, false, "invalid"]) {
    const db = fixture({ participation }); assert.equal(await run(db), null);
    assert.deepEqual(db.effects, ["organisation-lock"]); assert.equal(db.player.enrolmentTokenHash, enrolmentTokenHash);
  }
});
test("enrolment checks current participation after the organisation lock and fails closed on incomplete projections", async () => {
  for (const afterLock of [o => { o.rewardMerchantParticipation = { id: "new-free-participation" }; },
    o => { delete o.subscription; }, o => { delete o.rewardMerchantParticipation; }]) {
    const db = fixture({ afterLock }); assert.equal(await run(db), null);
    assert.deepEqual(db.effects, ["organisation-lock"]); assert.equal(db.player.enrolmentTokenHash, enrolmentTokenHash);
  }
});
test("legacy nonparticipating and separately subscribed devices retain atomic enrolment", async () => {
  for (const options of [{}, { subscription: { id: "paid-radio" }, participation: { id: "free-1" } }]) {
    const db = fixture(options); assert.equal((await run(db)).id, "player-1");
    assert.deepEqual(db.effects, ["organisation-lock", "consume-code", "audit"]);
    assert.equal(db.player.enrolmentTokenHash, null); assert.equal(db.player.sessionTokenHash, sessionTokenHash);
  }
});
