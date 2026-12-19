import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { readCheckoutPolicy, checkoutAllowsSales, checkoutIdempotencySchema, walletQuerySchema } from "./checkout-contracts.mjs";
import { REVERSAL_REASONS } from "./receipt-contracts.mjs";
export { REVERSAL_REASONS, REVERSAL_WINDOW_MS } from "./receipt-contracts.mjs";

const OFF = Object.freeze({ enabled: false, valid: false });
export function readReversalPolicy(env = {}) {
  try {
    const parent = readCheckoutPolicy(env), flag = env?.RUVANAS_RETAIL_REWARDS_REVERSALS_ENABLED;
    if (!parent.valid || ![undefined, "false", "true"].includes(flag)) return OFF;
    return Object.freeze({ enabled: checkoutAllowsSales(parent) && flag === "true", valid: true });
  } catch { return OFF; }
}
export const reversalQuerySchema = walletQuerySchema;
export const reversalInspectSchema = z.object({ redemptionId: rewardIdSchema, locationId: rewardIdSchema }).strict();
export const reversalRequestSchema = reversalInspectSchema.extend({ reason: z.enum(REVERSAL_REASONS),
  idempotencyKey: checkoutIdempotencySchema, correctionConfirmed: z.literal(true) }).strict();
