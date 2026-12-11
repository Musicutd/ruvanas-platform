import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(new URL("../prisma/migrations/20261229000000_free_shopper_access_renewal/migration.sql", import.meta.url), "utf8");
const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

test("free shopper renewal adds a membership-only audit action without changing rows or existing protection", () => {
  assert.match(migration, /ALTER TYPE public\."RewardPilotAuditAction" ADD VALUE 'FREE_SHOPPER_ACCESS_RENEWED'/);
  assert.match(schema, /enum RewardPilotAuditAction \{[^}]*PILOT_ACCESS_RENEWED\s+FREE_SHOPPER_ACCESS_RENEWED/s);
  assert.match(schema, /@@unique\(\[organisationId, action, requestId\], map: "RewardPilotAuditEvent_request_key"\)/);
  const executable = migration.replace(/^--.*$/gm, "");
  assert.doesNotMatch(executable, /\b(?:UPDATE|DELETE|TRUNCATE|INSERT|DROP TRIGGER|DROP TABLE|DROP TYPE|DROP INDEX)\b/);
  assert.match(migration, /BEGIN;[\s\S]*COMMIT;/);
  assert.doesNotMatch(migration, /CREATE OR REPLACE FUNCTION/);
});

test("additive checks preserve old action pairs and route old events through their original validators", () => {
  assert.match(migration, /"targetType" = 'PROGRAM' AND "action"::text IN \('PROGRAM_PREPARED', 'PILOT_ACCESS_RENEWED'\)/);
  assert.match(migration, /"targetType" = 'SHOPPER' AND "action"::text IN \('SHOPPER_INVITED', 'INVITATION_REISSUED', 'INVITATION_REVOKED', 'FREE_SHOPPER_ACCESS_RENEWED'\)/);
  assert.match(migration, /WHEN "action"::text = 'PILOT_ACCESS_RENEWED' THEN[\s\S]*public\.ruvanas_rewards_pilot_renewal_metadata_valid\("metadataJson"\)/);
  assert.match(migration, /ELSE public\.ruvanas_rewards_pilot_audit_metadata_valid\("metadataJson"\) END/);
  assert.match(migration, /"targetId" = "metadataJson"->>'shopperId'/);
  assert.doesNotMatch(migration, /"action"\s*(?:=|IN)[\s\S]{0,80}FREE_SHOPPER_ACCESS_RENEWED/);
});

test("renewal metadata has exactly ten typed safe keys and an exact UUID request", () => {
  assert.match(migration, /jsonb_object_keys\(metadata\)\) <> 10/);
  assert.match(migration, /octet_length\(metadata::text\) > 2048/);
  for (const key of ["status", "shopperId", "membershipId", "participationId", "participationVersion", "membershipVersion", "previousMembershipExpiry", "expiresAt", "requestHash", "afterStateHash"]) assert.ok(migration.includes(`'${key}'`), key);
  for (const key of ["grantId", "previousGrantExpiry", "email", "tokenHash", "passwordHash", "invitationToken"]) assert.ok(!migration.includes(`'${key}'`), key);
  assert.match(migration, /"requestId" IS NOT NULL AND "requestId" ~/);
  assert.match(migration, /SET search_path = pg_catalog, public/);
  assert.match(migration, /public\.ruvanas_rewards_identifier_valid\(scalar\)/);
  assert.match(migration, /ELSE RETURN false/);
  assert.match(migration, /EXCEPTION WHEN OTHERS THEN RETURN false/);
});
