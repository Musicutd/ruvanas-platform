import test from "node:test";
import assert from "node:assert/strict";
import { offerTermsSchema, createOfferSchema, updateOfferSchema, offerTransitionSchema, validateOfferTerms, offerDisplayState } from "../lib/retail-rewards/offer-contracts.mjs";
import { validOfferWeekdays, offerWeekdayLabel, isOfferWeekday, limitCodeExpiryToOfferDay } from "../lib/retail-rewards/offer-weekdays.mjs";
import { confirmedRedemption } from "../lib/retail-rewards/receipt-contracts.mjs";

export const terms = () => ({ schemaVersion: 1, title: "10% off when you spend €50", description: "A reusable offer for our shop.", category: "HOME", type: "PERCENT_OFF", percentBps: 1000, amountMinor: null, buyQuantity: null, getQuantity: null, currency: "EUR", minimumSpendMinor: 5000, exclusions: "Gift cards", legalTerms: "Valid at participating locations during the offer dates.", combinable: false, startsAt: "2026-12-01T09:00:00.000Z", endsAt: "2026-12-31T19:00:00.000Z", timezone: "Europe/Malta", locationIds: ["shop-one"], usage: "REUSABLE", totalLimit: 1000, perShopperLimit: 10, perShopperDailyLimit: 1, pausedClaimsPolicy: "HONOUR_ISSUED" });

test("agreed percentage, reusable, fixed and buy/get offers validate without money rounding", () => {
  assert.equal(validateOfferTerms(terms()).ok, true);
  assert.equal(validateOfferTerms({ ...terms(), usage: "SINGLE_USE", perShopperLimit: 1 }).ok, true);
  assert.equal(validateOfferTerms({ ...terms(), type: "FIXED_AMOUNT", percentBps: null, amountMinor: 1299 }).ok, true);
  assert.equal(validateOfferTerms({ ...terms(), type: "BOGO", percentBps: null, buyQuantity: 1, getQuantity: 1 }).ok, true);
  assert.equal(offerTermsSchema.parse({ ...terms(), title: "  A coupon  " }).title, "A coupon");
});

test("rules reject fractional or conflicting values, invalid times and limit combinations", () => {
  for (const patch of [
    { percentBps: 10.5 }, { percentBps: 10001 }, { percentBps: 0 }, { amountMinor: 500 }, { percentBps: null },
    { minimumSpendMinor: -1 }, { minimumSpendMinor: 12.99 }, { currency: "XYZ" }, { minimumSpendMinor: Infinity },
    { endsAt: terms().startsAt }, { startsAt: "2026-02-30T10:00:00Z" }, { startsAt: "2026-12-01T10:00:00+01:00" },
    { timezone: "Not/AZone" }, { locationIds: [] }, { locationIds: ["shop-one", "shop-one"] },
    { locationIds: ["../shop"] }, { category: "<script>" }, { title: "\u0000bad" }, { legalTerms: " " },
    { totalLimit: 0 }, { perShopperLimit: 1001 }, { perShopperDailyLimit: 11 }, { usage: "SINGLE_USE" },
    { pausedClaimsPolicy: null }, { organisationId: "foreign" }, { approved: true }, { schemaVersion: 2 }
  ]) assert.equal(validateOfferTerms({ ...terms(), ...patch }).ok, false, JSON.stringify(patch));
});

test("legacy terms are unchanged and only unique ordered ISO weekdays can restrict an offer", () => {
  assert.deepEqual(offerTermsSchema.parse(terms()), terms());
  assert.equal(offerWeekdayLabel(terms()), "Every day");
  assert.equal(offerWeekdayLabel({ eligibleWeekdays: [1, 3, 5] }), "Mon, Wed, Fri");
  assert.equal(isOfferWeekday(terms(), new Date("2026-12-06T15:00:00Z")), true);
  for (const days of [[], [0], [8], [1, 1], [3, 2], [1.5], ["2"], null, "Mon", [1,2,3,4,5,6,7,7]]) {
    assert.equal(validOfferWeekdays(days), false);
    const invalid = { ...terms(), eligibleWeekdays: days };
    assert.equal(offerTermsSchema.safeParse(invalid).success, false);
    assert.equal(isOfferWeekday(invalid), false);
  }
  assert.equal(isOfferWeekday({ eligibleWeekdays: [1], timezone: "Bad/zone" }), false);
});

