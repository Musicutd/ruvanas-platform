import test from "node:test";
import assert from "node:assert/strict";
import { safeCheckoutResult } from "../lib/retail-rewards/checkout-dtos.mjs";
import { staffRedeemSchema } from "../lib/retail-rewards/checkout-contracts.mjs";
import { safeReportingResult } from "../lib/retail-rewards/reporting-dtos.mjs";
import { buildReportingCsv, REPORT_CSV_HEADERS, CLAIMS_CSV_HEADERS } from "../lib/retail-rewards/reporting-csv.mjs";
import { fixture, NOW } from "./fixtures/rewards-checkout.mjs";
import { freeMerchantParticipation } from "./fixtures/rewards-free-merchant.mjs";

// Monetary discounts and paid shopper membership history are legitimate.
// The removed business model is a platform charge on a shop redemption.
const prohibitedFields = Object.freeze({ redemptionFeeMinor: 50, commissionAmountMinor: 150,
  takeRateBps: 500, performanceFeeMinor: 250, feeMinor: 0 });
const prohibitedKey = /fee|commission|take.?rate/i;
function assertNoFeeFields(value) {
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    assert.doesNotMatch(key, prohibitedKey, `Redemption/report includes ${key}`);
    assertNoFeeFields(nested);
  }
}
function report(receipt) {
  return { ok: true, view: "REDEMPTIONS", claims: [], location: { id: "shop-one", name: receipt.shopName },
    filters: { fromDate: "2026-11-14", toDate: "2026-11-14", timezone: "Europe/Malta" },
    window: { fromInclusive: "2026-11-13T23:00:00.000Z", toExclusive: "2026-11-14T23:00:00.000Z" },
    asOf: NOW.toISOString(), checkedAt: new Date(+NOW + 2000).toISOString(),
    summary: { issued: 1, successfulUses: 1, correctedUses: 0, netUses: 1 },
    receipts: [{ id: receipt.id, redeemedAt: receipt.redeemedAt, offerTitle: receipt.offerTitle,
      revision: receipt.revision, shopName: receipt.shopName, campaignAssociation: null,
      status: "REDEEMED", correction: null }],
    page: 1, hasMore: false, totalRows: 1, exportAllowed: true };
}
async function redeemedFreeShop() {
  const f = fixture();
  f.data.participations = [freeMerchantParticipation(f.data.grants[0])]; f.data.grants = [];
  f.context.membership.organisation.subscription = null;
  f.data.organisations[0].subscription = null;
  const redeemed = await f.service.redeem(f.input);
  assert.equal(redeemed.ok, true);
  return { f, redeemed };
}

test("free-shop redemption records the actual discount without a platform fee or commission", async () => {
  const { f, redeemed } = await redeemedFreeShop();
  assert.equal(redeemed.receipt.eligibleSpendMinor, 5001);
  assert.equal(redeemed.receipt.discountMinor, 500);
  assert.equal(redeemed.receipt.currency, "EUR");
  assert.equal(f.data.receipts.length, 1);
  assertNoFeeFields(f.data.receipts[0]);
  assertNoFeeFields(redeemed);
  assert.deepEqual(safeCheckoutResult("redeem", redeemed), redeemed);
  assert.equal(f.data.organisations[0].subscription, null);
  assert.equal(f.data.stripeAttempts.length, 0);
  assert.equal(f.data.stripeMemberships.length, 0);
});

test("redemption requests and receipt responses reject fee and take-rate fields, including zero-value stubs", async () => {
  const { f, redeemed } = await redeemedFreeShop();
  for (const [key, value] of Object.entries(prohibitedFields)) {
    assert.equal(staffRedeemSchema.safeParse({ ...f.input, [key]: value }).success, false, key);
    assert.equal(safeCheckoutResult("redeem", { ...redeemed, [key]: value }), null, key);
    assert.equal(safeCheckoutResult("redeem", { ...redeemed, receipt: { ...redeemed.receipt, [key]: value } }), null, key);
  }
});

test("merchant report and CSV expose redemption counts without platform fee amounts or fee columns", async () => {
  const { redeemed } = await redeemedFreeShop(), value = report(redeemed.receipt);
  assert.deepEqual(safeReportingResult("report", value), value);
  assert.deepEqual(safeReportingResult("exportReport", value), value);
  assertNoFeeFields(value);
  for (const heading of [...REPORT_CSV_HEADERS, ...CLAIMS_CSV_HEADERS]) assert.doesNotMatch(heading, prohibitedKey);
  const csv = buildReportingCsv(value);
  assert.equal(typeof csv, "string");
  assert.doesNotMatch(csv.split("\r\n")[0], prohibitedKey);
  assert.ok(csv.includes(redeemed.receipt.id));
  assert.equal(value.summary.netUses, 1);
});

test("merchant report DTO and CSV fail closed if fee amounts or rates appear at any supported report level", async () => {
  const { redeemed } = await redeemedFreeShop(), value = report(redeemed.receipt);
  for (const [key, amount] of Object.entries(prohibitedFields)) {
    for (const mutate of [r => r[key] = amount, r => r.summary[key] = amount, r => r.receipts[0][key] = amount]) {
      const injected = structuredClone(value); mutate(injected);
      assert.equal(safeReportingResult("report", injected), null, key);
      assert.equal(safeReportingResult("exportReport", injected), null, key);
      assert.equal(buildReportingCsv(injected), null, key);
    }
  }
});
