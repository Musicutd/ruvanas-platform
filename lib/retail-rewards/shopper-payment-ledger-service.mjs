import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { projectShopperSavings } from "./shopper-savings-contracts.mjs";
import { runSerializableTransaction, isRetryableTransactionError } from "../transaction-retry.mjs";
import { SHOPPER_PAYMENT_MAX_EVENTS, readShopperPaymentLedgerPolicy, shopperPaymentBindingInput,
  shopperPaymentAppendInput, shopperPaymentReconcileInput, shopperPaymentInspectInput,
  shopperPaymentEventInput, paymentEventDigest, paymentHistoryDigest } from "./shopper-payment-ledger-contracts.mjs";

const operatorSchema = z.object({ ok: z.literal(true), userId: rewardIdSchema, sessionId: rewardIdSchema,
  role: z.literal("SUPER_ADMIN") }).strict();
const shopperAccessSchema = z.object({ ok: z.literal(true), shopperId: rewardIdSchema,
  sessionId: rewardIdSchema, membershipId: rewardIdSchema }).strict();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const iso = value => { if (!finite(value)) throw new Error("Invalid ledger time."); return value.toISOString(); };
class Abort extends Error { constructor(code) { super(code); this.result = rewardsDenied(code); } }
const abort = code => { throw new Abort(code); };
const parse = (schema, value) => { const parsed = schema.safeParse(value); if (!parsed.success) abort("INVALID_REQUEST"); return parsed.data; };
const bindingSelect = { id: true, shopperId: true, source: true, externalAccountRef: true,
  historyStartsAt: true, ledgerVersion: true, createdAt: true, recordedByUserId: true };
const eventSelect = { id: true, bindingId: true, shopperId: true, externalEventId: true, paymentRef: true,
  kind: true, currency: true, amountMinor: true, settledAt: true, originalPaymentEventId: true,
  payloadDigest: true, createdAt: true, recordedByUserId: true };
const manifestSelect = { id: true, bindingId: true, shopperId: true, ledgerVersion: true, through: true,
  sourceEventCount: true, sourceDigest: true, createdAt: true, recordedByUserId: true };
const inputFromRow = row => shopperPaymentEventInput.parse({ externalEventId: row.externalEventId, paymentRef: row.paymentRef,
  kind: row.kind, currency: row.currency, amountMinor: row.amountMinor, settledAt: iso(row.settledAt),
  originalPaymentEventId: row.originalPaymentEventId });

/** LOCAL FOUNDATION ONLY. No runtime factory or HTTP route instantiates this.
 * loadOperator/loadShopper must be trusted database-backed session resolvers,
 * never request JSON or a client role flag. A future reviewed provider adapter
 * must independently establish the exact shopper/account mapping and COMPLETE
 * settled history before calling these internal write methods. Synthetic test
 * manifests prove reconciliation mechanics, not real payment provenance.
 * This records evidence only: no charge, refund, membership or billing change.
 */
