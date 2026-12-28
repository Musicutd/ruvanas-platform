import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { offerTermsSchema } from "./offer-contracts.mjs";
import { isOfferWeekday } from "./offer-weekdays.mjs";

// Shared by the HTTP projections and the two staff screens. Keep server
// policies and the rest of the shopper checkout contract out of this module.
export const REVERSAL_REASONS = Object.freeze(["WRONG_COUPON", "PURCHASE_CANCELLED", "DUPLICATE_CHECKOUT"]);
export const REVERSAL_WINDOW_MS = 24 * 60 * 60 * 1000;
const date = z.iso.datetime({ offset: false }).refine(value => Number.isFinite(Date.parse(value)));
const name = z.string().min(1).max(140);
const amount = z.number().int().min(0).max(100_000_000);
const terms = z.object(Object.fromEntries(Object.entries(offerTermsSchema.shape).filter(([key]) => key !== "locationIds"))).strict()
  .refine(value => offerTermsSchema.safeParse({ ...value, locationIds: ["public-projection-validation"] }).success);
export const checkoutReviewSchema = z.object({
  shopName: name, offerTitle: name, revision: z.number().int().positive(), terms, claimExpiresAt: date, tokenExpiresAt: date
}).strict();

export const checkoutReceiptSchema = z.object({
  id: rewardIdSchema, redeemedAt: date, shopName: name, offerTitle: name, revision: z.number().int().positive(),
  currency: z.enum(["EUR", "USD", "GBP", "CAD"]), eligibleSpendMinor: amount, discountMinor: amount.nullable(),
  reversal: z.object({ id: rewardIdSchema, reversedAt: date, reason: z.enum(REVERSAL_REASONS) }).strict().nullable()
}).strict().refine(value => (value.discountMinor === null || value.discountMinor <= value.eligibleSpendMinor) &&
  (value.reversal === null || (Date.parse(value.reversal.reversedAt) >= Date.parse(value.redeemedAt) &&
    Date.parse(value.reversal.reversedAt) < Date.parse(value.redeemedAt) + REVERSAL_WINDOW_MS)));

export const redemptionResultSchema = z.object({ ok: z.literal(true), receipt: checkoutReceiptSchema }).strict();

export function couponDiscountMinor(terms, eligibleSpendMinor) {
  if (terms.type === "PERCENT_OFF") return Math.floor(eligibleSpendMinor * terms.percentBps / 10000);
  if (terms.type === "FIXED_AMOUNT") return Math.min(eligibleSpendMinor, terms.amountMinor);
  return null;
}

// A response can be lost or incomplete after a successful commit. Only
// release the pending retry key when the receipt matches the reviewed sale.
export function confirmedRedemption(result, review, eligibleSpendMinor) {
  const parsed = redemptionResultSchema.safeParse(result);
  if (!parsed.success) return null;
  const { receipt } = parsed.data;
  // Compare server times. A valid retry may arrive well after the code expired.
  const recorded = Date.parse(receipt.redeemedAt);
  return recorded >= Date.parse(review.terms.startsAt) && recorded < Date.parse(review.terms.endsAt) &&
    isOfferWeekday(review.terms, new Date(recorded)) &&
    recorded < Date.parse(review.tokenExpiresAt) && recorded < Date.parse(review.claimExpiresAt) &&
    receipt.shopName === review.shopName && receipt.offerTitle === review.offerTitle &&
    receipt.revision === review.revision && receipt.currency === review.terms.currency &&
    receipt.eligibleSpendMinor === eligibleSpendMinor &&
    receipt.discountMinor === couponDiscountMinor(review.terms, eligibleSpendMinor) ? receipt : null;
}