test("the selected dates must include time on an eligible local day, excluding the end instant", () => {
  const fri = { ...terms(), startsAt: "2026-12-04T08:00:00.000Z", endsAt: "2026-12-04T23:00:00.000Z" };
  assert.equal(validateOfferTerms({ ...fri, eligibleWeekdays: [5] }).ok, true);
  assert.equal(validateOfferTerms({ ...fri, eligibleWeekdays: [6] }).issues[0].field, "eligibleWeekdays");
  assert.equal(validateOfferTerms({ ...fri, endsAt: "2026-12-04T23:00:00.001Z", eligibleWeekdays: [6] }).ok, true);
  const sunday = { ...terms(), eligibleWeekdays: [7], startsAt: "2026-03-28T23:00:00.000Z", endsAt: "2026-03-29T22:00:00.000Z" };
  assert.equal(validateOfferTerms(sunday).ok, true);
  assert.equal(validateOfferTerms({ ...sunday, eligibleWeekdays: [1] }).ok, false);
});

test("local weekdays follow the offer time zone, including both repeated hours and short days", () => {
  const sunday = { timezone: "Europe/Malta", eligibleWeekdays: [7] };
  for (const time of ["2026-10-25T00:30:00Z","2026-10-25T01:30:00Z","2026-03-29T21:59:59Z"]) {
    assert.equal(isOfferWeekday(sunday, new Date(time)), true);
  }
  const mon = new Date("2026-03-29T22:00:00Z");
  assert.equal(isOfferWeekday(sunday, mon), false);
  assert.equal(isOfferWeekday({ ...sunday, timezone: "America/New_York" }, mon), true);
  const now = new Date(+mon - 60_000), expires = new Date(+mon + 240_000);
  assert.deepEqual(limitCodeExpiryToOfferDay(sunday, now, expires), mon);
  assert.deepEqual(limitCodeExpiryToOfferDay({ ...sunday, eligibleWeekdays: [1, 7] }, now, expires), expires);
  assert.deepEqual(limitCodeExpiryToOfferDay(sunday, mon, expires), mon);
});

test("receipt recovery uses the recorded instant even if a retry arrives on an excluded day", () => {
  const review = { terms: { ...terms(), eligibleWeekdays: [5] }, revision: 1, shopName: "Shop", offerTitle: "Ten percent",
    claimExpiresAt: "2026-12-05T05:00:00.000Z", tokenExpiresAt: "2026-12-04T23:03:00.000Z" };
  const receipt = { id: "receipt-one", revision: 1, shopName: "Shop", offerTitle: "Ten percent", currency: "EUR", reversal: null,
    redeemedAt: "2026-12-04T22:59:59.999Z", eligibleSpendMinor: 6000, discountMinor: 600 };
  assert.deepEqual(confirmedRedemption({ ok: true, receipt }, review, 6000), receipt);
  assert.equal(confirmedRedemption({ ok: true, receipt: { ...receipt, redeemedAt: "2026-12-04T23:00:00.000Z" } }, review, 6000), null);
});

test("requests reject untrusted authority and require optimistic versions", () => {
  assert.equal(createOfferSchema.safeParse({ terms: terms(), organisationId: "foreign" }).success, false);
  assert.equal(updateOfferSchema.safeParse({ terms: terms() }).success, false);
  assert.equal(updateOfferSchema.safeParse({ terms: terms(), expectedVersion: 2 }).success, true);
  for (const expectedVersion of [0, 1.5, "1", 2147483647]) assert.equal(offerTransitionSchema.safeParse({ expectedVersion }).success, false);
  assert.equal(offerTransitionSchema.safeParse({ expectedVersion: 1, approvedBy: "admin" }).success, false);
});

test("display status uses immutable published dates, not later draft changes", () => {
  const offer = { state: "PUBLISHED", publishedRevision: 1, publishedStartsAt: "2026-12-01T09:00:00Z", publishedEndsAt: "2026-12-01T10:00:00Z", draft: { ...terms(), endsAt: "2027-01-01T00:00:00Z" } };
  assert.equal(offerDisplayState(offer, new Date("2026-12-01T08:59:59Z")), "SCHEDULED");
  assert.equal(offerDisplayState(offer, new Date("2026-12-01T09:00:00Z")), "ACTIVE");
  assert.equal(offerDisplayState(offer, new Date("2026-12-01T10:00:00Z")), "EXPIRED");
  assert.equal(offerDisplayState({ ...offer, state: "PAUSED" }, new Date("2026-12-01T09:05:00Z")), "PAUSED");
  assert.equal(offerDisplayState({ ...offer, state: "CANCELLED" }), "CANCELLED");
  assert.equal(offerDisplayState({ state: "DRAFT", publishedRevision: null }), "DRAFT");
});
