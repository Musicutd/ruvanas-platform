import { createHash } from "node:crypto";
import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { readShopperFeaturePolicy } from "./shopper-contracts.mjs";
import { SAVINGS_CURRENCIES } from "./shopper-savings-contracts.mjs";

export const SHOPPER_PAYMENT_MAX_EVENTS = 10000;
export const shopperPaymentIso = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(value => {
  const at = new Date(value);
  return Number.isFinite(at.getTime()) && at.toISOString() === value;
});
const reference = z.string().min(1).max(191).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const source = z.string().min(2).max(32).regex(/^[A-Z][A-Z0-9_]*$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const shopperPaymentBindingInput = z.object({ shopperId: rewardIdSchema, source,
  externalAccountRef: reference, historyStartsAt: shopperPaymentIso }).strict();
export const shopperPaymentEventInput = z.object({ externalEventId: reference, paymentRef: reference,
  kind: z.enum(["PAYMENT", "REFUND"]), currency: z.enum(SAVINGS_CURRENCIES),
  amountMinor: z.number().int().min(1).max(100_000_000), settledAt: shopperPaymentIso,
  originalPaymentEventId: rewardIdSchema.nullable()
}).strict().refine(value => (value.kind === "PAYMENT") === (value.originalPaymentEventId === null));
export const shopperPaymentManifestInput = z.object({ source, externalAccountRef: reference,
  historyStartsAt: shopperPaymentIso, through: shopperPaymentIso,
  sourceEventCount: z.number().int().min(0).max(SHOPPER_PAYMENT_MAX_EVENTS), sourceDigest: digest }).strict();
export const shopperPaymentAppendInput = z.object({ bindingId: rewardIdSchema, event: shopperPaymentEventInput }).strict();
export const shopperPaymentReconcileInput = z.object({ bindingId: rewardIdSchema, manifest: shopperPaymentManifestInput }).strict();
export const shopperPaymentInspectInput = z.object({ through: shopperPaymentIso }).strict();

export function readShopperPaymentLedgerPolicy(env = {}) {
  try {
    const parent = readShopperFeaturePolicy(env), value = env.RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED;
    if (!parent.valid || ![undefined, "true", "false"].includes(value)) return { valid: false, enabled: false };
    return { valid: true, enabled: parent.enabled && value === "true" };
  } catch { return { valid: false, enabled: false }; }
}

// Canonical provider fields only: stable across imports and internal database IDs.
// A digest detects a mismatch; it does NOT authenticate a provider or prove that
// an external source has supplied all payments. No caller HTTP body is trusted.
export function canonicalShopperPaymentEvent(value) {
  const event = shopperPaymentEventInput.parse(value);
  return { externalEventId: event.externalEventId, paymentRef: event.paymentRef, kind: event.kind,
    currency: event.currency, amountMinor: event.amountMinor, settledAt: event.settledAt };
}
export function paymentEventDigest(value) {
  return createHash("sha256").update(JSON.stringify(canonicalShopperPaymentEvent(value))).digest("hex");
}
export function paymentHistoryDigest(values) {
  if (!Array.isArray(values) || values.length > SHOPPER_PAYMENT_MAX_EVENTS) throw new Error("Payment history is unavailable.");
  const events = values.map(canonicalShopperPaymentEvent), seen = new Set();
  for (const event of events) {
    if (seen.has(event.externalEventId)) throw new Error("Duplicate payment event.");
    seen.add(event.externalEventId);
  }
  events.sort((a, b) => a.externalEventId < b.externalEventId ? -1 : a.externalEventId > b.externalEventId ? 1 : 0);
  return createHash("sha256").update(JSON.stringify(events)).digest("hex");
}
