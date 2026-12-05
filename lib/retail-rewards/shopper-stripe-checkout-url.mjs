// Shared by the provider, HTTP projection and browser. Stripe sandbox Checkout
// returns both c/pay and g/pay hosted paths. Neither permits another host,
// an arbitrary route, live session, query override or caller-owned redirect.
export function parseShopperStripeCheckoutUrl(value, sessionId) {
  if (typeof value !== "string" || value.length > 8192) return null;
  try {
    const url = new URL(value);
    const path = /^\/[cg]\/pay\/(cs_test_[A-Za-z0-9]+)$/.exec(url.pathname);
    if (url.protocol !== "https:" || url.hostname !== "checkout.stripe.com" || url.port ||
        url.username || url.password || url.search || !path ||
        (sessionId !== undefined && path[1] !== sessionId)) return null;
    return url.href;
  } catch { return null; }
}
