import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { canonicalEmailSchema } from "./shopper-auth-contracts.mjs";

const iso = z.iso.datetime().refine(value => new Date(value).toISOString() === value);
const version = z.number().int().positive().max(2_147_483_646);
const name = z.string().min(1).max(500).refine(value => value.isWellFormed() && !/[\u0000-\u001f\u007f]/u.test(value));
const status = z.enum(["DISABLED", "ACTIVE", "SUSPENDED"]);
export const freeShopperRenewalSnapshotSchema = z.object({
  ok: z.literal(true), organisation: z.object({ id: rewardIdSchema, name }).strict(),
  participation: z.object({ id: rewardIdSchema, status: z.literal("ACTIVE"), version, expiresAt: iso.nullable() }).strict(),
  shoppers: z.array(z.object({ shopperId: rewardIdSchema, email: canonicalEmailSchema, displayName: name.max(80),
    membershipStatus: status.nullable(), membershipSource: z.string().min(1).max(32).regex(/^[A-Z_]+$/).nullable(),
    membershipExpiresAt: iso.nullable(), accepted: z.boolean(), eligible: z.boolean() }).strict()).max(100),
  rewardsEnabled: z.literal(false), webhookEnabled: z.literal(false), endToEndTest: z.literal("NOT_VERIFIED")
}).strict().refine(value => new Set(value.shoppers.map(row => row.shopperId)).size === value.shoppers.length);
export const freeShopperRenewalReviewSchema = z.object({ ok: z.literal(true), organisationId: rewardIdSchema,
  shopperId: rewardIdSchema, email: canonicalEmailSchema, displayName: name.max(80), programId: rewardIdSchema,
  participation: z.object({ id: rewardIdSchema, version, expiresAt: iso.nullable() }).strict(),
  membership: z.object({ id: rewardIdSchema, expiresAt: iso, version }).strict(),
  invitation: z.object({ id: rewardIdSchema, status: z.literal("ACCEPTED") }).strict(),
  expiresAt: iso, expectedState: z.string().regex(/^[a-f0-9]{64}$/), checkedAt: iso
}).strict().refine(value => Date.parse(value.membership.expiresAt) <= Date.parse(value.checkedAt) &&
  Date.parse(value.expiresAt) > Date.parse(value.checkedAt) && Date.parse(value.expiresAt) - Date.parse(value.checkedAt) <= 7_200_000 &&
  (value.participation.expiresAt === null || Date.parse(value.expiresAt) <= Date.parse(value.participation.expiresAt)));
export const freeShopperRenewalResultSchema = z.object({ ok: z.literal(true), shopperId: rewardIdSchema, programId: rewardIdSchema,
  participationId: rewardIdSchema, participationVersion: version, membershipId: rewardIdSchema,
  membershipVersion: z.number().int().min(2).max(2_147_483_647), expiresAt: iso, requestId: z.uuid().refine(value => value === value.toLowerCase()) }).strict();
export const freeShopperRenewalResultSchemas = Object.freeze({ snapshot: freeShopperRenewalSnapshotSchema,
  review: freeShopperRenewalReviewSchema, renew: freeShopperRenewalResultSchema });
