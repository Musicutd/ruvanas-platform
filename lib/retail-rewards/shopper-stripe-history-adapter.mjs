import { z } from "zod";
import { rewardsDenied } from "./errors.mjs";
import { shopperPaymentIso } from "./shopper-payment-ledger-contracts.mjs";
import { SHOPPER_STRIPE_API_VERSION, readShopperStripeTestPolicy, shopperStripeTestBindingInput } from "./shopper-stripe-test-adapter.mjs";

// Shared read-only sandbox checks. Only the isolated rehearsal can issue
// evidence. Stripe pagination is NOT an atomic snapshot or lifetime proof.
export const SHOPPER_STRIPE_HISTORY_LIMITS = Object.freeze({ requests: 160, pagesPerCollection: 20,
  objectsPerCollection: 100, pageSize: 10, operationMs: 120000, evidenceAgeMs: 30000 });
// Event.data keeps its creation-time rendering even when GET uses Endive. The
// approved existing sandbox emits Dahlia snapshots. These two exact versions support
// only the refund.created witness fields validated below; this is not a general
// version bypass or permission to read current resources using an older API.
export const SHOPPER_STRIPE_REFUND_WITNESS_VERSIONS = Object.freeze(["2026-11-18.endive", "2026-08-26.dahlia"]);
const proofs = new WeakMap();
const id = prefix => z.string().max(80).regex(new RegExp(`^${prefix}_[A-Za-z0-9]+$`));
const seconds = z.number().int().nonnegative().max(253402300799);
const currency = z.enum(["eur", "usd", "gbp", "cad"]);
const money = z.number().int().positive().max(100000000);
const name = z.string().min(1).max(191).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const inputSchema = z.object({ binding: shopperStripeTestBindingInput, through: shopperPaymentIso }).strict();
const inventorySchema = z.object({ invoiceIds: z.array(id("in")).max(100), chargeIds: z.array(id("ch")).max(100),
  refunds: z.array(z.object({ refundId: id("re"), creationEventId: id("evt") }).strict()).max(100) }).strict();
const rehearsalSchema = z.object({ fixtureId: name, testClockId: id("clock"), frozenTime: seconds,
  inventory: inventorySchema, readLease: z.custom(value => typeof value === "function") }).strict();
const leaseSchema = z.object({ fixtureId: name, generation: name, writesStopped: z.literal(true) }).strict();
const reject = (reason = "UNSUPPORTED_HISTORY") => { const error = new Error("Stripe history is unavailable."); error.reason = reason; throw error; };
const need = (condition, reason) => { if (!condition) reject(reason); };
const frozen = value => { if (value && typeof value === "object" && !Object.isFrozen(value)) {
  for (const child of Object.values(value)) frozen(child); Object.freeze(value); } return value; };
const time = value => { const n = value?.getTime?.(); need(Number.isFinite(n)); return n; };
const iso = (value, through) => { const n = seconds.parse(value) * 1000; need(n <= through, "CUTOFF_UNAVAILABLE"); return new Date(n).toISOString(); };
const record = (value, type, expectedId, requireMode = true) => {
  need(value && value.object === type && value.id === expectedId && !value.deleted && (!requireMode || value.livemode === false)); return value;
};
const noConnect = value => need(["application", "on_behalf_of", "transfer_data", "source_transfer", "application_fee", "application_fee_amount", "application_fee_percent"]
  .every(key => value[key] === undefined || value[key] === null));
const pick = (value, keys) => Object.fromEntries(keys.map(key => [key, value[key]]));
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const chargeKeys = ["id", "object", "livemode", "customer", "payment_intent", "currency", "status", "paid", "captured", "disputed", "review", "refunded",
  "failure_code", "failure_balance_transaction", "amount", "amount_captured", "amount_refunded", "created", "application", "on_behalf_of",
  "transfer_data", "source_transfer", "application_fee", "application_fee_amount"];
const chargeSnapshot = value => ({ ...pick(value, chargeKeys), paymentMethodType: value.payment_method_details?.type });
const refundKeys = ["id", "object", "livemode", "charge", "payment_intent", "currency", "amount", "status", "created", "customer",
  "failure_balance_transaction", "source_transfer_reversal", "transfer_reversal", "application", "on_behalf_of", "transfer_data", "source_transfer", "application_fee", "application_fee_amount"];
