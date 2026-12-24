import { z } from "zod";
import { stripeBillingReference } from "./shopper-stripe-billing-contracts.mjs";

const price = z.object({
  priceId: stripeBillingReference("price"),
  unitAmountMinor: z.number().int().min(1).max(100_000_000)
}).strict();
const product = price.extend({
  accountId: stripeBillingReference("acct"),
  productId: stripeBillingReference("prod"),
  currency: z.enum(["EUR", "USD", "GBP"])
});

// The old single price is always monthly. Annual billing is opt-in and shares
// the same shopper product, sandbox account and currency. No inferred prices.
export const shopperStripePlanConfig = product.extend({
  interval: z.enum(["month", "year"]).default("month")
});
export const shopperStripeCatalogConfig = product.extend({ yearly: price.optional() })
  .refine(c => !c.yearly || (c.currency === "EUR" && c.priceId !== c.yearly.priceId));

export function sameStripeCatalog(a, b) {
  const left = shopperStripeCatalogConfig.safeParse(a), right = shopperStripeCatalogConfig.safeParse(b);
  return left.success && right.success && JSON.stringify(left.data) === JSON.stringify(right.data);
}

// Preserve existing monthly settings with zero-padded digits. The amount
// schema still rejects zero, out-of-range values and non-integers.
const minor = value => typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
export function readShopperStripeCatalog(env = {}) {
  const yearlyId = env.RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID;
  const yearlyAmount = env.RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR;
  const parsed = shopperStripeCatalogConfig.safeParse({
    accountId: env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID,
    productId: env.RUVANAS_REWARDS_STRIPE_TEST_PRODUCT_ID,
    currency: env.RUVANAS_REWARDS_STRIPE_TEST_CURRENCY,
    priceId: env.RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID,
    unitAmountMinor: minor(env.RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR),
    ...(yearlyId === undefined && yearlyAmount === undefined ? {} :
      { yearly: { priceId: yearlyId, unitAmountMinor: yearlyAmount?.[0] === "0" ? NaN : minor(yearlyAmount) } })
  });
  if (!parsed.success) return null;
  if (parsed.data.yearly) Object.freeze(parsed.data.yearly);
  return Object.freeze(parsed.data);
}

// Callers supply a validated catalog. A saved price ID already identifies an
// immutable Stripe recurring price. Check all saved terms on every reuse.
export function stripePlans({ yearly, ...monthly }) {
  const plans = [{ ...monthly, interval: "month" }];
  if (yearly) plans.push({ ...monthly, ...yearly, interval: "year" });
  return plans;
}

export function stripePlanForAttempt(catalog, attempt) {
  return stripePlans(catalog).find(p => p.priceId === attempt?.priceId &&
    p.productId === attempt.productId && p.currency === attempt.currency &&
    p.unitAmountMinor === attempt.unitAmountMinor) ?? null;
}
