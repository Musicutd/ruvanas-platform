import { cookies, headers } from "next/headers";
import { SHOPPER_COOKIE } from "./shopper-access.mjs";
import { readShopperStripeBillingPolicy, STRIPE_BILLING_OVERVIEW_PATH } from "./shopper-stripe-billing-contracts.mjs";
import { createShopperStripeBillingHttp } from "./shopper-stripe-billing-http.mjs";
import { rewardsDenied } from "./errors.mjs";
import { readShopperStripeMembershipPolicy } from "./shopper-stripe-membership-contracts.mjs";

async function context() {
  const { prisma } = await import("@/lib/prisma");
  const { createShopperCheckoutAccess } = await import("./shopper-checkout-admission.mjs");
  const token = (await cookies()).get(SHOPPER_COOKIE)?.value;
  return { db: prisma, access: createShopperCheckoutAccess({ db: prisma, env: process.env, shopperToken: token }) };
}

async function loadService({ operation } = {}) {
  if (!readShopperStripeBillingPolicy(process.env).enabled) throw new Error("Billing is unavailable.");
  const { createShopperStripeBillingService } = await import("./shopper-stripe-billing-service.mjs");
  const { createShopperStripeCheckoutProvider } = await import("./shopper-stripe-checkout-provider.mjs");
  const { prisma } = await import("@/lib/prisma");
  const env = process.env;
  const config = {
    accountId: env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID,
    priceId: env.RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID,
    productId: env.RUVANAS_REWARDS_STRIPE_TEST_PRODUCT_ID,
    currency: env.RUVANAS_REWARDS_STRIPE_TEST_CURRENCY,
    unitAmountMinor: /^\d+$/.test(env.RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR || "") ? Number(env.RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR) : NaN
  };
  const base = new URL(env.APP_BASE_URL);
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/" ||
    (base.protocol !== "https:" && !(env.NODE_ENV !== "production" && base.protocol === "http:" && base.hostname === "127.0.0.1"))) {
    throw new Error("Billing is unavailable.");
  }
  if (env.RUVANAS_PUBLIC_URL && new URL(env.RUVANAS_PUBLIC_URL).origin !== base.origin) {
    throw new Error("Billing is unavailable.");
  }
  const provider = createShopperStripeCheckoutProvider({ env, ...config,
    apiKey: env.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY,
    successUrl: new URL("/rewards/subscription?billing=return", base).href,
    cancelUrl: new URL("/rewards/subscription?billing=cancel", base).href });
  // Webhooks authenticate their signed body, never a business/shopper cookie.
  const access = operation === "webhook" ? null : (await context()).access;
  let membershipService;
  if (operation === "webhook" && readShopperStripeMembershipPolicy(env).enabled) {
    const { createShopperStripeMembershipProvider } = await import("./shopper-stripe-membership-provider.mjs");
    const { createShopperStripeMembershipService } = await import("./shopper-stripe-membership-service.mjs");
    membershipService = createShopperStripeMembershipService({ db: prisma, env, config,
      provider: createShopperStripeMembershipProvider({ env, config, apiKey: env.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY }) });
  }
  return createShopperStripeBillingService({ db: prisma, env, config, provider, membershipService, loadShopper: access?.loadShopper });
}

export const shopperStripeBillingHttp = createShopperStripeBillingHttp({ env: process.env,
  authorize: async () => readShopperStripeBillingPolicy(process.env).enabled ? (await context()).access.loadShopper() : rewardsDenied("FEATURE_DISABLED"),
  loadService,
  rateLimit: async ({ request, operation, access }) => {
    const { consumeRateLimit, createRateLimitKey } = await import("@/lib/rate-limit");
    return consumeRateLimit({ key: createRateLimitKey(`rewards-stripe-${operation}-${access ? "shopper" : "ip"}`, request, access?.shopperId || "anonymous"),
      limit: operation === "webhook" ? 120 : access ? 10 : 30, windowMs: 60_000 });
  }
});

export async function loadShopperStripeBillingOverviewPage() {
  if (!readShopperStripeBillingPolicy(process.env).enabled) return rewardsDenied("FEATURE_DISABLED");
  // In-process request adapter: preserve the same pre-auth and shopper rate
  // limits as API reads. No HTTP request is sent and no headers enter the DTO.
  const response = await shopperStripeBillingHttp.checkoutOverview({
    url: `http://localhost${STRIPE_BILLING_OVERVIEW_PATH}`, method: "GET", headers: await headers()
  });
  return response.json();
}
