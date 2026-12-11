import { z } from "zod";
import { rewardIdSchema, rewardGrantSchema, rewardLimitsSchema } from "./contracts.mjs";

const date = z.date().refine(value => Number.isFinite(value.getTime()));
export const rewardMerchantParticipationSchema = z.object({
  id: rewardIdSchema, organisationId: rewardIdSchema,
  status: z.enum(["PENDING", "ACTIVE", "SUSPENDED", "CLOSED"]),
  policyVersion: z.literal(1), version: z.number().int().min(1).max(2_147_483_646),
  startsAt: date, expiresAt: date.nullable(), revokedAt: date.nullable(),
  limits: rewardLimitsSchema
}).strict().refine(value => value.expiresAt === null || value.startsAt < value.expiresAt);

export const rewardMerchantParticipationSelect = Object.freeze({
  id: true, organisationId: true, status: true, policyVersion: true, version: true,
  startsAt: true, expiresAt: true, revokedAt: true,
  activeOffers: true, locations: true, staffSeats: true, monthlyRedemptions: true,
  analyticsRetentionDays: true, exportEnabled: true, brandingEnabled: true
});

const rowSchema = z.object({ ...rewardMerchantParticipationSchema.shape,
  ...rewardLimitsSchema.shape }).omit({ limits: true }).strict();

export function projectRewardsMerchantParticipation(value) {
  const parsed = rowSchema.safeParse(value);
  if (!parsed.success) return null;
  const { activeOffers, locations, staffSeats, monthlyRedemptions,
    analyticsRetentionDays, exportEnabled, brandingEnabled, ...record } = parsed.data;
  const projection = rewardMerchantParticipationSchema.safeParse({ ...record, limits: {
    activeOffers, locations, staffSeats, monthlyRedemptions,
    analyticsRetentionDays, exportEnabled, brandingEnabled
  } });
  return projection.success ? projection.data : null;
}

/** Private identity for fresh server projections, never client-supplied access.
 * Presence is authoritative even when invalid or inactive: no legacy fallback.
 */
export function rewardsMerchantAuthority(context, state) {
  const organisation = context?.membership?.organisation;
  const organisationId = organisation?.id;
  if (!rewardIdSchema.safeParse(organisationId).success ||
      (context.membership.organisationId != null && context.membership.organisationId !== organisationId)) return null;
  if (state?.participation != null) {
    const parsed = rewardMerchantParticipationSchema.safeParse(state.participation);
    if (!parsed.success || parsed.data.organisationId !== organisationId) return null;
    const row = parsed.data;
    return Object.freeze({ kind: "FREE_MERCHANT", id: row.id, version: row.version,
      subscriptionId: null, expiresAt: row.expiresAt });
  }
  const grant = rewardGrantSchema.safeParse(state?.grant);
  const subscription = organisation.subscription;
  if (!grant.success || grant.data.organisationId !== organisationId ||
      subscription?.organisationId !== organisationId || subscription.id !== grant.data.subscriptionId) return null;
  return Object.freeze({ kind: "RETAIL_SUBSCRIPTION", id: grant.data.id, version: null,
    subscriptionId: subscription.id, expiresAt: grant.data.expiresAt });
}

export function sameRewardsMerchantAuthority(a, b) {
  return a != null && b != null && a.kind === b.kind && a.id === b.id &&
    a.version === b.version && a.subscriptionId === b.subscriptionId &&
    (a.expiresAt?.getTime() ?? null) === (b.expiresAt?.getTime() ?? null);
}

export function rewardsMerchantDeadline(state) {
  if (state?.participation != null) {
    const parsed = rewardMerchantParticipationSchema.safeParse(state.participation);
    return parsed.success ? parsed.data.expiresAt : new Date(0);
  }
  const parsed = rewardGrantSchema.safeParse(state?.grant);
  return parsed.success ? parsed.data.expiresAt : new Date(0);
}

/** Caller first locks RewardProgram FOR UPDATE, then holds all identity/staff
 * locks and repeats its guard. Participation transitions take the same program
 * lock, including the first insert, so a legacy absence cannot race an override.
 */
export async function lockRewardsMerchantAuthority(tx, { organisationId, authority }) {
  if (!rewardIdSchema.safeParse(organisationId).success || !authority ||
      !rewardIdSchema.safeParse(authority.id).success) return false;
  if (authority.kind === "FREE_MERCHANT" && authority.subscriptionId === null &&
      Number.isInteger(authority.version) && authority.version > 0) {
    const rows = await tx.$queryRaw`SELECT "id", "version" FROM "RewardMerchantParticipation"
      WHERE "organisationId" = ${organisationId} AND "id" = ${authority.id}
      AND "version" = ${authority.version} FOR SHARE`;
    return Array.isArray(rows) && rows.length === 1 && rows[0].id === authority.id && rows[0].version === authority.version;
  }
  if (authority.kind !== "RETAIL_SUBSCRIPTION" || authority.version !== null ||
      !rewardIdSchema.safeParse(authority.subscriptionId).success) return false;
  const rows = await tx.$queryRaw`SELECT g."id" FROM "RewardEntitlementGrant" g
    JOIN "Subscription" sub ON sub."id" = g."subscriptionId" AND sub."organisationId" = g."organisationId"
    JOIN "Plan" p ON p."id" = sub."planId"
    WHERE g."organisationId" = ${organisationId} AND g."id" = ${authority.id}
      AND sub."id" = ${authority.subscriptionId} FOR SHARE OF g, sub, p`;
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0].id !== authority.id) return false;
  await tx.$queryRaw`SELECT "id" FROM "BillingContract" WHERE "subscriptionId" = ${authority.subscriptionId} FOR SHARE`;
  return true;
}
