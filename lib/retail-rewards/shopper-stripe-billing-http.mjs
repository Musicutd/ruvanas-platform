import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { rewardsMutationOriginAllowed } from "./offer-http.mjs";
import { readShopperStripeBillingPolicy, stripeCheckoutInput, stripeCheckoutStatusInput, stripeCatalogVersion,
  STRIPE_BILLING_WEBHOOK_PATH, STRIPE_BILLING_CHECKOUT_PATH, STRIPE_BILLING_STATUS_PATH, STRIPE_BILLING_OVERVIEW_PATH } from "./shopper-stripe-billing-contracts.mjs";
import { verifyShopperStripeWebhook } from "./shopper-stripe-webhook-verifier.mjs";
import { parseShopperStripeCheckoutUrl } from "./shopper-stripe-checkout-url.mjs";

const HEADERS = Object.freeze({ "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow, noarchive" });
const reply = (value, status = value.ok ? 200 : value.status || 503, extra = {}) =>
  Response.json(value, { status, headers: { ...HEADERS, ...extra } });
const denied = code => reply(rewardsDenied(code));
const attemptSchema = z.object({ id: rewardIdSchema,
  status: z.enum(["CREATING", "OPEN", "COMPLETE", "EXPIRED", "REVIEW_REQUIRED", "CLOSED_NO_SESSION"]),
  paymentStatus: z.enum(["paid", "unpaid", "no_payment_required"]).nullable(),
  expiresAt: z.string().datetime(), membershipChanged: z.literal(false) }).strict();
const planSchema = z.object({ currency: z.enum(["EUR", "USD", "GBP"]),
  unitAmountMinor: z.number().int().min(1).max(100_000_000), interval: z.enum(["month", "year"]), testMode: z.literal(true) }).strict();
const overviewSchema = z.object({ ok: z.literal(true), plan: planSchema,
  plans: z.tuple([planSchema, planSchema]).optional(), catalogVersion: stripeCatalogVersion.optional(),
  attempt: attemptSchema.extend({ requestKey: z.string().uuid() }).nullable() }).strict()
  .refine(({ plan, plans, attempt, catalogVersion }) => !plans ? plan.interval === "month" && !catalogVersion : !!catalogVersion &&
    plans[0].interval === "month" && plans[1].interval === "year" &&
    plans.every(p => p.currency === "EUR") && plan.currency === "EUR" &&
    (attempt !== null || plan.interval === "month") &&
    plans.some(p => p.interval === plan.interval && p.unitAmountMinor === plan.unitAmountMinor));
const limited = value => reply({ ok: false, code: "RATE_LIMITED", error: "Please wait a moment before trying again." }, 429,
  { "Retry-After": String(Number.isFinite(value.retryAfterSeconds) ? Math.min(900, Math.max(1, Math.ceil(value.retryAfterSeconds))) : 60) });

// Bytes stay unchanged for Stripe signature verification. Bound both size and
// elapsed time, including chunked requests that omit Content-Length.
async function boundedBody(request, maximumBytes, timeoutMs) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) return null;
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximumBytes)) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  let timer;
  try {
    const read = async () => {
      const chunks = []; let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maximumBytes) { void reader.cancel().catch(() => {}); return null; }
        chunks.push(value);
      }
      const body = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
      return body;
    };
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => { void reader.cancel().catch(() => {}); resolve(null); }, timeoutMs);
    });
    return await Promise.race([read(), timeout]);
  } catch { return null; }
  finally { clearTimeout(timer); try { reader.releaseLock(); } catch { /* canceled pending read */ } }
}

function safeCheckoutResult(result, includeUrl) {
  const parsed = attemptSchema.safeParse(result?.attempt);
  if (!parsed.success) return null;
  const value = { ok: true, attempt: parsed.data };
  if (includeUrl && result.checkoutUrl !== undefined) {
    const url = parseShopperStripeCheckoutUrl(result.checkoutUrl);
    if (url === null || parsed.data.status !== "OPEN") return null;
    value.checkoutUrl = url;
  }
  return value;
}

/** Local sandbox Checkout only. The caller supplies real shopper authentication
 * and a server-owned service. Disabled requests touch neither database nor Stripe. */
