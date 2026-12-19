import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { publicSlugSchema } from "./shopper-contracts.mjs";
import { offerTermsSchema } from "./offer-contracts.mjs";
import { checkoutTokenSchema, qrTestVersionSchema } from "./checkout-contracts.mjs";

const date = z.iso.datetime({ offset: false }).refine(value => Number.isFinite(Date.parse(value)));
const name = z.string().min(1).max(140);
const revision = z.number().int().positive();
const terms = z.object(Object.fromEntries(Object.entries(offerTermsSchema.shape).filter(([key]) => key !== "locationIds"))).strict()
  .refine(value => offerTermsSchema.safeParse({ ...value, locationIds: ["public-projection-validation"] }).success);
export const checkoutReceiptSchema = z.object({ id: rewardIdSchema, redeemedAt: date, shopName: name, offerTitle: name, revision,
  currency: z.enum(["EUR", "USD", "GBP", "CAD"]), eligibleSpendMinor: z.number().int().min(0).max(100_000_000),
  discountMinor: z.number().int().min(0).max(100_000_000).nullable(),
  reversal: z.object({ id: rewardIdSchema, reversedAt: date, reason: z.enum(["WRONG_COUPON", "PURCHASE_CANCELLED", "DUPLICATE_CHECKOUT"]) }).strict().nullable() }).strict()
  .refine(value => (value.discountMinor === null || value.discountMinor <= value.eligibleSpendMinor) &&
    (value.reversal === null || Date.parse(value.reversal.reversedAt) >= Date.parse(value.redeemedAt)));
const receipt = checkoutReceiptSchema;
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const usage = z.object({ used: count, limit: count.positive(), remaining: count, asOf: date }).strict()
  .refine(value => value.remaining === Math.max(0, value.limit - value.used));
const claim = z.object({ id: rewardIdSchema, status: z.enum(["READY", "EXPIRED", "REDEEMED", "REVERSED", "UNAVAILABLE"]),
  shop: z.object({ slug: publicSlugSchema, name }).strict(), revision, terms, createdAt: date, expiresAt: date,
  receipt: receipt.nullable(), usage }).strict().refine(value => {
    if (value.usage.limit !== value.terms.perShopperLimit) return false;
    if (value.status === "REVERSED") return !!value.receipt?.reversal;
    if (value.status === "REDEEMED") return !!value.receipt && value.receipt.reversal === null;
    return value.receipt === null;
  });
const page = z.number().int().min(1).max(1000);
const OK = { ok: z.literal(true) };
const schemas = {
  claim: z.object({ ...OK, claim }).strict(),
  wallet: z.object({ ...OK, claims: z.array(claim).max(25), page, hasMore: z.boolean() }).strict(),
  credential: z.object({ ...OK, claim: claim.refine(value => value.status === "READY" && value.receipt === null), token: checkoutTokenSchema, tokenExpiresAt: date }).strict(),
  staffLocations: z.object({ ...OK, locations: z.array(z.object({ id: rewardIdSchema, name: z.string().min(1).max(191) }).strict()).max(25), page, hasMore: z.boolean() }).strict(),
  validate: z.object({ ...OK, review: z.object({ shopName: name, offerTitle: name, revision, terms,
    claimExpiresAt: date, tokenExpiresAt: date }).strict() }).strict(),
  redeem: z.object({ ...OK, receipt }).strict()
};
// Only the cashier in a validation-only window can compare two scans. Never
// return the underlying claim, shopper, session, or token hash.
const opaqueTag = z.string().regex(/^[a-f0-9]{64}$/);
const testCredential = schemas.credential.extend({ qrVersion: qrTestVersionSchema });
const testMiss = z.object({ scanId: opaqueTag, missingAt: date }).strict();
export function safeQrTestMiss(value) {
  const parsed = testMiss.safeParse(value);
  return parsed.success ? parsed.data : null;
}
const testValidation = schemas.validate.extend({
  review: schemas.validate.shape.review.extend({
    qrTest: z.object({ pairId: opaqueTag, scanId: opaqueTag, nextScanId: opaqueTag, issuedAt: date, checkedAt: date }).strict()
  })
});
export function safeCheckoutResult(operation, value, qrTestOnly = false, reviewOnly = false) {
  if ((qrTestOnly || reviewOnly) && operation === "redeem") return null;
  const schema = qrTestOnly && operation === "validate" ? testValidation
    : qrTestOnly && operation === "credential" ? testCredential : schemas[operation];
  const parsed = schema?.safeParse(value);
  return parsed?.success ? parsed.data : null;
}
