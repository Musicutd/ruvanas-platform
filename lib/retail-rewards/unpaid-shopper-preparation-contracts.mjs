import { z } from "zod";
import { ordinaryOwnerInputSchema, authorizeOrdinaryOwnerSession } from "../ordinary-owner-provisioning.mjs";
import { readPrivatePreviewPolicy } from "../private-preview-policy.mjs";
import { SELF_SERVICE_REGISTRATION_ENABLED } from "../registration-availability.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { stripeBillingReference } from "./shopper-stripe-billing-contracts.mjs";

const id = rewardIdSchema;
const email = ordinaryOwnerInputSchema.shape.ownerEmail;
const displayName = z.string().max(80).trim().min(2)
  .refine(value => value.isWellFormed() && !/[\u0000-\u001f\u007f]/u.test(value));
const iso = z.string().datetime();
export const unpaidShopperStripeConfigSchema = z.object({
  accountId: stripeBillingReference("acct"), priceId: stripeBillingReference("price"),
  productId: stripeBillingReference("prod"), currency: z.enum(["EUR", "USD", "GBP"]),
  unitAmountMinor: z.number().int().min(1).max(100_000_000)
}).strict();
export const unpaidShopperInspectInputSchema = z.object({ organisationId: id }).strict();
export const unpaidShopperPrepareInputSchema = unpaidShopperInspectInputSchema.extend({
  email, displayName, customerId: stripeBillingReference("cus"), confirmCreate: z.literal(true)
}).strict();
export const unpaidShopperInvitationInputSchema = unpaidShopperInspectInputSchema.extend({
  shopperId: id, confirmIssue: z.literal(true)
}).strict();
export const unpaidShopperInspectionSchema = z.object({
  ok: z.literal(true), organisationId: id, mode: z.literal("PRIVATE_UNPAID_PREPARATION"),
  rewardsEnabled: z.literal(false), configurationReady: z.boolean(),
  organisation: z.object({ id, name: ordinaryOwnerInputSchema.shape.name }).strict(),
  shoppers: z.array(z.object({ shopperId: id, email, displayName,
    status: z.enum(["DISABLED", "ACTIVE", "SUSPENDED"]), accountId: stripeBillingReference("acct"),
    customerId: stripeBillingReference("cus"), invitationStatus: z.enum(["NONE", "PENDING", "EXPIRED", "REVOKED", "ACCEPTED"]),
    invitationExpiresAt: iso.nullable(), membershipPresent: z.boolean()
  }).strict()).max(100), checkedAt: iso
}).strict();
export const unpaidShopperPreparedSchema = z.object({ ok: z.literal(true), organisationId: id,
  shopper: z.object({ id, email, displayName, status: z.literal("DISABLED") }).strict(),
  binding: z.object({ id, accountId: stripeBillingReference("acct"), customerId: stripeBillingReference("cus") }).strict()
}).strict();
export const unpaidShopperInvitationResultSchema = z.object({ ok: z.literal(true), organisationId: id, shopperId: id,
  invitationToken: z.string().regex(/^[a-f0-9]{64}$/), invitationExpiresAt: iso, checkedAt: iso, checkoutOnly: z.literal(true)
}).strict().refine(value => {
  const remaining = Date.parse(value.invitationExpiresAt) - Date.parse(value.checkedAt);
  return remaining > 0 && remaining <= 30 * 60_000;
});

export function unpaidShopperPreparationIsClosed(env = {}) {
  try {
    const preview = readPrivatePreviewPolicy(env);
    return SELF_SERVICE_REGISTRATION_ENABLED === false && preview.valid && preview.enabled &&
      Object.entries(env).every(([key, value]) => !/^RUVANAS_RETAIL_REWARDS(?:_.*)?_ENABLED$/.test(key) ||
        value === undefined || value === "false");
  } catch { return false; }
}
const failures = Object.freeze({
  AUTH_REQUIRED: [401, "Your session has expired. Sign in again."],
  FORBIDDEN: [403, "Sign in with the established Super Admin account to prepare an unpaid shopper."],
  INVALID_REQUEST: [400, "Choose the test shop and confirm the unpaid shopper details."],
  PREPARATION_UNAVAILABLE: [409, "Preparation requires a verified internal test shop, private preview, Rewards off and registration closed."],
  STRIPE_PREPARATION_UNAVAILABLE: [409, "The configured Stripe sandbox and unused test customer could not be verified. No access was granted."],
  REVIEW_TOO_LARGE: [409, "This workspace needs an administrator review before preparing another shopper."],
  EMAIL_EXISTS: [409, "This email is already in use. Existing accounts and membership are preserved; use a separate unpaid test identity."],
  INVITATION_UNAVAILABLE: [409, "Only this prepared, disabled, unpaid shopper can receive a new invitation. Accepted accounts are preserved."],
  CONFLICT: [409, "The shopper or Stripe customer may already be prepared. Refresh the saved list before trying again."],
  UNAVAILABLE: [503, "Shopper preparation could not be confirmed. Refresh the saved list before trying again."]
});
export function unpaidShopperPreparationDenied(code) {
  const key = Object.hasOwn(failures, code) ? code : "UNAVAILABLE";
  const [status, error] = failures[key]; return { ok: false, status, code: key, error };
}
export function authorizeUnpaidShopperPreparationSession(session, now, env = {}) {
  if (!unpaidShopperPreparationIsClosed(env)) return unpaidShopperPreparationDenied("PREPARATION_UNAVAILABLE");
  const access = authorizeOrdinaryOwnerSession(session, now, env);
  return access.ok ? access : unpaidShopperPreparationDenied(access.code);
}