export function createShopperStripeBillingHttp({ env = {}, authorize, rateLimit, loadService,
  verifyWebhook = verifyShopperStripeWebhook, clock = () => new Date(), bodyTimeoutMs = 5000 } = {}) {
  const enabled = () => readShopperStripeBillingPolicy(env).enabled;
  const deadline = Number.isInteger(bodyTimeoutMs) && bodyTimeoutMs > 0 && bodyTimeoutMs <= 5000 ? bodyTimeoutMs : 5000;
  async function checkout(request, operation) {
    try {
      if (!enabled()) return denied("FEATURE_DISABLED");
      const method = operation === "createCheckout" ? "POST" : "GET";
      const path = operation === "createCheckout" ? STRIPE_BILLING_CHECKOUT_PATH :
        operation === "checkoutOverview" ? STRIPE_BILLING_OVERVIEW_PATH : STRIPE_BILLING_STATUS_PATH;
      const url = new URL(request.url);
      if (url.pathname !== path || request.headers.has("next-action")) return denied("INVALID_REQUEST");
      if (request.method !== method) return reply({ ok: false, code: "METHOD_NOT_ALLOWED", error: "This method is not available." }, 405, { Allow: method });
      if (operation === "createCheckout" && !rewardsMutationOriginAllowed(request, env)) return denied("FORBIDDEN");
      const preflight = await rateLimit({ request, operation, access: null });
      if (!enabled()) return denied("FEATURE_DISABLED");
      if (!preflight?.allowed) return limited(preflight || {});
      let input;
      if (operation === "createCheckout") {
        if (url.search) return denied("INVALID_REQUEST");
        const bytes = await boundedBody(request, 2048, deadline);
        if (!bytes) return denied("INVALID_REQUEST");
        let body;
        try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return denied("INVALID_REQUEST"); }
        const parsed = stripeCheckoutInput.safeParse(body);
        if (!parsed.success) return denied("INVALID_REQUEST"); input = parsed.data;
      } else if (operation === "checkoutOverview") {
        if (url.search || request.body) return denied("INVALID_REQUEST");
        input = {};
      } else {
        const params = url.searchParams;
        if ([...params.keys()].some(key => key !== "attemptId") || params.getAll("attemptId").length !== 1) return denied("INVALID_REQUEST");
        const parsed = stripeCheckoutStatusInput.safeParse({ attemptId: params.get("attemptId") });
        if (!parsed.success) return denied("INVALID_REQUEST"); input = parsed.data;
      }
      if (!enabled()) return denied("FEATURE_DISABLED");
      const access = await authorize();
      if (!enabled()) return denied("FEATURE_DISABLED");
      if (!access?.ok) return denied(access?.code);
      const limit = await rateLimit({ request, operation, access });
      if (!enabled()) return denied("FEATURE_DISABLED");
      if (!limit?.allowed) return limited(limit || {});
      const service = await loadService({ operation });
      if (!enabled()) return denied("FEATURE_DISABLED");
      const result = await service[operation](input);
      if (!enabled()) return denied("FEATURE_DISABLED");
      if (!result?.ok) return denied(result?.code);
      if (operation === "checkoutOverview") {
        const parsed = overviewSchema.safeParse(result);
        return reply(parsed.success ? parsed.data : rewardsDenied("UNAVAILABLE"));
      }
      return reply(safeCheckoutResult(result, operation === "createCheckout") || rewardsDenied("UNAVAILABLE"));
    } catch { return denied("UNAVAILABLE"); }
  }
  async function webhook(request) {
    try {
      if (!enabled()) return denied("FEATURE_DISABLED");
      const url = new URL(request.url);
      if (url.pathname !== STRIPE_BILLING_WEBHOOK_PATH || url.search || request.headers.has("next-action")) return denied("INVALID_REQUEST");
      if (request.method !== "POST") return reply({ ok: false, code: "METHOD_NOT_ALLOWED", error: "This method is not available." }, 405, { Allow: "POST" });
      const signature = request.headers.get("stripe-signature");
      if (!signature || signature.length > 4096) return denied("INVALID_REQUEST");
      const limit = await rateLimit({ request, operation: "webhook", access: null });
      if (!enabled()) return denied("FEATURE_DISABLED");
      if (!limit?.allowed) return limited(limit || {});
      const rawBody = await boundedBody(request, 128 * 1024, deadline);
      if (!rawBody) return denied("INVALID_REQUEST");
      if (!enabled()) return denied("FEATURE_DISABLED");
      const proof = verifyWebhook({ rawBody, signature, secret: env.RUVANAS_REWARDS_STRIPE_TEST_WEBHOOK_SECRET, clock });
      if (!proof) return denied("INVALID_REQUEST");
      const service = await loadService({ operation: "webhook" });
      if (!enabled()) return denied("FEATURE_DISABLED");
      const receipt = await service.ingestWebhook(proof);
      if (!receipt?.ok) return denied("UNAVAILABLE");
      if (!enabled()) return denied("FEATURE_DISABLED");
      // Durable receipt precedes bounded processing. A failure remains pending
      // and gets a non-2xx response so Stripe retries; never acknowledge a lost
      // or unprocessed supported event as successfully handled.
      const result = await service.processWebhook({ eventId: receipt.eventId });
      if (!enabled()) return denied("FEATURE_DISABLED");
      if (!result?.ok || result.processed !== true) return denied("UNAVAILABLE");
      return reply({ ok: true, received: true });
    } catch { return denied("UNAVAILABLE"); }
  }
  return Object.freeze({ createCheckout: request => checkout(request, "createCheckout"),
    checkoutStatus: request => checkout(request, "checkoutStatus"), checkoutOverview: request => checkout(request, "checkoutOverview"), webhook });
}
