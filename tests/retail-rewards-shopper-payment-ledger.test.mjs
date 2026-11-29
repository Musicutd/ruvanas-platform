import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { shopperPaymentEventInput, shopperPaymentBindingInput, readShopperPaymentLedgerPolicy,
  paymentEventDigest, paymentHistoryDigest, SHOPPER_PAYMENT_MAX_EVENTS } from "../lib/retail-rewards/shopper-payment-ledger-contracts.mjs";
import { createShopperPaymentLedgerService } from "../lib/retail-rewards/shopper-payment-ledger-service.mjs";

const ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true" };
const NOW = new Date("2026-11-29T12:00:00.000Z");
const payment = extra => ({ externalEventId: "evt:one", paymentRef: "payment.one", kind: "PAYMENT", currency: "EUR",
  amountMinor: 1500, settledAt: "2026-11-20T12:00:00.000Z", originalPaymentEventId: null, ...extra });
const binding = { shopperId: "shopper-one", source: "TEST_PROVIDER", externalAccountRef: "acct:one", historyStartsAt: "2026-01-01T00:00:00.000Z" };

test("payment evidence remains independently closed unless all exact parent/ledger flags permit it", () => {
  assert.equal(readShopperPaymentLedgerPolicy(ON).enabled, true);
  assert.equal(readShopperPaymentLedgerPolicy({}).enabled, false);
  for (const key of Object.keys(ON)) for (const value of [undefined, "false", "TRUE", "1", true, " true "]) {
    assert.equal(readShopperPaymentLedgerPolicy({ ...ON, [key]: value }).enabled, false);
  }
});

test("settled evidence rejects malformed money, dates, linkage and client-supplied proof fields", () => {
  assert.equal(shopperPaymentEventInput.safeParse(payment()).success, true);
  assert.equal(shopperPaymentBindingInput.safeParse(binding).success, true);
  for (const patch of [{ amountMinor: 0 }, { amountMinor: -1 }, { amountMinor: 1.5 }, { amountMinor: 100000001 },
    { currency: "XXX" }, { settledAt: "2026-02-30T12:00:00.000Z" }, { settledAt: "2026-11-20T12:00:00Z" },
    { kind: "REFUND" }, { originalPaymentEventId: "payment-one" }, { status: "PENDING" },
    { verified: true }, { shopperId: "other" }, { externalEventId: "https://external.example/secret" }]) {
    assert.equal(shopperPaymentEventInput.safeParse(payment(patch)).success, false, JSON.stringify(patch));
  }
  for (const patch of [{ organisationId: "merchant" }, { source: "A" }, { externalAccountRef: "contains spaces" }, { email: "x@example.invalid" }])
    assert.equal(shopperPaymentBindingInput.safeParse({ ...binding, ...patch }).success, false);
});

test("manifest digest is order independent but detects changed/omitted events and forbids duplicates", () => {
  const a = payment(), b = payment({ externalEventId: "evt_two", paymentRef: "payment_two", amountMinor: 500 });
  assert.equal(paymentHistoryDigest([a, b]), paymentHistoryDigest([b, a]));
  assert.notEqual(paymentHistoryDigest([a, b]), paymentHistoryDigest([a]));
  assert.notEqual(paymentEventDigest(a), paymentEventDigest({ ...a, amountMinor: 1501 }));
  assert.throws(() => paymentHistoryDigest([a, a]));
  assert.throws(() => paymentHistoryDigest(Array(SHOPPER_PAYMENT_MAX_EVENTS + 1).fill(a)));
  assert.match(paymentHistoryDigest([]), /^[a-f0-9]{64}$/);
});

test("default-off methods never resolve authority or connect to a database", async () => {
  const forbidden = () => { throw new Error("Must not execute"); };
  const db = new Proxy({}, { get: forbidden });
  const service = createShopperPaymentLedgerService({ db, loadOperator: forbidden, loadShopper: forbidden, clock: forbidden });
  for (const method of ["bind", "append", "reconcile", "inspect"]) {
    const result = await service[method]({});
    assert.equal(result.code, "FEATURE_DISABLED");
  }
});

test("ordinary merchant/cashier roles and malformed operator authority cannot write a shopper ledger", async () => {
  let transactions = 0;
  const db = { $transaction: () => { transactions++; throw new Error("Unexpected transaction"); } };
  for (const role of ["OWNER", "ADMIN", "MANAGER", "VIEWER"]) {
    const service = createShopperPaymentLedgerService({ db, env: ON, clock: () => NOW,
      loadOperator: async () => ({ ok: true, userId: "user-one", sessionId: "session-one", role }) });
    assert.equal((await service.bind(binding)).code, "FORBIDDEN");
  }
  const noOperator = createShopperPaymentLedgerService({ db, env: ON, clock: () => NOW });
  assert.equal((await noOperator.bind(binding)).code, "UNAUTHENTICATED");
  assert.equal(transactions, 0);
});

test("shopper identity comes from the session; the inspect request cannot select another shopper", async () => {
  let checks = 0;
  const service = createShopperPaymentLedgerService({ env: ON, loadShopper: async () => { checks++; } });
  assert.equal((await service.inspect({ through: NOW.toISOString(), shopperId: "other" })).code, "INVALID_REQUEST");
  assert.equal(checks, 0);
});

test("changed authority or closed flags stop inside the transaction before any ledger write", async () => {
  for (const change of ["session", "role", "flag"]) {
    const env = { ...ON }; let checks = 0, touched = 0;
    const tx = new Proxy({}, { get() { touched++; throw new Error("Must not read/write ledger"); } });
    const db = { $transaction: operation => operation(tx) };
    const service = createShopperPaymentLedgerService({ db, env, clock: () => NOW, loadOperator: async () => {
      checks++;
      if (checks === 2 && change === "flag") env.RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED = "false";
      return { ok: true, userId: "actor", sessionId: checks === 2 && change === "session" ? "changed" : "session",
        role: checks === 2 && change === "role" ? "OWNER" : "SUPER_ADMIN" };
    } });
    const result = await service.bind(binding);
    assert.equal(result.ok, false);
    assert.equal(touched, 0);
  }
});

test("database and resolver failures are redacted; legacy savings runtime stays unwired", async () => {
  const service = createShopperPaymentLedgerService({ env: ON, loadOperator: async () => { throw Error("postgresql://secret@private/production"); } });
  const result = await service.bind(binding);
  assert.equal(result.code, "UNAVAILABLE"); assert.doesNotMatch(JSON.stringify(result), /secret|production/);
  const source = await readFile(new URL("../lib/retail-rewards/shopper-savings-service.mjs", import.meta.url), "utf8");
  assert.match(source, /payments: null/);
  assert.doesNotMatch(source, /shopper-payment-ledger/);
});

test("closure during the final authority await aborts instead of returning even an empty payment view", async () => {
  const env = { ...ON }; let checks = 0, commits = 0;
  const tx = { rewardShopperBillingBinding: { findUnique: async () => null } };
  const db = { $transaction: async operation => { const result = await operation(tx); commits++; return result; } };
  const service = createShopperPaymentLedgerService({ db, env, clock: () => NOW, loadShopper: async () => {
    if (++checks === 3) env.RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED = "false";
    return { ok: true, shopperId: "shopper-one", sessionId: "session-one", membershipId: "membership-one" };
  } });
  assert.equal((await service.inspect({ through: NOW.toISOString() })).code, "FEATURE_DISABLED");
  assert.equal(checks, 3); assert.equal(commits, 0);
});
