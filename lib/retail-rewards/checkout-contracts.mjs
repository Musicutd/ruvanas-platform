import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { readShopperFeaturePolicy, publicSlugSchema } from "./shopper-contracts.mjs";
import { readPilotPreviewPolicy } from "./pilot-preview-policy.mjs";
import { SELF_SERVICE_REGISTRATION_ENABLED } from "../registration-availability.mjs";

const OFF = Object.freeze({ enabled: false, valid: false });
export function readCheckoutPolicy(env = {}) {
  try {
    const parent = readShopperFeaturePolicy(env);
    const flag = env?.RUVANAS_RETAIL_REWARDS_CHECKOUT_ENABLED;
    const test = env.RUVANAS_RETAIL_REWARDS_QR_TEST_ONLY_ENABLED;
    const review = env.RUVANAS_RETAIL_REWARDS_CHECKOUT_REVIEW_ONLY_ENABLED;
    if (!parent.valid || ![flag, test, review].every(v => [undefined, "false", "true"].includes(v))) return OFF;
    const enabled = parent.enabled && flag === "true";
    if (test !== "true" && review !== "true") return Object.freeze({ enabled, valid: true });
    // A bad rehearsal configuration must never silently select normal checkout.
    // Pilot preview also enforces the fixed, expiring private window.
    const pilot = readPilotPreviewPolicy(env);
    if (!enabled || !pilot.enabled || pilot.organisationIds.length !== 1 ||
        env.RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED === "true") return OFF;
    if (review === "true") {
      if (test === "true" || SELF_SERVICE_REGISTRATION_ENABLED ||
          ![env.RUVANAS_PUBLIC_REGISTRATION_ENABLED, env.RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED,
            env.RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED]
            .every(value => value === undefined || value === "false")) return OFF;
      return Object.freeze({ enabled: true, valid: true, reviewOnly: true });
    }
    return Object.freeze({ enabled: true, valid: true, qrTestOnly: true });
  } catch { return OFF; }
}

export function checkoutAllowsSales(policy) {
  return policy.enabled && !policy.qrTestOnly && !policy.reviewOnly;
}

export function sameCheckoutMode(initial, current) {
  return initial.enabled && current.enabled && initial.qrTestOnly === current.qrTestOnly && initial.reviewOnly === current.reviewOnly;
}

export const checkoutTokenSchema = z.string().regex(/^[a-f0-9]{64}$/);
// Private shopper test only. The version is never a scannable checkout code.
export const qrTestVersionSchema = z.string().regex(/^[a-f0-9]{64}\.[a-f0-9]{64}$/);
export const checkoutIdempotencySchema = z.uuid().transform(value => value.toLowerCase());
export const createClaimSchema = z.object({
  shopSlug: publicSlugSchema, offerSlug: publicSlugSchema,
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  idempotencyKey: checkoutIdempotencySchema
}).strict();
export const walletQuerySchema = z.object({ page: z.number().int().min(1).max(1000).optional() }).strict();
export const staffValidateSchema = z.object({ token: checkoutTokenSchema, locationId: rewardIdSchema }).strict();
export const staffRedeemSchema = staffValidateSchema.extend({
  idempotencyKey: checkoutIdempotencySchema,
  eligibleSpendMinor: z.number().int().min(0).max(100_000_000),
  currency: z.enum(["EUR", "USD", "GBP", "CAD"]), termsConfirmed: z.literal(true)
}).strict();
