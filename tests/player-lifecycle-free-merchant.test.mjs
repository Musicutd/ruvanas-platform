import assert from "node:assert/strict";
import test from "node:test";
import { transitionPlayerLifecycle } from "../lib/player-command-service.js";

const now = new Date("2026-12-11T08:00:00Z");
const input = { playerId: "player-1", organisationId: "shop-1", action: "CREATE_REPLACEMENT",
  note: "Synthetic hardware check", actorUserId: "owner-1", enrolmentTokenHash: "synthetic-only-hash",
  enrolmentExpiresAt: new Date(+now + 60000), now };
function fixture({ subscription = null, participation = null, afterLock } = {}) {
  const effects = [], organisation = { subscription, rewardMerchantParticipation: participation };
  const tx = {
    async $queryRaw(strings, ...values) {
      assert.match(strings.join("?"), /FROM "Organisation".*FOR SHARE/); assert.deepEqual(values, ["shop-1"]);
      effects.push("organisation-lock"); afterLock?.(organisation); return [{ id: "shop-1" }];
    },
    organisation: { async findUnique({ where, select }) {
      assert.equal(where.id, "shop-1"); assert.deepEqual(select, { subscription: { select: { id: true } }, rewardMerchantParticipation: { select: { id: true } } });
      assert.deepEqual(effects, ["organisation-lock"]); return organisation;
    } },
    player: { async updateMany() { effects.push("retire-player"); return { count: 1 }; },
      async create({ data }) { effects.push("create-player"); return { id: "replacement-1", ...data }; } },
    playerListenerLease: { async deleteMany() { effects.push("delete-lease"); } },
    playerCommand: { async updateMany() { effects.push("cancel-command"); } },
    auditLog: { async create() { effects.push("audit"); } }
  };
  return { effects, organisation,
    player: { async findFirst({ where }) { assert.equal(where.id, "player-1"); return {
      id: "player-1", organisationId: "shop-1", zoneId: "zone-1", name: "Historical player", status: "ONLINE", replacementPlayer: null
    }; } },
    async $transaction(operation) { return operation(tx); }
  };
}

test("replacement denies any free-only participation before retiring a player or issuing replacement credentials", async () => {
  for (const participation of [{ id: "free-1" }, { status: "PENDING" }, { status: "SUSPENDED" }, { status: "CLOSED" }, {}, false, "invalid"]) {
    const db = fixture({ participation });
    await assert.rejects(transitionPlayerLifecycle(db, input), /Rewards-only shop/);
    assert.deepEqual(db.effects, ["organisation-lock"]);
  }
});

test("replacement rechecks participation after the common lock instead of trusting a stale route", async () => {
  const db = fixture({ afterLock(organisation) { organisation.rewardMerchantParticipation = { id: "new-free-participation" }; } });
  await assert.rejects(transitionPlayerLifecycle(db, input), /Rewards-only shop/);
  assert.deepEqual(db.effects, ["organisation-lock"]);
});

test("replacement rejects missing or partial organisation projections instead of inheriting legacy capacity", async () => {
  for (const change of [organisation => { delete organisation.subscription; },
    organisation => { delete organisation.rewardMerchantParticipation; }, organisation => { organisation.subscription = {}; },
    organisation => { organisation.subscription = false; }]) {
    const db = fixture({ afterLock: change });
    await assert.rejects(transitionPlayerLifecycle(db, input), /Rewards-only shop/);
    assert.deepEqual(db.effects, ["organisation-lock"]);
  }
});

test("paid media and legacy nonparticipating replacements keep their existing lifecycle", async () => {
  for (const options of [{}, { subscription: { id: "separate-paid-radio" }, participation: { id: "free-1" } }]) {
    const db = fixture(options), result = await transitionPlayerLifecycle(db, input);
    assert.equal(result.replacement.id, "replacement-1");
    assert.deepEqual(db.effects, ["organisation-lock", "retire-player", "delete-lease", "cancel-command", "create-player", "audit"]);
  }
});

test("administrative revocation remains available for a historical Rewards-only player", async () => {
  const db = fixture({ participation: { id: "free-1" } });
  const result = await transitionPlayerLifecycle(db, { ...input, action: "REVOKE_SESSION", enrolmentTokenHash: null, enrolmentExpiresAt: null });
  assert.equal(result.replacement, null);
  assert.deepEqual(db.effects, ["retire-player", "delete-lease", "cancel-command", "audit"]);
});
