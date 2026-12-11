import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { readRewardsFeaturePolicy } from "./feature-policy.mjs";
import { readPrivatePreviewPolicy } from "../private-preview-policy.mjs";
import { authorizeOrdinaryOwnerSession } from "../ordinary-owner-provisioning.mjs";
import { SELF_SERVICE_REGISTRATION_ENABLED } from "../registration-availability.mjs";

const organisation = z.object({ organisationId: rewardIdSchema }).strict();
const iso = z.iso.datetime().refine(value => new Date(value).toISOString() === value);
const review = organisation.extend({ shopperId: rewardIdSchema, expiresAt: iso }).strict();
export const freeShopperRenewalSchemas = Object.freeze({ snapshot: organisation, review,
  renew: review.extend({ expectedState: z.string().regex(/^[a-f0-9]{64}$/),
    requestId: z.uuid().refine(value => value === value.toLowerCase()), confirm: z.literal(true) }).strict() });
export const freeShopperRenewalPostSchema = z.discriminatedUnion("operation", [
  review.extend({ operation: z.literal("review") }).strict(),
  freeShopperRenewalSchemas.renew.extend({ operation: z.literal("renew") }).strict()
]);
const ids = z.array(rewardIdSchema).min(1).max(10).refine(value => new Set(value).size === value.length);
const OFF = Object.freeze({ available: false, organisationIds: Object.freeze([]) });
/** Closed private preparation only. Reads the existing exact test allowlist,
 * without pretending that the enabled pilot bridge or global Rewards is on. */
export function readFreeShopperRenewalPolicy(env = {}) {
  try {
    const rewards = readRewardsFeaturePolicy(env), preview = readPrivatePreviewPolicy(env);
    if (!rewards.valid || rewards.enabled || !preview.valid || !preview.enabled || SELF_SERVICE_REGISTRATION_ENABLED ||
      ![undefined, "false"].includes(env.RUVANAS_PUBLIC_REGISTRATION_ENABLED) ||
      Object.entries(env).some(([key, value]) => key.startsWith("RUVANAS_RETAIL_REWARDS_") && key.endsWith("_ENABLED") && value !== undefined && value !== "false")) return OFF;
    const raw = env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS;
    if (typeof raw !== "string" || raw.length > 2048) return OFF;
    const parsed = ids.safeParse(JSON.parse(raw));
    return parsed.success ? Object.freeze({ available: true, organisationIds: Object.freeze([...parsed.data].sort()) }) : OFF;
  } catch { return OFF; }
}
const errors = Object.freeze({
  AUTH_REQUIRED: [401, "Sign in with your Ruvanas Super Admin account."],
  FORBIDDEN: [403, "This test shop or operation is not available to your account."],
  FEATURE_DISABLED: [409, "This preparation requires closed Rewards and payment settings and an allowed private test shop."],
  INVALID_REQUEST: [400, "Choose an existing shopper, review a deadline within two hours and confirm the reviewed change."],
  NOT_ENTITLED: [409, "Current free shop participation is required. No Retail trial will be renewed."],
  INVITATION_UNAVAILABLE: [409, "This shopper cannot be renewed safely. Check their accepted account, manual membership and expired sessions."],
  CONFLICT: [409, "The reviewed state changed or this request conflicts with a previous renewal. Refresh and review again."],
  REVIEW_TOO_LARGE: [409, "This test shop exceeds the supported review size."],
  UNAVAILABLE: [503, "Shopper renewal is temporarily unavailable. No unverified outcome is shown."]
});
export function freeShopperRenewalDenied(code) {
  const key = code === "UNAUTHENTICATED" ? "AUTH_REQUIRED" : Object.hasOwn(errors, code) ? code : "UNAVAILABLE";
  const [status, error] = errors[key]; return { ok: false, code: key, status, error };
}
export function requireFreeShopperRenewalPolicy(env, organisationId, abort) {
  const policy = readFreeShopperRenewalPolicy(env);
  if (!policy.available) abort("FEATURE_DISABLED");
  if (!rewardIdSchema.safeParse(organisationId).success || !policy.organisationIds.includes(organisationId)) abort("FORBIDDEN");
}
export function authorizeFreeShopperRenewalSession(session, now, env, organisationId) {
  const access = authorizeOrdinaryOwnerSession(session, now, env);
  if (!access.ok) return freeShopperRenewalDenied(access.code);
  const policy = readFreeShopperRenewalPolicy(env);
  if (!policy.available) return freeShopperRenewalDenied("FEATURE_DISABLED");
  if (!policy.organisationIds.includes(organisationId)) return freeShopperRenewalDenied("FORBIDDEN");
  return access;
}
