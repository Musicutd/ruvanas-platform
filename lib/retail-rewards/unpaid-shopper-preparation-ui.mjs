import { z } from "zod";
import { rewardIdSchema as id } from "./contracts.mjs";

const iso = z.string().datetime();
const account = z.string().regex(/^acct_[A-Za-z0-9]{1,160}$/);
const customer = z.string().regex(/^cus_[A-Za-z0-9]{1,160}$/);
const email = z.string().email().max(254);
const savedName = z.string().max(80).trim().min(1).regex(/^[^\u0000-\u001f\u007f\ud800-\udfff]+$/u);
const name = z.string().min(2).max(80);
const row = z.object({ shopperId: id, email, displayName: savedName, status: z.enum(["DISABLED", "ACTIVE", "SUSPENDED"]),
  accountId: account, customerId: customer, invitationStatus: z.enum(["NONE", "PENDING", "EXPIRED", "REVOKED", "ACCEPTED"]),
  invitationExpiresAt: iso.nullable(), membershipPresent: z.boolean() }).strict();
const inspection = z.object({ ok: z.literal(true), organisationId: id, mode: z.literal("PRIVATE_UNPAID_PREPARATION"), rewardsEnabled: z.literal(false),
  configurationReady: z.boolean(), freeMerchant: z.literal(true).optional(),
  organisation: z.object({ id, name: z.string().min(1).max(500) }).strict(),
  shoppers: z.array(row).max(100), checkedAt: iso }).strict().refine(value =>
  new Set(value.shoppers.map(item => item.shopperId)).size === value.shoppers.length &&
  new Set(value.shoppers.map(item => item.email)).size === value.shoppers.length &&
  new Set(value.shoppers.map(item => item.customerId)).size === value.shoppers.length);
const prepared = z.object({ ok: z.literal(true), organisationId: id, shopper: z.object({ id, email, displayName: name, status: z.literal("DISABLED") }).strict(),
  binding: z.object({ id, accountId: account, customerId: customer }).strict() }).strict();
const invitation = z.object({ ok: z.literal(true), organisationId: id, shopperId: id, invitationToken: z.string().regex(/^[a-f0-9]{64}$/),
  invitationExpiresAt: iso, checkedAt: iso, checkoutOnly: z.literal(true) }).strict().refine(value => {
    const remaining = Date.parse(value.invitationExpiresAt) - Date.parse(value.checkedAt);
    return remaining > 0 && remaining <= 30 * 60_000;
  });
export function safeUnpaidShopperInspection(value, organisationId) {
  const parsed = inspection.safeParse(value); return parsed.success && parsed.data.organisationId === organisationId && parsed.data.organisation.id === organisationId ? parsed.data : null;
}
export function safeUnpaidShopperPrepared(value, input) {
  const parsed = prepared.safeParse(value);
  return parsed.success && parsed.data.organisationId === input.organisationId && parsed.data.shopper.email === input.email && parsed.data.shopper.displayName === input.displayName &&
    parsed.data.binding.customerId === input.customerId ? parsed.data : null;
}
export function safeUnpaidShopperInvitation(value, shopperId, organisationId) {
  const parsed = invitation.safeParse(value); return parsed.success && parsed.data.organisationId === organisationId && parsed.data.shopperId === shopperId ? parsed.data : null;
}
export function unpaidShopperPreparationMessage(code) {
  const messages = {
    AUTH_REQUIRED: "Your Super Admin session has ended. Sign in again and refresh the saved applicants.",
    FORBIDDEN: "This action requires your established Super Admin session.",
    INVALID_REQUEST: "Check the applicant details, sandbox customer and confirmation.",
    PREPARATION_UNAVAILABLE: "Preparation requires the approved private test shop, Rewards off and registration closed.",
    CONFIGURATION_UNAVAILABLE: "Configure the Stripe sandbox settings before preparing an applicant. Rewards must remain off.",
    STRIPE_PREPARATION_UNAVAILABLE: "The configured Stripe sandbox and unused test customer could not be verified. No access was granted.",
    PROVIDER_UNAVAILABLE: "The sandbox customer could not be verified. No applicant or binding was saved.",
    REVIEW_TOO_LARGE: "This test shop has reached the supported preparation size.",
    EMAIL_EXISTS: "This email is already in use or reserved. Existing accounts cannot be converted here.",
    CONFLICT: "The saved state may have changed. Refresh the applicants before trying again.",
    INVITATION_UNAVAILABLE: "This applicant cannot receive a new invitation. Refresh the saved state; accepted accounts are not reset here.",
    RATE_LIMITED: "Please wait a moment before trying again.",
    UNAVAILABLE: "The saved result could not be confirmed. Refresh the applicants before trying again."
  };
  return Object.hasOwn(messages, code) ? messages[code] : messages.UNAVAILABLE;
}
