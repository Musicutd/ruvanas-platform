import { cookies, headers } from "next/headers";
import { SHOPPER_COOKIE } from "./shopper-access.mjs";
import { readShopperStripeBillingPolicy, STRIPE_BILLING_OVERVIEW_PATH } from "./shopper-stripe-billing-contracts.mjs";
import { createShopperStripeBillingHttp } from "./shopper-stripe-billing-http.mjs";
import { rewardsDenied } from "./errors.mjs";
import { readShopperStripeMembershipPolicy } from "./shopper-stripe-membership-contracts.mjs";
import { readShopperStripeCatalog, stripePlans } from "./shopper-stripe-plans.mjs";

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
  const config = readShopperStripeCatalog(env);
  if (!config) throw new Error("Billing is unavailable.");
  const base = new URL(env.APP_BASE_URL);
  if (base.username || base.password || base.search || base.hash || base.pathname !== "/" ||
    (base.protocol !== "https:" && !(env.NODE_ENV !== "production" && base.protocol === "http:" && base.hostname === "127.0.0.1"))) {
    throw new Error("Billing is unavailable.");
  }
  if (env.RUVANAS_PUBLIC_URL && new URL(env.RUVANAS_PUBLIC_URL).origin !== base.origin) {
    throw new Error("Billing is unavailable.");
  }
  const apiKey = env.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY;
  // Validate the test key and return URLs before showing either price. These
  // constructors perform no network requests. Only the chosen price is sent.
  const providers = new Map(stripePlans(config).map(plan => [plan.interval,
    createShopperStripeCheckoutProvider({ env, ...plan, apiKey,
      successUrl: new URL("/rewards/subscription?billing=return", base).href,
      cancelUrl: new URL("/rewards/subscription?billing=cancel", base).href })]));
  const providerForPlan = plan => providers.get(plan.interval);
  // Webhooks authenticate their signed body, never a business/shopper cookie.
  const access = operation === "webhook" ? null : (await context()).access;
  let membershipService;
  if (operation === "webhook" && readShopperStripeMembershipPolicy(env).enabled) {
    const { createShopperStripeMembershipProvider } = await import("./shopper-stripe-membership-provider.mjs");
    const { createShopperStripeMembershipService } = await import("./shopper-stripe-membership-service.mjs");
    membershipService = createShopperStripeMembershipService({ db: prisma, env, config,
      providerForPlan: plan => createShopperStripeMembershipProvider({ env, config: plan, apiKey }) });
  }
  return createShopperStripeBillingService({ db: prisma, env, config, providerForPlan, membershipService, loadShopper: access?.loadShopper });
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
