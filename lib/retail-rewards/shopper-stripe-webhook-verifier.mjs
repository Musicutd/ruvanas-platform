import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { SHOPPER_STRIPE_MEMBERSHIP_EVENTS } from "./shopper-stripe-membership-contracts.mjs";

export const SHOPPER_STRIPE_WEBHOOK_API_VERSION = "2026-11-18.endive";
export const SHOPPER_STRIPE_WEBHOOK_MAX_BYTES = 131072;
const MAX_SKEW_MS = 300_000, PROOF_TTL_MS = 30_000;
const SUPPORTED = new Set(["checkout.session.completed", "checkout.session.expired",
  "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"]);
const proofs = new WeakMap();
const id = (value, prefix) => typeof value === "string" && value.length <= 191 && new RegExp(`^${prefix}_[A-Za-z0-9]+$`).test(value);
const milliseconds = clock => { const at = clock(); return at instanceof Date ? at.getTime() : NaN; };
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
// Stable payload identity excludes mutable delivery-envelope counters. No raw
// provider JSON, email, card detail or signing secret leaves this module.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!record(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

/** Verify the exact raw bytes before JSON parsing. The opaque capability is
 * process-local and expires quickly; request JSON cannot recreate one. The
 * consumer must independently enforce feature flags, account mapping and its
 * database authority. A signature is not proof of payment or membership. */
export function verifyShopperStripeWebhook({ rawBody, signature, secret, clock = () => new Date() } = {}) {
  try {
    if (!(rawBody instanceof Uint8Array) || rawBody.byteLength === 0 || rawBody.byteLength > SHOPPER_STRIPE_WEBHOOK_MAX_BYTES ||
        typeof signature !== "string" || signature.length > 4096 ||
        typeof secret !== "string" || !/^whsec_[A-Za-z0-9]{16,512}$/.test(secret) || typeof clock !== "function") return null;
    const now = milliseconds(clock);
    if (!Number.isFinite(now)) return null;
    const timestamps = [], signatures = [];
    for (const part of signature.split(",")) {
      const match = /^([a-zA-Z0-9]+)=([^\s=]+)$/.exec(part.trim());
      if (!match) return null;
      if (match[1] === "t") timestamps.push(match[2]);
      if (match[1] === "v1") signatures.push(match[2]);
    }
    if (timestamps.length !== 1 || !/^[1-9][0-9]{0,11}$/.test(timestamps[0]) ||
        signatures.length === 0 || signatures.length > 10 || signatures.some(value => !/^[a-f0-9]{64}$/.test(value))) return null;
    const signedAt = Number(timestamps[0]) * 1000;
    if (!Number.isSafeInteger(signedAt) || Math.abs(now - signedAt) > MAX_SKEW_MS) return null;
    const expected = createHmac("sha256", secret).update(timestamps[0]).update(".").update(rawBody).digest();
    let matched = false;
    for (const value of signatures) matched = timingSafeEqual(expected, Buffer.from(value, "hex")) || matched;
    if (!matched) return null;
    const event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
    if (!record(event) || event.object !== "event" || !id(event.id, "evt") || event.livemode !== false ||
        event.api_version !== SHOPPER_STRIPE_WEBHOOK_API_VERSION || event.account != null || event.context != null ||
        !Number.isSafeInteger(event.created) || event.created < 0 || event.created * 1000 > now + MAX_SKEW_MS ||
        typeof event.type !== "string" || !/^[a-z][a-z0-9_.]{1,100}$/.test(event.type) || !record(event.data?.object)) return null;
    const checkout = SUPPORTED.has(event.type), membership = SHOPPER_STRIPE_MEMBERSHIP_EVENTS.has(event.type);
    const supported = checkout || membership, object = event.data.object;
    if (checkout && (object.object !== "checkout.session" || !id(object.id, "cs_test") ||
        object.livemode !== false || object.mode !== "subscription" || !id(object.customer, "cus"))) return null;
    if (membership && (object.object !== (event.type.startsWith("invoice.") ? "invoice" : "subscription") ||
        !id(object.id, event.type.startsWith("invoice.") ? "in" : "sub") ||
        object.livemode !== false || !id(object.customer, "cus"))) return null;
    const finalAt = milliseconds(clock);
    if (!Number.isFinite(finalAt) || finalAt < now || finalAt - now > PROOF_TTL_MS) return null;
    const envelope = { id: event.id, type: event.type, created: event.created,
      api_version: event.api_version, livemode: false, data: { object } };
    const data = Object.freeze({ id: event.id, type: event.type, createdMs: event.created * 1000,
      objectId: supported ? object.id : null, customerId: supported ? object.customer : null,
      livemode: false, apiVersion: event.api_version, supported,
      payloadDigest: createHash("sha256").update(JSON.stringify(canonical(envelope))).digest("hex") });
    const proof = Object.freeze(Object.create(null));
    proofs.set(proof, { data, clock, started: now, expiresAt: Math.min(now + PROOF_TTL_MS, signedAt + MAX_SKEW_MS) });
    return proof;
  } catch { return null; }
}

export function readVerifiedShopperStripeWebhook(proof) {
  try {
    const entry = proofs.get(proof);
    if (!entry) return null;
    const now = milliseconds(entry.clock);
    if (!Number.isFinite(now) || now < entry.started || now >= entry.expiresAt) { proofs.delete(proof); return null; }
    const { createdMs, ...fields } = entry.data;
    // Date is copied on every read: Date setters must never mutate evidence.
    return Object.freeze({ ...fields, created: new Date(createdMs) });
  } catch { return null; }
}