const invoiceKeys = ["id", "object", "livemode", "customer", "status", "currency", "billing_reason", "collection_method", "parent", "amount_paid",
  "subtotal", "paid_out_of_band", "discounts", "automatic_tax",
  "amount_due", "total", "amount_remaining", "amount_overpaid", "amount_shipping", "starting_balance", "ending_balance", "pre_payment_credit_notes_amount",
  "post_payment_credit_notes_amount", "amount_paid_off_stripe", "latest_revision", "from_invoice", "total_discount_amounts", "total_taxes", "created", "status_transitions",
  "lines", "test_clock", "application", "on_behalf_of", "transfer_data", "source_transfer", "application_fee", "application_fee_amount"];
const inventoryEqual = (actual, expected) => {
  const a = [...actual].sort(), b = [...expected].sort();
  need(new Set(a).size === a.length && new Set(b).size === b.length && equal(a, b), "DECLARED_INVENTORY_MISMATCH");
};

export function readShopperStripeHistoryTestPolicy(env = {}) {
  try {
    const parent = readShopperStripeTestPolicy(env), flag = env.RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED;
    if (!parent.valid || ![undefined, "true", "false"].includes(flag)) return { valid: false, enabled: false };
    return { valid: true, enabled: parent.enabled && flag === "true" };
  } catch { return { valid: false, enabled: false }; }
}

// A JSON manifest, repeated scan or caller-supplied `complete:true` cannot mint
// this identity. The captured trusted orchestration lease can revoke it at any
// await boundary. It authenticates a DECLARED TEST FIXTURE, never real lifetime
// shopper payments or an atomic Stripe snapshot.
export function verifyShopperStripeHistoryEvidence(evidence) {
  try {
    const proof = proofs.get(evidence); if (!proof) return null;
    if (!proof.valid()) { proofs.delete(evidence); return null; } return proof.dto;
  } catch { proofs.delete(evidence); return null; }
}
export async function revalidateShopperStripeHistoryEvidence(evidence) {
  const proof = proofs.get(evidence); if (!proof || !verifyShopperStripeHistoryEvidence(evidence)) return null;
  try { await proof.revalidate(); return verifyShopperStripeHistoryEvidence(evidence); }
  catch { proofs.delete(evidence); return null; }
}

/** readClient, binding and rehearsal are trusted internal configuration. The
 * readLease callback is a synchronous owner of the isolated fixture's mutation
 * gate: {fixtureId,generation,writesStopped:true}. Advance its generation or
 * return writesStopped:false BEFORE any fixture mutation. A frozen test clock
 * only stops simulated billing time; this lease also excludes refund/API writes.
 * No untrusted HTTP input may provide rehearsal, the client, or this callback.
 */
export function createShopperStripeHistoryAdapter(options) {
  return historyReader(options);
}

// Separate from fixture evidence. A dashboard statement reports current
// successful refunds by creation date, never a presumed settlement date.
export function readStripeTestStatement({ env, readClient, clock, input, validate, current }) {
  return historyReader({ env, readClient, clock }, { validate, current }).auditHistory(input);
}

