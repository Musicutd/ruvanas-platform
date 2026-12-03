import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { SHOPPER_STRIPE_MEMBERSHIP_EVENTS } from "../lib/retail-rewards/shopper-stripe-membership-contracts.mjs";

const migration = await readFile(new URL("../prisma/migrations/20261225000000_retail_rewards_stripe_membership_test/migration.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

test("membership migration is additive and contains no production fixtures or policy changes", () => {
  const topLevel = migration.replace(/\$\$[\s\S]*?\$\$/g, "FUNCTION_BODY").replace(/^--.*$/gm, "");
  assert.doesNotMatch(topLevel, /\b(?:INSERT|UPDATE|DELETE|TRUNCATE|DROP TABLE|DROP TYPE|DROP TRIGGER)\b(?!\s+(?:OR|ON|RESTRICT))/);
  assert.doesNotMatch(migration, /RUVANAS_.*ENABLED|CREATE OR REPLACE FUNCTION|DISABLE TRIGGER/);
  assert.match(migration, /BEGIN;[\s\S]*COMMIT;/);
  assert.match(migration, /CHECK \("source" IN \('MANUAL_INTERNAL', 'STRIPE_TEST'\)\)/);
  assert.match(schema, /model RewardShopperStripeMembershipEvent[\s\S]*@@unique\(\[stateId, nextVersion\]/);
});

test("each supported membership webhook has an immutable decision envelope", () => {
  const types = /"eventType" IN \(([\s\S]*?)\) AND/.exec(migration)?.[1];
  assert.ok(types);
  assert.deepEqual(new Set([...types.matchAll(/'([^']+)'/g)].map(match => match[1])), SHOPPER_STRIPE_MEMBERSHIP_EVENTS);
  assert.match(migration, /"nextVersion"::bigint = "previousVersion"::bigint \+ 1/);
  assert.match(migration, /"effect" NOT IN \('ACTIVATED','RENEWED'\) OR "invoiceId" IS NOT NULL/);
  assert.match(migration, /AFTER INSERT OR UPDATE ON public\."RewardShopperStripeMembership" DEFERRABLE INITIALLY DEFERRED/);
  assert.match(migration, /w\."status" IS DISTINCT FROM 'PROCESSED'/);
});

test("schema retains compound shopper binding and immutable audit relations", () => {
  for (const constraint of ["RewardStripeMember_binding_scope_fkey", "RewardStripeMember_attempt_scope_fkey", "RewardStripeMember_membership_scope_fkey"]) {
    assert.ok(schema.includes(constraint)); assert.ok(migration.includes(constraint));
  }
  assert.match(migration, /OLD\."source" IS DISTINCT FROM NEW\."source"/);
  assert.match(migration, /NEW\."paidThrough" < OLD\."paidThrough"/);
  assert.match(migration, /"RewardStripeMemberEvent_no_change" BEFORE UPDATE OR DELETE/);
  assert.match(migration, /"RewardStripeMemberEvent_no_truncate" BEFORE TRUNCATE/);
});
