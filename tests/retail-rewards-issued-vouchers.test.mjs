import assert from "node:assert/strict";
import test from "node:test";
import { issuedVoucherPage, issuedVoucherState } from "../lib/retail-rewards/shopper-ui.mjs";
import { createShopperMobilePreview } from "./fixtures/shopper-mobile-preview.mjs";

const sunday = new Date("2026-11-22T22:59:59.999Z");
const monday = new Date("2026-11-22T23:00:00.000Z"); // Midnight in Malta.
function sampleClaims() {
  return createShopperMobilePreview({ clock: () => sunday, delayMs: 0 }).loadSampleWallet().claims;
}

test("issued vouchers keep server order within each group and leave the wallet unchanged", () => {
  const [multi, single, redeemed, expired, reversed, unavailable] = sampleClaims();
  const claims = [reversed, single, unavailable, redeemed, multi, expired];
  const before = structuredClone(claims);
  assert.deepEqual(issuedVoucherPage(claims, "   ", sunday), {
    ready: [{ claim: single, state: "READY" }, { claim: multi, state: "READY" }],
    receipts: [{ claim: reversed, state: "REVERSED" }, { claim: redeemed, state: "REDEEMED" }],
    unavailable: [{ claim: unavailable, state: "UNAVAILABLE" }, { claim: expired, state: "EXPIRED" }]
  });
  assert.deepEqual(claims, before);
});

test("local midnight lifts a weekday restriction only for a server-ready voucher", () => {
  const [ready] = sampleClaims();
  const restricted = { ...ready, terms: { ...ready.terms, eligibleWeekdays: [1] } };
  const blocked = { ...restricted, status: "UNAVAILABLE" };
  assert.equal(issuedVoucherState(restricted, sunday), "OFF_DAY");
  assert.equal(issuedVoucherState(blocked, sunday), "OFF_DAY");
  assert.equal(issuedVoucherState(restricted, monday), "READY");
  assert.equal(issuedVoucherState(blocked, monday), "UNAVAILABLE");
});

test("expiry takes effect at the claim deadline and takes precedence over restricted days", () => {
  const [ready] = sampleClaims();
  const timed = { ...ready, expiresAt: monday.toISOString() };
  assert.equal(issuedVoucherState(timed, sunday), "READY");
  assert.equal(issuedVoucherState(timed, monday), "EXPIRED");
  assert.equal(issuedVoucherState({ ...ready, status: "EXPIRED" }, sunday), "EXPIRED");
  assert.equal(issuedVoucherState({ ...timed, terms: { ...timed.terms, eligibleWeekdays: [7] } }, monday), "EXPIRED");
});

test("receipts survive expiry, off-days, spent uses and restored uses after reversal", () => {
  const receipts = sampleClaims().filter(claim => claim.receipt).map(claim => ({
    ...claim, expiresAt: sunday.toISOString(), terms: { ...claim.terms, eligibleWeekdays: [1] }
  }));
  assert.deepEqual(issuedVoucherPage(receipts, "", sunday), {
    ready: [], unavailable: [],
    receipts: [{ claim: receipts[0], state: "REDEEMED" }, { claim: receipts[1], state: "REVERSED" }]
  });
});

test("only known positive usage allows checkout, with a separate state for known zero", () => {
  const [ready, single] = sampleClaims();
  const missing = { ...ready, usage: undefined };
  const exhausted = { ...single, usage: { ...single.usage, used: 1, remaining: 0 } };
  const restricted = { ...ready, id: "demo-monday", terms: { ...ready.terms, eligibleWeekdays: [1] } };
  assert.deepEqual(issuedVoucherPage([missing, exhausted, restricted], "", sunday), {
    ready: [], receipts: [],
    unavailable: [
      { claim: missing, state: "UNAVAILABLE" },
      { claim: exhausted, state: "EXHAUSTED" },
      { claim: restricted, state: "OFF_DAY" }
    ]
  });
  assert.equal(issuedVoucherState({ ...exhausted, status: "UNAVAILABLE" }, sunday), "UNAVAILABLE");
  assert.equal(issuedVoucherState({ ...ready, usage: { ...ready.usage, remaining: 0 } }, sunday), "UNAVAILABLE");
});

test("search matches only shop names and offer titles across groups, ignoring case, accents and outer spaces", () => {
  const [ready, , redeemed, expired] = sampleClaims();
  const shop = { ...ready.shop, name: "Café Central" };
  const current = { ...ready, shop };
  const receipt = { ...redeemed, shop, terms: { ...redeemed.terms, title: "Lunch for two" } };
  const past = { ...expired, terms: { ...expired.terms, title: "Lunch for two" } };
  const claims = [current, receipt, past];
  const before = structuredClone(claims);
  assert.deepEqual(issuedVoucherPage(claims, "  cAFE  ", sunday), {
    ready: [{ claim: current, state: "READY" }],
    receipts: [{ claim: receipt, state: "REDEEMED" }], unavailable: []
  });
  assert.deepEqual(issuedVoucherPage(claims, "  LÚNCH ", sunday), {
    ready: [], receipts: [{ claim: receipt, state: "REDEEMED" }],
    unavailable: [{ claim: past, state: "EXPIRED" }]
  });
  for (const query of [current.id, receipt.receipt.id, receipt.receipt.shopName, receipt.receipt.offerTitle, past.terms.description]) {
    assert.deepEqual(issuedVoucherPage(claims, query, sunday), { ready: [], receipts: [], unavailable: [] }, query);
  }
  assert.deepEqual(claims, before);
});
