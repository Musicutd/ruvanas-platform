import { fixture as eventFixture, NOW, ON as EVENT_ON, BINDING } from "./rewards-stripe-test-fixture.mjs";
import { createShopperStripeHistoryAdapter, SHOPPER_STRIPE_HISTORY_LIMITS } from "../../lib/retail-rewards/shopper-stripe-history-adapter.mjs";

// Synthetic fixtures only: no keys, payments, customer records or network calls.
export const HISTORY_ON = { ...EVENT_ON, RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED: "true" };
export { NOW };
export function historyFixture({ secondPayment = true, refund = true, pageSize = 10, rehearsal = true } = {}) {
  const first = eventFixture({ refund }).values;
  first.subscription.created = Date.parse("2026-01-02T00:00:00.000Z") / 1000;
  first.subscription.test_clock = "clock_One";
  const values = { account: first.account, customer: { id: "cus_One", object: "customer", livemode: false, balance: 0,
    created: Date.parse("2026-01-01T00:00:00.000Z") / 1000, test_clock: "clock_One" },
    subscription: first.subscription, price: first.price,
    clock: { id: "clock_One", object: "test_helpers.test_clock", livemode: false, status: "ready", frozen_time: Date.parse("2026-11-28T00:00:00.000Z") / 1000 },
    invoices: [first.invoice], charges: [first.charge], refunds: refund ? [first.refund] : [], intents: [first.intent],
    allocations: [...first.payments.data], events: refund ? [first.event] : [] };
  if (secondPayment) {
    const second = eventFixture().values;
    const replace = value => JSON.parse(JSON.stringify(value).replaceAll("in_One", "in_Two").replaceAll("il_One", "il_Two")
      .replaceAll("pi_One", "pi_Two").replaceAll("ch_One", "ch_Two").replaceAll("inpay_One", "inpay_Two"));
    const invoice = replace(second.invoice), charge = replace(second.charge), allocation = replace(second.payments.data[0]);
    invoice.created += 86400 * 5; invoice.status_transitions.paid_at += 86400 * 5;
    charge.created += 86400 * 5; allocation.status_transitions.paid_at += 86400 * 5;
    values.invoices.unshift(invoice); values.charges.unshift(charge); values.intents.unshift(replace(second.intent)); values.allocations.unshift(allocation);
  }
  for (const invoice of values.invoices) invoice.test_clock = "clock_One";
  const calls = [], state = { now: new Date(NOW), generation: "1", writesStopped: true, hook: null };
  const clone = value => structuredClone(value);
  const retrieve = key => async (...args) => { calls.push([key, ...args]); if (state.hook) await state.hook(key, args);
    const value = values[key]; return clone(Array.isArray(value) ? value.find(item => item.id === args[0]) : value); };
  const paged = (key, filter) => async args => {
    calls.push([`list:${key}`, args]); if (state.hook) await state.hook(`list:${key}`, [args]);
    const collection = filter ? values[key].filter(value => filter(value, args)) : values[key];
    const start = args.startingAfter ? collection.findIndex(value => value.id === args.startingAfter) + 1 : 0;
    const data = collection.slice(start, start + pageSize); return clone({ object: "list", has_more: start + data.length < collection.length, data });
  };
  const client = { mode: "test", apiVersion: "2026-11-18.endive", retrieveAccount: retrieve("account"), retrieveCustomer: retrieve("customer"),
    retrieveSubscription: retrieve("subscription"), retrievePrice: retrieve("price"), retrieveTestClock: retrieve("clock"),
    retrieveInvoice: retrieve("invoices"), retrieveCharge: retrieve("charges"), retrieveRefund: retrieve("refunds"),
    retrievePaymentIntent: retrieve("intents"), retrieveEvent: retrieve("events"),
    listInvoices: paged("invoices"), listCharges: paged("charges"), listRefunds: paged("refunds", (value, args) => value.charge === args.chargeId),
    listInvoicePaymentsPage: paged("allocations", (value, args) => value.invoice === args.invoiceId),
    listSubscriptions: async args => { calls.push(["list:subscriptions", args]); if (state.hook) await state.hook("list:subscriptions", [args]);
      return { object: "list", has_more: false, data: [clone(values.subscription)] }; } };
  const setup = { fixtureId: "fixture-one", testClockId: "clock_One", frozenTime: values.clock.frozen_time,
    inventory: { invoiceIds: values.invoices.map(value => value.id), chargeIds: values.charges.map(value => value.id),
      refunds: refund ? [{ refundId: "re_One", creationEventId: "evt_One" }] : [] },
    readLease: () => ({ fixtureId: "fixture-one", generation: state.generation, writesStopped: state.writesStopped }) };
  const request = { binding: { ...BINDING }, through: NOW.toISOString() };
  const create = (env = HISTORY_ON) => createShopperStripeHistoryAdapter({ env, readClient: client, clock: () => state.now, ...(rehearsal ? { rehearsal: setup } : {}) });
  return { values, calls, state, client, setup, request, create, audit: (env = HISTORY_ON) => create(env).auditHistory(request), limits: SHOPPER_STRIPE_HISTORY_LIMITS };
}
