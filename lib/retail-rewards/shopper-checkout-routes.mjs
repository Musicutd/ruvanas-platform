import { STRIPE_BILLING_CHECKOUT_PATH, STRIPE_BILLING_STATUS_PATH,
  STRIPE_BILLING_OVERVIEW_PATH, STRIPE_BILLING_SHOPPER_PAGE } from "./shopper-stripe-billing-contracts.mjs";

// Checkout admission is not a Rewards entitlement. Keep its browser surface
// exact; a shared prefix, adjacent route or server action grants no access.
export function shopperCheckoutAdmissionRoute(path, method, hasServerAction = false) {
  if (hasServerAction !== false) return false;
  return method === "POST" && path === STRIPE_BILLING_CHECKOUT_PATH ||
    method === "GET" && [STRIPE_BILLING_STATUS_PATH, STRIPE_BILLING_OVERVIEW_PATH].includes(path) ||
    ["GET", "HEAD"].includes(method) && path === STRIPE_BILLING_SHOPPER_PAGE;
}
