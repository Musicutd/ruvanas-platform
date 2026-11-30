import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { createShopperPaymentLedgerService } from "./shopper-payment-ledger-service.mjs";
import { shopperPaymentEventInput, shopperPaymentIso } from "./shopper-payment-ledger-contracts.mjs";
import { readShopperStripeTestPolicy, shopperStripeTestBindingInput, SHOPPER_STRIPE_API_VERSION } from "./shopper-stripe-test-adapter.mjs";

const inputSchema = z.object({ bindingId: rewardIdSchema,
  eventId: z.string().regex(/^evt_[A-Za-z0-9]+$/).max(191),
  invoiceId: z.string().regex(/^in_[A-Za-z0-9]+$/).max(191).optional() }).strict();
const operatorSchema = z.object({ ok: z.literal(true), userId: rewardIdSchema,
  sessionId: rewardIdSchema, role: z.literal("SUPER_ADMIN") }).strict();
const ref = z.string().min(1).max(191).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const eventSchema = z.object({ externalEventId: ref, paymentRef: ref,
  kind: z.enum(["PAYMENT", "REFUND"]), currency: z.enum(["EUR", "USD", "GBP", "CAD"]),
  amountMinor: z.number().int().min(1).max(100_000_000), settledAt: shopperPaymentIso,
  originalPaymentExternalEventId: ref.nullable() }).strict();
const resultSchema = z.object({ ok: z.literal(true), source: z.literal("STRIPE_TEST"),
  externalAccountRef: ref, coverage: z.literal("PARTIAL_EVENT_ONLY"),
  shopperId: rewardIdSchema, historyStartsAt: shopperPaymentIso, apiVersion: z.literal(SHOPPER_STRIPE_API_VERSION),
  eventId: z.string().regex(/^evt_[A-Za-z0-9]+$/), requestCount: z.number().int().min(1).max(12),
  events: z.array(eventSchema).min(1).max(2) }).strict();
const select = { id: true, shopperId: true, source: true, externalAccountRef: true, historyStartsAt: true };
class Abort extends Error { constructor(code) { super(code); this.code = code; } }
const stop = code => { throw new Abort(code); };
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** Internal test-mode intake only. No HTTP route, webhook, account creation,
 * reconciliation, charge or refund execution. `bindings` is a trusted server
 * allowlist, never request JSON. The adapter independently retrieves Stripe
 * objects. Partial event intake cannot establish complete savings history.
 * Each event is an independently authorised immutable transaction. A failure
 * after a payment may leave it recorded; exact retries are idempotent.
 */
