import { z } from "zod";
import { readShopperStripeBillingPolicy, stripeBillingReference } from "./shopper-stripe-billing-contracts.mjs";
import { readShopperAuthPolicy } from "./shopper-auth-contracts.mjs";

// Test-only paid access is independently gated. Default-off always preserves
// manual pilot access; it does not enable public signup or live payments.
export function readShopperStripeMembershipPolicy(env = {}) {
  try {
    const billing = readShopperStripeBillingPolicy(env), auth = readShopperAuthPolicy(env);
    const flag = env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED;
    if (!billing.valid || !auth.valid || ![undefined, "false", "true"].includes(flag)) return { valid: false, enabled: false };
    return { valid: true, enabled: billing.enabled && auth.enabled && flag === "true" };
  } catch { return { valid: false, enabled: false }; }
}

export const shopperStripeMembershipConfig = z.object({
  accountId: stripeBillingReference("acct"), priceId: stripeBillingReference("price"),
  productId: stripeBillingReference("prod"), currency: z.enum(["EUR", "USD", "GBP"]),
  unitAmountMinor: z.number().int().min(1).max(100_000_000)
}).strict();
export const SHOPPER_STRIPE_MEMBERSHIP_SOURCE = "STRIPE_TEST";
export const SHOPPER_STRIPE_MEMBERSHIP_EVENTS = new Set([
  "invoice.paid", "invoice.payment_failed", "invoice.payment_action_required",
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
  "customer.subscription.paused", "customer.subscription.resumed"
]);
export const SHOPPER_STRIPE_MEMBERSHIP_TERMINAL = new Set(["canceled", "unpaid", "paused", "incomplete_expired"]);
