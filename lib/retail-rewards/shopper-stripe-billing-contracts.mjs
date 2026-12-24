import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { readShopperPaymentLedgerPolicy } from "./shopper-payment-ledger-contracts.mjs";

// Sandbox integration only. Neither this switch nor a Checkout result grants
// membership, enables public registration, or turns on live Stripe payments.
export function readShopperStripeBillingPolicy(env = {}) {
  try {
    const parent = readShopperPaymentLedgerPolicy(env);
    const flag = env.RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED;
    if (!parent.valid || ![undefined, "false", "true"].includes(flag)) return { valid: false, enabled: false };
    return { valid: true, enabled: parent.enabled && flag === "true" };
  } catch { return { valid: false, enabled: false }; }
}

export const stripeBillingReference = prefix => z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9]{1,160}$`));
export const stripeCustomerBindingInput = z.object({ shopperId: rewardIdSchema,
  customerId: stripeBillingReference("cus") }).strict();
// The original single-price request has neither field. With choices, both
// the selected interval and the revision shown to this shopper are required.
export const stripeCatalogVersion = z.string().regex(/^[0-9a-f]{64}$/);
export const stripeCheckoutInput = z.object({ requestKey: z.string().uuid(),
  interval: z.enum(["month", "year"]).optional(), catalogVersion: stripeCatalogVersion.optional() })
  .strict().refine(v => (v.interval === undefined) === (v.catalogVersion === undefined));
export const stripeCheckoutStatusInput = z.object({ attemptId: rewardIdSchema }).strict();
export const STRIPE_CHECKOUT_ATTEMPT_MS = 60 * 60 * 1000;
export const STRIPE_BILLING_WEBHOOK_PATH = "/api/rewards/billing/stripe/webhook";
export const STRIPE_BILLING_CHECKOUT_PATH = "/api/rewards/billing/stripe/checkout";
export const STRIPE_BILLING_STATUS_PATH = "/api/rewards/billing/stripe/status";
export const STRIPE_BILLING_OVERVIEW_PATH = "/api/rewards/billing/stripe/overview";
export const STRIPE_BILLING_SHOPPER_PAGE = "/rewards/subscription";

// Middleware may exempt only this exact server-to-server POST from browser
// cookies/Origin. The handler still authenticates the unchanged body signature.
export function stripeBillingWebhookRequest(path, method, hasServerAction, env = {}) {
  return readShopperStripeBillingPolicy(env).enabled && path === STRIPE_BILLING_WEBHOOK_PATH &&
    method === "POST" && hasServerAction === false;
}