export function createShopperStripeImportService({ db, env = {}, loadOperator,
  adapter, bindings = [], clock = () => new Date() } = {}) {
  let configuration;
  try {
    configuration = bindings.map(value => ({ bindingId: rewardIdSchema.parse(value.bindingId),
      stripe: shopperStripeTestBindingInput.parse(value.stripe) }));
    if (configuration.length > 100 || new Set(configuration.map(value => value.bindingId)).size !== configuration.length ||
        new Set(configuration.map(value => value.stripe.shopperId)).size !== configuration.length ||
        new Set(configuration.map(value => `${value.stripe.stripeAccountId}:${value.stripe.customerId}`)).size !== configuration.length) configuration = null;
  } catch { configuration = null; }
  const enabled = () => readShopperStripeTestPolicy(env).enabled;
  const at = () => { const value = clock(); if (!(value instanceof Date) || !Number.isFinite(value.getTime())) stop("UNAVAILABLE"); return new Date(value); };
  async function authority(previous) {
    if (!enabled()) stop("FEATURE_DISABLED");
    if (typeof loadOperator !== "function") stop("UNAUTHENTICATED");
    const result = await loadOperator(db);
    if (!enabled()) stop("FEATURE_DISABLED");
    const parsed = operatorSchema.safeParse(result);
    if (!parsed.success) stop(result?.code === "FEATURE_DISABLED" ? "FEATURE_DISABLED" : result?.code === "FORBIDDEN" ? "FORBIDDEN" : "UNAUTHENTICATED");
    if (previous && !equal(previous, parsed.data)) stop("UNAUTHENTICATED");
    return parsed.data;
  }
  async function bound(mapping) {
    const row = await db.rewardShopperBillingBinding.findUnique({ where: { id: mapping.bindingId }, select });
    const source = mapping.stripe;
    if (!row || row.id !== mapping.bindingId || row.shopperId !== source.shopperId || row.source !== "STRIPE_TEST" ||
        row.externalAccountRef !== `${source.stripeAccountId}:${source.customerId}` ||
        !(row.historyStartsAt instanceof Date) || row.historyStartsAt.toISOString() !== source.historyStartsAt) stop("CONFLICT");
  }
  return Object.freeze({ async importEvent(input) {
    let recordedEvents = 0;
    try {
      if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
      const request = inputSchema.safeParse(input);
      if (!request.success) return rewardsDenied("INVALID_REQUEST");
      if (!configuration || typeof adapter?.inspectEvent !== "function") stop("UNAVAILABLE");
      const actor = await authority(), started = at();
      const ledger = createShopperPaymentLedgerService({ db, env, clock, loadOperator: async client => {
        if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
        const resolved = await loadOperator(client);
        if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
        return equal(resolved, actor) ? resolved : rewardsDenied("UNAUTHENTICATED");
      } });
      const mapping = configuration.find(value => value.bindingId === request.data.bindingId);
      if (!mapping) stop("FORBIDDEN");
      await bound(mapping);
      await authority(actor);
      const received = await adapter.inspectEvent({ eventId: request.data.eventId, binding: { ...mapping.stripe },
        ...(request.data.invoiceId ? { invoiceId: request.data.invoiceId } : {}) });
      await authority(actor);
      const observed = at();
      if (observed < started || observed - started > 120_000) stop("UNAVAILABLE");
      const proof = resultSchema.safeParse(received);
      if (!proof.success || proof.data.externalAccountRef !== `${mapping.stripe.stripeAccountId}:${mapping.stripe.customerId}` ||
          proof.data.shopperId !== mapping.stripe.shopperId || proof.data.historyStartsAt !== mapping.stripe.historyStartsAt ||
          proof.data.eventId !== request.data.eventId) stop("UNAVAILABLE");
      const events = proof.data.events;
      if (new Set(events.map(event => event.externalEventId)).size !== events.length ||
          events[0].kind !== "PAYMENT" || events[0].originalPaymentExternalEventId !== null ||
          events.length === 2 && (events[1].kind !== "REFUND" ||
            events[1].originalPaymentExternalEventId !== events[0].externalEventId ||
            events[1].paymentRef !== events[0].paymentRef || events[1].currency !== events[0].currency ||
            events[1].amountMinor > events[0].amountMinor || events[1].settledAt < events[0].settledAt)) stop("UNAVAILABLE");
      await bound(mapping);
      const ids = new Map(); let replayedEvents = 0;
      for (const value of events) {
        await authority(actor);
        const { originalPaymentExternalEventId, ...canonical } = value;
        const event = shopperPaymentEventInput.parse({ ...canonical,
          originalPaymentEventId: originalPaymentExternalEventId === null ? null : ids.get(originalPaymentExternalEventId) });
        const appended = await ledger.append({ bindingId: mapping.bindingId, event });
        if (!appended.ok) stop(["FEATURE_DISABLED", "UNAUTHENTICATED", "FORBIDDEN", "CONFLICT", "LIMIT_REACHED"].includes(appended.code) ? appended.code : "UNAVAILABLE");
        ids.set(value.externalEventId, rewardIdSchema.parse(appended.eventId));
        if (appended.replayed) replayedEvents++; else recordedEvents++;
      }
      await authority(actor);
      const finished = at(); if (finished < observed || finished - started > 120_000) stop("UNAVAILABLE");
      return { ok: true, recordedEvents, replayedEvents, coverage: "PARTIAL_EVENT_ONLY", reconciliationCreated: false };
    } catch (error) {
      return { ...rewardsDenied(error instanceof Abort ? error.code : "UNAVAILABLE"), recordedEvents,
        reconciliationCreated: false };
    }
  } });
}