export function createShopperPaymentLedgerService({ db, env = {}, loadOperator, loadShopper,
  clock = () => new Date() } = {}) {
  const enabled = () => readShopperPaymentLedgerPolicy(env).enabled;
  const now = () => new Date(iso(clock()));
  async function guard(client, kind, previous) {
    if (!enabled()) abort("FEATURE_DISABLED");
    const loader = kind === "operator" ? loadOperator : loadShopper;
    if (typeof loader !== "function") abort("UNAUTHENTICATED");
    const value = await loader(client), schema = kind === "operator" ? operatorSchema : shopperAccessSchema;
    if (!enabled()) abort("FEATURE_DISABLED");
    const parsed = schema.safeParse(value);
    if (!parsed.success) abort(value?.ok === false && ["UNAUTHENTICATED", "FORBIDDEN", "FEATURE_DISABLED"].includes(value.code)
      ? value.code : kind === "operator" && value?.ok === true ? "FORBIDDEN" : "UNAUTHENTICATED");
    if (previous && !same(parsed.data, previous)) abort("UNAUTHENTICATED");
    return parsed.data;
  }
  async function safely(operation) {
    if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
    try { return await operation(); }
    catch (error) {
      if (error instanceof Abort) return error.result;
      return rewardsDenied(isRetryableTransactionError(error) || ["P2003", "P2004"].includes(error?.code) ? "CONFLICT" : "UNAVAILABLE");
    }
  }
  async function transact(kind, operation) {
    const initial = await guard(db, kind), started = now();
    return runSerializableTransaction(db, async tx => {
      const access = await guard(tx, kind, initial), observed = now();
      if (observed < started || observed - started > 20000) abort("UNAVAILABLE");
      const result = await operation(tx, access, observed);
      await guard(tx, kind, initial);
      const finished = now();
      if (finished < observed || finished - started > 20000) abort("UNAVAILABLE");
      if (!enabled()) abort("FEATURE_DISABLED");
      return result;
    });
  }
  async function lockBinding(tx, id) {
    const rows = await tx.$queryRaw`SELECT "id" FROM "RewardShopperBillingBinding" WHERE "id" = ${id} FOR UPDATE`;
    if (rows.length !== 1 || rows[0].id !== id) abort("CONFLICT");
    const binding = await tx.rewardShopperBillingBinding.findUnique({ where: { id }, select: bindingSelect });
    if (!binding || !Number.isInteger(binding.ledgerVersion) || binding.ledgerVersion < 0) abort("UNAVAILABLE");
    return binding;
  }
  async function history(tx, binding, at) {
    const rows = await tx.rewardShopperPaymentEvent.findMany({ where: { bindingId: binding.id, shopperId: binding.shopperId },
      select: eventSelect, orderBy: [{ settledAt: "asc" }, { id: "asc" }], take: SHOPPER_PAYMENT_MAX_EVENTS + 1 });
    if (!Array.isArray(rows) || rows.length > SHOPPER_PAYMENT_MAX_EVENTS) abort("UNAVAILABLE");
    const ids = new Set(), externalIds = new Set(), byId = new Map(rows.map(row => [row.id, row]));
    const payments = new Map(), refunds = new Map();
    for (const row of rows) {
      rewardIdSchema.parse(row.id); rewardIdSchema.parse(row.recordedByUserId);
      const input = inputFromRow(row);
      if (row.bindingId !== binding.id || row.shopperId !== binding.shopperId || ids.has(row.id) || externalIds.has(row.externalEventId) ||
          row.payloadDigest !== paymentEventDigest(input) || row.settledAt < binding.historyStartsAt ||
          !finite(row.createdAt) || row.createdAt < row.settledAt || row.createdAt > at) abort("UNAVAILABLE");
      ids.add(row.id); externalIds.add(row.externalEventId);
      if (row.kind === "PAYMENT") {
        if (payments.has(row.paymentRef)) abort("UNAVAILABLE");
        payments.set(row.paymentRef, row);
      } else {
        const original = byId.get(row.originalPaymentEventId);
        if (!original || original.kind !== "PAYMENT" || original.paymentRef !== row.paymentRef || original.currency !== row.currency ||
            original.settledAt > row.settledAt) abort("UNAVAILABLE");
        const total = (refunds.get(original.id) || 0) + row.amountMinor;
        if (!Number.isSafeInteger(total) || total > original.amountMinor) abort("UNAVAILABLE");
        refunds.set(original.id, total);
      }
    }
    // Each immutable event increments the binding version exactly once in SQL.
    if (rows.length !== binding.ledgerVersion) abort("UNAVAILABLE");
    return rows;
  }
  return Object.freeze({
    bind(input) { return safely(async () => {
      const request = parse(shopperPaymentBindingInput, input);
      return transact("operator", async (tx, actor, at) => {
        const locks = await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${request.shopperId} FOR UPDATE`;
        if (locks.length !== 1) abort("CONFLICT");
        const shopper = await tx.rewardShopper.findUnique({ where: { id: request.shopperId }, select: { id: true, createdAt: true } });
        if (!shopper || !finite(shopper.createdAt) || shopper.createdAt > at || new Date(request.historyStartsAt) > shopper.createdAt) abort("CONFLICT");
        const existing = await tx.rewardShopperBillingBinding.findUnique({ where: { shopperId: request.shopperId }, select: bindingSelect });
        if (existing) {
          if (existing.source !== request.source || existing.externalAccountRef !== request.externalAccountRef || iso(existing.historyStartsAt) !== request.historyStartsAt) abort("CONFLICT");
          return { ok: true, bindingId: existing.id, ledgerVersion: existing.ledgerVersion, replayed: true };
        }
        const bound = await tx.rewardShopperBillingBinding.findFirst({ where: { source: request.source, externalAccountRef: request.externalAccountRef }, select: { id: true } });
        if (bound) abort("CONFLICT");
        const row = await tx.rewardShopperBillingBinding.create({ data: { ...request, historyStartsAt: new Date(request.historyStartsAt),
          recordedByUserId: actor.userId, createdAt: at }, select: bindingSelect });
        return { ok: true, bindingId: row.id, ledgerVersion: row.ledgerVersion, replayed: false };
      });
    }); },
    append(input) { return safely(async () => {
      const request = parse(shopperPaymentAppendInput, input), event = request.event;
      return transact("operator", async (tx, actor, at) => {
        const binding = await lockBinding(tx, request.bindingId);
        if (new Date(event.settledAt) > at || new Date(event.settledAt) < binding.historyStartsAt) abort("CONFLICT");
        const rows = await history(tx, binding, at);
        const existing = rows.find(row => row.externalEventId === event.externalEventId);
        if (existing) {
          if (!same(inputFromRow(existing), event)) abort("CONFLICT");
          return { ok: true, eventId: existing.id, ledgerVersion: binding.ledgerVersion, replayed: true };
        }
        if (rows.length >= SHOPPER_PAYMENT_MAX_EVENTS) abort("LIMIT_REACHED");
        if (event.kind === "PAYMENT") {
          if (rows.some(row => row.kind === "PAYMENT" && row.paymentRef === event.paymentRef)) abort("CONFLICT");
        } else {
          const original = rows.find(row => row.id === event.originalPaymentEventId);
          if (!original || original.kind !== "PAYMENT" || original.paymentRef !== event.paymentRef || original.currency !== event.currency ||
              original.settledAt > new Date(event.settledAt)) abort("CONFLICT");
          const refunded = rows.filter(row => row.originalPaymentEventId === original.id).reduce((sum, row) => sum + row.amountMinor, 0);
          if (refunded + event.amountMinor > original.amountMinor) abort("CONFLICT");
        }
        const row = await tx.rewardShopperPaymentEvent.create({ data: { ...event, settledAt: new Date(event.settledAt),
          bindingId: binding.id, shopperId: binding.shopperId, payloadDigest: paymentEventDigest(event),
          recordedByUserId: actor.userId, createdAt: at }, select: { id: true } });
        const updated = await tx.rewardShopperBillingBinding.findUnique({ where: { id: binding.id }, select: { ledgerVersion: true } });
        if (updated?.ledgerVersion !== binding.ledgerVersion + 1) abort("UNAVAILABLE");
        return { ok: true, eventId: row.id, ledgerVersion: updated.ledgerVersion, replayed: false };
      });
    }); },
    reconcile(input) { return safely(async () => {
      const request = parse(shopperPaymentReconcileInput, input), manifest = request.manifest;
      return transact("operator", async (tx, actor, at) => {
        const binding = await lockBinding(tx, request.bindingId), through = new Date(manifest.through);
        if (manifest.source !== binding.source || manifest.externalAccountRef !== binding.externalAccountRef ||
            manifest.historyStartsAt !== iso(binding.historyStartsAt) || through < binding.historyStartsAt || through > at) abort("CONFLICT");
        const shopper = await tx.rewardShopper.findUnique({ where: { id: binding.shopperId }, select: { createdAt: true } });
        if (!shopper || binding.historyStartsAt > shopper.createdAt) abort("CONFLICT");
        const rows = (await history(tx, binding, at)).filter(row => row.settledAt <= through);
        if (rows.length !== manifest.sourceEventCount || paymentHistoryDigest(rows.map(inputFromRow)) !== manifest.sourceDigest) abort("CONFLICT");
        const existing = await tx.rewardShopperPaymentReconciliation.findFirst({ where: { bindingId: binding.id,
          ledgerVersion: binding.ledgerVersion, through }, select: manifestSelect });
        if (existing) {
          if (existing.sourceEventCount !== manifest.sourceEventCount || existing.sourceDigest !== manifest.sourceDigest) abort("CONFLICT");
          return { ok: true, reconciliationId: existing.id, ledgerVersion: binding.ledgerVersion, replayed: true };
        }
        const row = await tx.rewardShopperPaymentReconciliation.create({ data: { bindingId: binding.id, shopperId: binding.shopperId,
          ledgerVersion: binding.ledgerVersion, through, sourceEventCount: manifest.sourceEventCount, sourceDigest: manifest.sourceDigest,
          recordedByUserId: actor.userId, createdAt: at }, select: { id: true } });
        return { ok: true, reconciliationId: row.id, ledgerVersion: binding.ledgerVersion, replayed: false };
      });
    }); },
    inspect(input) { return safely(async () => {
      const { through } = parse(shopperPaymentInspectInput, input);
      return transact("shopper", async (tx, access, at) => {
        const cutoff = new Date(through);
        if (cutoff > at) abort("INVALID_REQUEST");
        const binding = await tx.rewardShopperBillingBinding.findUnique({ where: { shopperId: access.shopperId }, select: bindingSelect });
        if (!binding) return { ok: true, payments: null };
        if (binding.shopperId !== access.shopperId || !finite(binding.historyStartsAt) || binding.historyStartsAt > cutoff) abort("UNAVAILABLE");
        const shopper = await tx.rewardShopper.findUnique({ where: { id: access.shopperId }, select: { createdAt: true } });
        if (!shopper || binding.historyStartsAt > shopper.createdAt) abort("UNAVAILABLE");
        const marker = await tx.rewardShopperPaymentReconciliation.findFirst({ where: { bindingId: binding.id,
          shopperId: access.shopperId, ledgerVersion: binding.ledgerVersion, through: cutoff }, select: manifestSelect });
        if (!marker) return { ok: true, payments: null };
        if (marker.bindingId !== binding.id || marker.shopperId !== access.shopperId || marker.ledgerVersion !== binding.ledgerVersion ||
            iso(marker.through) !== through || !finite(marker.createdAt) || marker.createdAt > at) abort("UNAVAILABLE");
        const rows = (await history(tx, binding, at)).filter(row => row.settledAt <= cutoff);
        if (rows.length !== marker.sourceEventCount || paymentHistoryDigest(rows.map(inputFromRow)) !== marker.sourceDigest) abort("UNAVAILABLE");
        const payments = { status: "VERIFIED_COMPLETE", shopperId: access.shopperId, coverage: "ALL_SHOPPER_MEMBERSHIP_PAYMENTS",
          through, events: rows.map(row => ({ id: row.id, paymentId: row.kind === "PAYMENT" ? row.id : row.originalPaymentEventId,
            kind: row.kind, status: "SETTLED", currency: row.currency, amountMinor: row.amountMinor, occurredAt: iso(row.settledAt) })) };
        // Reuse the downstream arithmetic/linkage contract before returning any evidence.
        projectShopperSavings({ shopperId: access.shopperId, receipts: [], checkedAt: through, payments });
        return { ok: true, payments };
      });
    }); }
  });
}