function historyReader({ env = {}, readClient, clock = () => new Date(), rehearsal } = {}, statement) {
  let busy = false;
  const enabled = () => readShopperStripeHistoryTestPolicy(env).enabled && (!statement || statement.current());
  return Object.freeze({ async auditHistory(input) {
    if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
    const parsed = inputSchema.safeParse(input); if (!parsed.success) return rewardsDenied("INVALID_REQUEST");
    if (busy) return Object.freeze({ ...rewardsDenied("UNAVAILABLE"), reason: "AUDIT_ALREADY_RUNNING" });
    busy = true;
    try {
      need(readClient?.mode === "test" && readClient.apiVersion === SHOPPER_STRIPE_API_VERSION);
      const { binding, through } = parsed.data, started = time(clock()), cutoff = Date.parse(through);
      need(cutoff <= started && Date.parse(binding.historyStartsAt) <= cutoff, "CUTOFF_UNAVAILABLE");
      const setup = rehearsal === undefined ? null : rehearsalSchema.parse(rehearsal);
      if (setup) frozen(setup.inventory);
      const getLease = () => setup ? leaseSchema.parse(setup.readLease()) : null;
      const lease = getLease(); if (setup) need(lease.fixtureId === setup.fixtureId, "REHEARSAL_LEASE_INVALID");
      let requests = 0, lastObservedAt = started;
      const guard = () => {
        need(enabled(), "FEATURE_DISABLED"); const now = time(clock());
        need(now >= lastObservedAt && now - started <= SHOPPER_STRIPE_HISTORY_LIMITS.operationMs, "TIME_LIMIT"); lastObservedAt = now;
        if (setup) need(equal(getLease(), lease), "REHEARSAL_LEASE_INVALID"); return now;
      };
      async function read(method, ...args) {
        guard(); need(++requests <= SHOPPER_STRIPE_HISTORY_LIMITS.requests, "REQUEST_LIMIT");
        need(typeof readClient[method] === "function");
        const result = await readClient[method](...args); guard(); return result;
      }
      async function pages(method, params, prefix) {
        const all = [], seen = new Set(); let cursor;
        for (let page = 0; page < SHOPPER_STRIPE_HISTORY_LIMITS.pagesPerCollection; page++) {
          const result = await read(method, { ...params, ...(cursor ? { startingAfter: cursor } : {}) });
          need(result?.object === "list" && typeof result.has_more === "boolean" && Array.isArray(result.data) &&
            result.data.length <= SHOPPER_STRIPE_HISTORY_LIMITS.pageSize, "PAGINATION_INVALID");
          need(!result.has_more || result.data.length > 0, "PAGINATION_INVALID");
          for (const item of result.data) {
            const itemId = id(prefix).parse(item?.id); need(!seen.has(itemId), "PAGINATION_INVALID"); seen.add(itemId); all.push(item);
            need(all.length <= SHOPPER_STRIPE_HISTORY_LIMITS.objectsPerCollection, "HISTORY_TOO_LARGE");
          }
          if (!result.has_more) {
            need(result.total_count === undefined || result.total_count === all.length, "PAGINATION_INVALID"); return all;
          }
          cursor = all.at(-1).id;
        }
        reject("PAGINATION_INCOMPLETE");
      }
      record(await read("retrieveAccount"), "account", binding.stripeAccountId, false);
      const customer = record(await read("retrieveCustomer", binding.customerId), "customer", binding.customerId);
      need(iso(customer.created, cutoff) >= binding.historyStartsAt, "HISTORY_SCOPE_MISMATCH");
      need(customer.balance === 0 && (customer.cash_balance == null) &&
        (customer.invoice_credit_balance == null || Object.values(customer.invoice_credit_balance).every(value => value === 0)), "UNSUPPORTED_CREDIT_BALANCE");
      const subscriptions = await pages("listSubscriptions", { customerId: binding.customerId }, "sub");
      inventoryEqual(subscriptions.map(value => value.id), [binding.subscriptionId]);
      const subscription = record(await read("retrieveSubscription", binding.subscriptionId), "subscription", binding.subscriptionId);
      noConnect(subscription); need(subscription.customer === binding.customerId &&
        iso(subscription.created, cutoff) >= binding.historyStartsAt, "HISTORY_SCOPE_MISMATCH");
      for (const value of subscriptions) record(value, "subscription", binding.subscriptionId);
      const price = record(await read("retrievePrice", binding.priceId), "price", binding.priceId);
      need(price.type === "recurring" && price.product === binding.productId); currency.parse(price.currency); money.parse(price.unit_amount);
      async function checkClock() {
        if (!setup) return;
        const value = record(await read("retrieveTestClock", setup.testClockId), "test_helpers.test_clock", setup.testClockId);
        need(value.status === "ready" && value.frozen_time === setup.frozenTime && value.frozen_time * 1000 <= cutoff &&
          customer.test_clock === setup.testClockId && subscription.test_clock === setup.testClockId, "TEST_CLOCK_UNAVAILABLE");
      }
      await checkClock();
      const invoices = await pages("listInvoices", { customerId: binding.customerId }, "in");
      if (statement) {
        need(statement.validate({ customer, subscription, price, invoices }));
        need(statement.validate({ customer, subscription: subscriptions[0], price, invoices }));
      }
      const charges = await pages("listCharges", { customerId: binding.customerId }, "ch");
      const chargesById = new Map(charges.map(value => [value.id, value])), usedCharges = new Set(), allRefunds = [], events = [], timingEvidence = [];
      const invoicesSeen = new Map(), chargesSeen = new Map(), refundsSeen = new Map(), allocationsSeen = new Map();
      let missingRefundWitness = false;
      for (const listed of invoices) {
        const invoice = record(await read("retrieveInvoice", listed.id), "invoice", listed.id);
        need(equal(pick(invoice, invoiceKeys), pick(listed, invoiceKeys)), "HISTORY_CHANGED");
        invoicesSeen.set(invoice.id, pick(invoice, invoiceKeys)); noConnect(invoice);
        const code = currency.parse(invoice.currency), paid = money.parse(invoice.amount_paid);
        need(invoice.customer === binding.customerId && invoice.status === "paid" &&
          ["subscription_create", "subscription_cycle"].includes(invoice.billing_reason) && invoice.collection_method === "charge_automatically" &&
          invoice.parent?.type === "subscription_details" && invoice.parent.subscription_details?.subscription === binding.subscriptionId &&
          invoice.amount_due === paid && invoice.total === paid && invoice.amount_remaining === 0 && invoice.amount_overpaid === 0 &&
          invoice.amount_shipping === 0 && invoice.starting_balance === 0 && [null, 0].includes(invoice.ending_balance) &&
          invoice.pre_payment_credit_notes_amount === 0 && invoice.post_payment_credit_notes_amount === 0 &&
          (invoice.amount_paid_off_stripe === undefined || invoice.amount_paid_off_stripe === 0) && invoice.latest_revision == null && invoice.from_invoice == null &&
          Array.isArray(invoice.total_discount_amounts) && invoice.total_discount_amounts.length === 0 &&
          Array.isArray(invoice.total_taxes) && invoice.total_taxes.length === 0 && price.currency === code && price.unit_amount === paid);
        need(invoice.lines?.object === "list" && invoice.lines.has_more === false && invoice.lines.data?.length === 1);
        const line = invoice.lines.data[0];
        need(line.object === "line_item" && line.livemode === false && line.currency === code && line.amount === paid && line.quantity === 1 &&
          line.pricing?.type === "price_details" && line.pricing.price_details?.price === binding.priceId && line.pricing.price_details?.product === binding.productId &&
          line.parent?.type === "subscription_item_details" && line.parent.subscription_item_details?.proration === false &&
          (line.invoice === undefined || line.invoice === invoice.id) &&
          (line.parent.subscription_item_details.subscription === undefined || line.parent.subscription_item_details.subscription === binding.subscriptionId) &&
          (line.quantity_decimal === undefined || typeof line.quantity_decimal === "string" && /^1(?:\.0{1,12})?$/.test(line.quantity_decimal)));
        const allocations = await pages("listInvoicePaymentsPage", { invoiceId: invoice.id }, "inpay");
        need(allocations.length === 1); const allocation = allocations[0];
        record(allocation, "invoice_payment", allocation.id); allocationsSeen.set(invoice.id, allocations);
        need(allocation.invoice === invoice.id && allocation.status === "paid" && allocation.amount_paid === paid && allocation.amount_requested === paid &&
          allocation.currency === code && allocation.payment?.type === "payment_intent");
        const intentId = id("pi").parse(allocation.payment.payment_intent);
        const intent = record(await read("retrievePaymentIntent", intentId), "payment_intent", intentId); noConnect(intent);
        need(intent.customer === binding.customerId && intent.status === "succeeded" && intent.currency === code && intent.amount_received === paid &&
          intent.amount === paid && intent.amount_capturable === 0 && ["automatic", "automatic_async"].includes(intent.capture_method));
        const chargeId = id("ch").parse(intent.latest_charge), charge = record(await read("retrieveCharge", chargeId), "charge", chargeId); noConnect(charge);
        if (statement) need(allocation.is_default === true && equal(intent.payment_method_types, ["card"]) &&
          charge.refunded === (charge.amount_refunded === paid));
        need(!usedCharges.has(chargeId) && chargesById.has(chargeId), "HISTORY_SCOPE_MISMATCH"); usedCharges.add(chargeId);
        need(equal(chargeSnapshot(charge), chargeSnapshot(chargesById.get(chargeId))), "HISTORY_CHANGED");
        chargesSeen.set(chargeId, chargeSnapshot(charge));
        need(charge.customer === binding.customerId && charge.payment_intent === intentId && charge.currency === code && charge.status === "succeeded" &&
          charge.paid === true && charge.captured === true && charge.disputed === false && charge.review == null && charge.failure_code == null &&
          charge.failure_balance_transaction == null && charge.amount === paid && charge.amount_captured === paid &&
          Number.isInteger(charge.amount_refunded) && charge.amount_refunded >= 0 && charge.amount_refunded <= paid && charge.payment_method_details?.type === "card");
        const allocationPaidAt = iso(allocation.status_transitions?.paid_at, cutoff), invoicePaidAt = iso(invoice.status_transitions?.paid_at, cutoff),
          chargeCreatedAt = iso(charge.created, cutoff), invoiceCreatedAt = iso(invoice.created, cutoff);
        let settledAt;
        if (setup) {
          // Real test-clock Billing resources use simulated invoice time while
          // the associated captured Charge can use actual provider time. This
          // declared-fixture path records the provider's SIMULATED invoice paid
          // timestamp; it does not backdate a real payment or claim a wall-clock
          // settlement time. All resources remain exactly linked and test-only.
          need(invoice.test_clock === setup.testClockId && invoiceCreatedAt <= invoicePaidAt &&
            invoicePaidAt <= allocationPaidAt && allocationPaidAt <= new Date(setup.frozenTime * 1000).toISOString(), "TEST_CLOCK_TIMING_UNAVAILABLE");
          settledAt = invoicePaidAt;
        } else {
          need(allocationPaidAt === invoicePaidAt && allocationPaidAt >= chargeCreatedAt && allocationPaidAt >= invoiceCreatedAt);
          settledAt = allocationPaidAt;
        }
        need(settledAt >= binding.historyStartsAt);
        timingEvidence.push({ paymentRef: chargeId, basis: setup ? "SIMULATED_INVOICE_PAID_AT" : "MATCHED_PROVIDER_PAID_AT",
          invoicePaidAt, allocationPaidAt, chargeCreatedAt });
        const payment = { externalEventId: `payment:${chargeId}`, paymentRef: chargeId, kind: "PAYMENT", currency: code.toUpperCase(),
          amountMinor: paid, settledAt, originalPaymentExternalEventId: null }; events.push(payment);
        const refunds = await pages("listRefunds", { chargeId }, "re"); let refunded = 0;
        for (const listedRefund of refunds) {
          const refund = record(await read("retrieveRefund", listedRefund.id), "refund", listedRefund.id, false); noConnect(refund);
          need(equal(pick(refund, refundKeys), pick(listedRefund, refundKeys)), "HISTORY_CHANGED");
          need(refund.livemode === undefined || refund.livemode === false); refundsSeen.set(refund.id, pick(refund, refundKeys)); allRefunds.push(refund.id);
          need(refund.status === "succeeded" && refund.source_transfer_reversal == null && refund.transfer_reversal == null && refund.failure_balance_transaction == null &&
            refund.charge === chargeId && refund.payment_intent === intentId && refund.currency === code && (refund.customer == null || refund.customer === binding.customerId));
          refunded += money.parse(refund.amount); need(refunded <= paid);
          if (statement) {
            need(iso(refund.created, cutoff) >= settledAt);
            continue;
          }
          const witness = setup?.inventory.refunds.find(item => item.refundId === refund.id);
          if (!witness) { missingRefundWitness = true; continue; }
          const event = record(await read("retrieveEvent", witness.creationEventId), "event", witness.creationEventId);
          const snapshot = event.data?.object;
          need(SHOPPER_STRIPE_REFUND_WITNESS_VERSIONS.includes(event.api_version) && !event.account && !event.context && event.type === "refund.created" &&
            snapshot?.object === "refund" && snapshot.id === refund.id && snapshot.status === "succeeded" &&
            (snapshot.livemode === undefined || snapshot.livemode === false) &&
            ["charge", "payment_intent", "amount", "currency", "created", "status"].every(key => snapshot[key] === refund[key]), "REFUND_SETTLEMENT_UNPROVEN");
          noConnect(snapshot);
          need(snapshot.failure_balance_transaction == null && snapshot.source_transfer_reversal == null && snapshot.transfer_reversal == null &&
            (snapshot.customer == null || snapshot.customer === binding.customerId), "REFUND_SETTLEMENT_UNPROVEN");
          const refundedAt = iso(refund.created, cutoff);
          // Event created is an observation timestamp. The immutable snapshot
          // must already have succeeded; a later status update cannot supply a
          // guessed historical settledAt for an initially pending refund.
          need(refundedAt >= settledAt && refundedAt >= chargeCreatedAt && seconds.parse(event.created) * 1000 >= Date.parse(refundedAt) && event.created * 1000 <= cutoff &&
            event.created * 1000 <= guard(), "REFUND_SETTLEMENT_UNPROVEN");
          events.push({ externalEventId: `refund:${refund.id}`, paymentRef: chargeId, kind: "REFUND", currency: code.toUpperCase(),
            amountMinor: refund.amount, settledAt: refundedAt, originalPaymentExternalEventId: payment.externalEventId });
        }
        need(refunded === charge.amount_refunded, "REFUND_TOTAL_MISMATCH");
      }
      inventoryEqual([...usedCharges], charges.map(value => value.id));
      if (setup) {
        inventoryEqual(invoices.map(value => value.id), setup.inventory.invoiceIds);
        inventoryEqual(charges.map(value => value.id), setup.inventory.chargeIds);
        inventoryEqual(allRefunds, setup.inventory.refunds.map(value => value.refundId));
        inventoryEqual(setup.inventory.refunds.map(value => value.creationEventId), [...new Set(setup.inventory.refunds.map(value => value.creationEventId))]);
        need(!missingRefundWitness, "REFUND_SETTLEMENT_UNPROVEN");
      }
      // A second enumeration detects observed drift; it does not prove an atomic
      // Stripe snapshot. Only the isolated owner-controlled lease gives the
      // finite declared rehearsal its additional coverage assertion.
      async function finalCheck() {
        await checkClock();
        const latestCustomer = record(await read("retrieveCustomer", binding.customerId), "customer", binding.customerId);
        need(equal(pick(latestCustomer, ["created", "test_clock", "balance", "invoice_credit_balance", "cash_balance"]),
          pick(customer, ["created", "test_clock", "balance", "invoice_credit_balance", "cash_balance"])), "HISTORY_CHANGED");
        const latestSubs = await pages("listSubscriptions", { customerId: binding.customerId }, "sub");
        inventoryEqual(latestSubs.map(value => value.id), [binding.subscriptionId]);
        for (const value of latestSubs) need(equal(pick(value, ["id", "object", "livemode", "customer", "created", "test_clock", "status"]),
          pick(subscription, ["id", "object", "livemode", "customer", "created", "test_clock", "status"])), "HISTORY_CHANGED");
        const latestInvoices = await pages("listInvoices", { customerId: binding.customerId }, "in");
        if (statement) need(statement.validate({ customer: latestCustomer, subscription: latestSubs[0], price, invoices: latestInvoices }));
        inventoryEqual(latestInvoices.map(value => value.id), [...invoicesSeen.keys()]);
        for (const value of latestInvoices) {
          need(equal(pick(value, invoiceKeys), invoicesSeen.get(value.id)), "HISTORY_CHANGED");
          need(equal(await pages("listInvoicePaymentsPage", { invoiceId: value.id }, "inpay"), allocationsSeen.get(value.id)), "HISTORY_CHANGED");
        }
        const latestCharges = await pages("listCharges", { customerId: binding.customerId }, "ch");
        inventoryEqual(latestCharges.map(value => value.id), [...chargesSeen.keys()]);
        for (const value of latestCharges) {
          need(equal(chargeSnapshot(value), chargesSeen.get(value.id)), "HISTORY_CHANGED");
          const latestRefunds = await pages("listRefunds", { chargeId: value.id }, "re");
          inventoryEqual(latestRefunds.map(item => item.id), [...refundsSeen.values()].filter(item => item.charge === value.id).map(item => item.id));
          for (const refund of latestRefunds) need(equal(pick(refund, refundKeys), refundsSeen.get(refund.id)), "HISTORY_CHANGED");
        }
        guard();
      }
      await finalCheck();
      if (statement) {
        need(events.length > 0 && new Set(allRefunds).size === allRefunds.length);
        const entries = events.map(({ amountMinor, settledAt }) => ({ kind: "PAYMENT", amountMinor, occurredAt: settledAt }));
        for (const refund of refundsSeen.values()) {
          entries.push({ kind: "REFUND", amountMinor: refund.amount, occurredAt: iso(refund.created, cutoff) });
        }
        entries.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.kind.localeCompare(a.kind));
        return frozen({ ok: true, entries });
      }
      events.sort((a, b) => a.settledAt.localeCompare(b.settledAt) || (a.kind === b.kind ? a.externalEventId.localeCompare(b.externalEventId) : a.kind === "PAYMENT" ? -1 : 1));
      need(new Set(events.map(value => value.externalEventId)).size === events.length);
      const observedThrough = new Date(guard()).toISOString();
      const dto = frozen({ ok: true, source: "STRIPE_TEST", apiVersion: SHOPPER_STRIPE_API_VERSION, shopperId: binding.shopperId,
        externalAccountRef: `${binding.stripeAccountId}:${binding.customerId}`, historyStartsAt: binding.historyStartsAt, through,
        cutoffInclusive: true, binding: { ...binding }, coverage: setup ? "TEST_REHEARSAL_COMPLETE" : "AUDITED_UNRECONCILED",
        ...(setup ? { fixtureId: setup.fixtureId } : {}),
        scope: setup ? "ISOLATED_DECLARED_TEST_SUBSCRIPTION" : "ENUMERATED_CUSTOMER_SUBSCRIPTION", events, timingEvidence,
        observedFrom: new Date(started).toISOString(), observedThrough, requestCount: requests,
        resourceCounts: { subscriptions: subscriptions.length, invoices: invoices.length, charges: charges.length, refunds: allRefunds.length },
        limitations: setup ? ["NOT_AN_ATOMIC_PROVIDER_SNAPSHOT", "NOT_PRODUCTION_LIFETIME_PROOF", "TEST_CLOCK_PAYMENT_TIMESTAMPS_ARE_SIMULATED", "MIXED_TEST_CLOCK_AND_PROVIDER_TIME"] :
          ["NO_TRUSTED_ISOLATED_TEST_LEASE", "NOT_AN_ATOMIC_PROVIDER_SNAPSHOT", ...(missingRefundWitness ? ["REFUND_SETTLEMENT_UNPROVEN"] : [])] });
      if (!setup) return dto;
      const evidence = Object.freeze({});
      const valid = () => {
        const now = guard(); return now >= Date.parse(observedThrough) && now - Date.parse(observedThrough) <= SHOPPER_STRIPE_HISTORY_LIMITS.evidenceAgeMs;
      };
      proofs.set(evidence, { dto, valid, revalidate: async () => { need(valid(), "EVIDENCE_EXPIRED"); await finalCheck(); need(valid(), "EVIDENCE_EXPIRED"); } });
      return Object.freeze({ ...dto, evidence });
    } catch (error) {
      const reasons = ["UNSUPPORTED_HISTORY", "CUTOFF_UNAVAILABLE", "HISTORY_SCOPE_MISMATCH", "UNSUPPORTED_CREDIT_BALANCE", "REHEARSAL_LEASE_INVALID",
        "TIME_LIMIT", "REQUEST_LIMIT", "PAGINATION_INVALID", "PAGINATION_INCOMPLETE", "HISTORY_TOO_LARGE", "DECLARED_INVENTORY_MISMATCH", "TEST_CLOCK_UNAVAILABLE",
        "HISTORY_CHANGED", "REFUND_SETTLEMENT_UNPROVEN", "REFUND_TOTAL_MISMATCH", "TEST_CLOCK_TIMING_UNAVAILABLE"];
      return Object.freeze({ ...rewardsDenied(enabled() ? "UNAVAILABLE" : "FEATURE_DISABLED"), reason: reasons.includes(error?.reason) ? error.reason : "UNSUPPORTED_HISTORY" });
    } finally { busy = false; }
  } });
}
