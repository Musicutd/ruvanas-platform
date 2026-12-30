import { z } from "zod";
import { ordinaryOwnerInputSchema, authorizeOrdinaryOwnerSession } from "../ordinary-owner-provisioning.mjs";
import { isValidIanaTimezone } from "../opening-hours.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { readRewardsFeaturePolicy } from "./feature-policy.mjs";

// An internal provisional operating policy, not a price plan or audio allowance.
export const FREE_MERCHANT_SETUP_LIMITS = Object.freeze({ activeOffers: 10, locations: 1,
  staffSeats: 3, monthlyRedemptions: 1000, analyticsRetentionDays: 90,
  exportEnabled: true, brandingEnabled: false });
export const MERCHANT_PAGE_SIZE = 20;
export const merchantStatus = z.enum(["PENDING", "ACTIVE", "SUSPENDED", "CLOSED"]);
export const merchantListQuery = z.object({
  q: z.string().max(191).refine(value => value.isWellFormed() && !/[\u0000-\u001f\u007f\ufffd]/u.test(value))
    .transform(value => value.trim()).default(""),
  status: merchantStatus.optional(),
  page: z.number().int().min(1).max(100_000_000).default(1)
}).strict();
const text = (min, max) => z.string().max(max).trim().min(min)
  .refine(value => value.isWellFormed() && !/[\u0000-\u001f\u007f]/u.test(value));
export const freeMerchantCreateSchema = ordinaryOwnerInputSchema.omit({ planId: true }).extend({
  operation: z.literal("create"), locationName: text(2, 160),
  timezone: text(1, 64).refine(isValidIanaTimezone), city: text(1, 120),
  countryCode: z.string().regex(/^[A-Z]{2}$/)
}).strict();
export const freeMerchantPrepareSchema = z.object({ operation: z.literal("prepareExisting"),
  organisationId: rewardIdSchema, locationId: rewardIdSchema, confirm: z.literal(true) }).strict();
export const freeMerchantTransitionSchema = z.object({ operation: z.literal("transition"),
  organisationId: rewardIdSchema, expectedVersion: z.number().int().positive().max(2_147_483_646),
  status: z.enum(["ACTIVE", "SUSPENDED", "CLOSED"]), confirm: z.literal(true) }).strict();
export const freeMerchantDiscoveryConsentSchema = z.object({ operation: z.literal("setDiscoveryConsent"),
  organisationId: rewardIdSchema, expectedVersion: z.number().int().positive().max(2_147_483_646),
  expectedNetworkOptIn: z.boolean(), networkOptIn: z.boolean(), confirm: z.literal(true) }).strict();
export const freeMerchantSetupSchema = z.discriminatedUnion("operation", [
  freeMerchantCreateSchema, freeMerchantPrepareSchema, freeMerchantTransitionSchema, freeMerchantDiscoveryConsentSchema
]);

export function freeMerchantSetupPolicyValid(env = {}) {
  const rewards = readRewardsFeaturePolicy(env);
  return rewards.valid && [
    "RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED", "RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED",
    "RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED"
  ].every(key => [undefined, "false", "true"].includes(env[key]));
}
const errors = Object.freeze({
  AUTH_REQUIRED: [401, "Sign in with your Ruvanas Super Admin account."],
  FORBIDDEN: [403, "Only an established Super Admin can prepare free Rewards shops."],
  SETUP_UNAVAILABLE: [409, "Rewards configuration could not be verified. Ask the platform administrator to review it."],
  INVALID_REQUEST: [400, "Check the shop details and explicitly confirm this operation."],
  EMAIL_EXISTS: [409, "That email already belongs to an account or prepared shopper. No account was changed."],
  SLUG_EXISTS: [409, "An organisation with this address already exists."],
  LOCATION_UNAVAILABLE: [404, "No eligible active shop was found in that organisation."],
  OWNER_UNAVAILABLE: [409, "An ordinary Client Admin owner is required for this organisation."],
  CONFLICT: [409, "The saved state changed or already exists. Refresh before continuing."],
  LIMIT_REACHED: [409, "Existing shop activity exceeds this provisional policy. Review its limits before activation."],
  UNAVAILABLE: [503, "Merchant preparation is temporarily unavailable."]
});
export function freeMerchantSetupDenied(code) {
  const key = Object.hasOwn(errors, code) ? code : "UNAVAILABLE";
  const [status, error] = errors[key];
  return { ok: false, code: key, status, error };
}
export function authorizeFreeMerchantSetup(session, now, env = {}) {
  const identity = authorizeOrdinaryOwnerSession(session, now, env);
  if (!identity.ok) return freeMerchantSetupDenied(identity.code);
  return freeMerchantSetupPolicyValid(env) ? identity : freeMerchantSetupDenied("SETUP_UNAVAILABLE");
}
