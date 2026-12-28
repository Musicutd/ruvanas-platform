import assert from "node:assert/strict";
import test from "node:test";
import { decimalToMinor, minorToDecimal, wallTimeToIso, isoToWallTime, emptyOfferForm, termsToOfferForm, offerFormToTerms, offerTermsForSave, offerBenefit, OFFER_DAY_PRESETS, offerWeekdayLabel } from "../lib/retail-rewards/offer-ui.mjs";
import { validateOfferTerms } from "../lib/retail-rewards/offer-contracts.mjs";

test("discount money is converted exactly without rounding a third decimal", () => {
  assert.equal(decimalToMinor("15"), 1500);
  assert.equal(decimalToMinor("0.29"), 29);
  assert.equal(decimalToMinor("50.00"), 5000);
  assert.equal(minorToDecimal(29), "0.29");
  for (const value of ["1.001", "1,25", "1e2", "-10", "Infinity", "", "1000001.00"]) assert.throws(() => decimalToMinor(value));
  assert.throws(() => decimalToMinor("100.01", { maximum: 10000 }));
});

test("Malta wall-clock dates use the selected timezone rather than device timezone", () => {
  assert.equal(wallTimeToIso("2026-11-14T09:00", "Europe/Malta"), "2026-11-14T08:00:00.000Z");
  assert.equal(wallTimeToIso("2026-07-14T09:00", "Europe/Malta"), "2026-07-14T07:00:00.000Z");
  assert.equal(isoToWallTime("2026-11-14T08:00:00.000Z", "Europe/Malta"), "2026-11-14T09:00");
  assert.equal(wallTimeToIso("2026-11-14T09:00", "Asia/Kathmandu"), "2026-11-14T03:15:00.000Z");
});

test("DST gaps, repeated hours, invalid dates and invalid zones are not silently shifted", () => {
  assert.throws(() => wallTimeToIso("2026-03-29T02:30", "Europe/Malta"), /does not exist/);
  assert.throws(() => wallTimeToIso("2026-10-25T02:30", "Europe/Malta"), /happens twice/);
  assert.throws(() => wallTimeToIso("2026-02-30T09:00", "Europe/Malta"), /valid date/);
  assert.throws(() => wallTimeToIso("2026-02-01T25:00", "Europe/Malta"), /valid date/);
  assert.throws(() => wallTimeToIso("2026-11-14T09:00", "Fake/Timezone"), /recognised timezone/);
});

function form(overrides = {}) {
  return { ...emptyOfferForm(new Date("2026-11-14T08:00:00Z")), title: "15% off everything", legalTerms: "Show the validated offer at checkout.", locationIds: ["shop-one"], ...overrides };
}

test("new and legacy offers select every day without adding a restriction to saved terms", () => {
  const allDays = [1, 2, 3, 4, 5, 6, 7];
  const initial = form();
  assert.deepEqual(initial.eligibleWeekdays, allDays);
  const legacy = offerFormToTerms(initial);
  assert.equal(Object.hasOwn(legacy, "eligibleWeekdays"), false);
  assert.equal(offerWeekdayLabel(legacy), "Every day");
  assert.deepEqual(termsToOfferForm(legacy).eligibleWeekdays, allDays);
  assert.deepEqual(offerFormToTerms(termsToOfferForm(legacy)), legacy);
  assert.deepEqual(offerFormToTerms(termsToOfferForm({ ...legacy, eligibleWeekdays: allDays })), legacy);
});

test("the day shortcuts and individual choices round-trip through the editor independently of daily limits", () => {
  assert.deepEqual(OFFER_DAY_PRESETS, [
    { label: "Every day", days: [1, 2, 3, 4, 5, 6, 7] },
    { label: "Weekdays", days: [1, 2, 3, 4, 5] },
    { label: "Weekends", days: [6, 7] }
  ]);
  for (const days of [[1], [1, 2, 3, 4, 5], [6, 7], [1, 3, 7]]) {
    const saved = offerFormToTerms(form({ eligibleWeekdays: [...days].reverse(), usage: "REUSABLE", perShopperLimit: "8", perShopperDailyLimit: "2", timezone: "Asia/Kathmandu" }));
    assert.equal(validateOfferTerms(saved).ok, true);
    assert.deepEqual(saved.eligibleWeekdays, days);
    const editing = termsToOfferForm(saved);
    editing.title = "Renamed";
    assert.deepEqual(offerFormToTerms(editing), { ...saved, title: "Renamed" });
    editing.eligibleWeekdays.pop();
    assert.deepEqual(saved.eligibleWeekdays, days);
    editing.eligibleWeekdays = [...OFFER_DAY_PRESETS[0].days];
    assert.equal(Object.hasOwn(offerFormToTerms(editing), "eligibleWeekdays"), false);
  }
});

test("the editor explicitly sends all seven days only when clearing a restricted draft", () => {
  const saved = offerFormToTerms(form({ eligibleWeekdays: [1, 3, 5] }));
  const edit = termsToOfferForm(saved);
  edit.eligibleWeekdays = [6, 7];
  const weekend = offerFormToTerms(edit);
  assert.deepEqual(offerTermsForSave(weekend, saved), weekend);
  edit.eligibleWeekdays = [...OFFER_DAY_PRESETS[0].days];
  const daily = offerFormToTerms(edit);
  assert.deepEqual(offerTermsForSave(daily, saved), { ...daily, eligibleWeekdays: [1, 2, 3, 4, 5, 6, 7] });
  assert.equal(Object.hasOwn(daily, "eligibleWeekdays"), false);
  assert.deepEqual(saved.eligibleWeekdays, [1, 3, 5]);
  assert.deepEqual(offerTermsForSave(daily, daily), daily);
  assert.deepEqual(offerTermsForSave(daily), daily);
});

test("empty or malformed day selections cannot silently become an unrestricted voucher", () => {
  assert.throws(() => offerFormToTerms(form({ eligibleWeekdays: [] })), /at least one eligible day/);
  for (const eligibleWeekdays of [null, "1", [0], [8], ["2"], [1, 2, 3, 4, 5, 6, 6], [1, 2, 3, 4, 5, 6, 8]]) {
    assert.throws(() => offerFormToTerms(form({ eligibleWeekdays })), /eligible day/);
  }
});

test("the editor can flag a weekday outside the selected local dates", () => {
  const monday = form({ eligibleWeekdays: [1], startsAt: "2026-11-14T10:00", endsAt: "2026-11-16T00:00", timezone: "Europe/Malta" });
  const result = validateOfferTerms(offerFormToTerms(monday));
  assert.equal(result.ok, false);
  assert.equal(result.issues[0].field, "eligibleWeekdays");
  monday.endsAt = "2026-11-16T00:01";
  assert.equal(validateOfferTerms(offerFormToTerms(monday)).ok, true);
});

test("the three agreed examples become strict valid terms", () => {
  const examples = [form(), form({ title: "10% off", percent: "10" }), form({ title: "10% when spending €50", percent: "10", minimumSpend: "50.00", usage: "REUSABLE", perShopperLimit: "10", perShopperDailyLimit: "1" })];
  for (const example of examples) assert.equal(validateOfferTerms(offerFormToTerms(example)).ok, true);
  const reusable = offerFormToTerms(examples[2]);
  assert.equal(reusable.minimumSpendMinor, 5000);
  assert.equal(reusable.percentBps, 1000);
  assert.equal(reusable.perShopperLimit, 10);
  assert.equal(offerBenefit(reusable), "10% off");
});

test("switching offer types removes irrelevant value fields", () => {
  const fixed = offerFormToTerms(form({ type: "FIXED_AMOUNT", amount: "9.99" }));
  assert.equal(fixed.percentBps, null); assert.equal(fixed.amountMinor, 999); assert.equal(fixed.buyQuantity, null);
  assert.equal(validateOfferTerms(fixed).ok, true);
  const bogo = offerFormToTerms(form({ type: "BOGO", buyQuantity: "2", getQuantity: "1" }));
  assert.equal(bogo.amountMinor, null); assert.equal(bogo.percentBps, null); assert.equal(bogo.buyQuantity, 2);
  assert.equal(offerBenefit(bogo), "Buy 2, get 1 free");
  assert.equal(validateOfferTerms(bogo).ok, true);
});

test("single-use does not retain old reusable counts, invalid counts still fail strict rules", () => {
  const single = offerFormToTerms(form({ perShopperLimit: "10", perShopperDailyLimit: "3" }));
  assert.equal(single.perShopperLimit, 1); assert.equal(single.perShopperDailyLimit, 1);
  assert.throws(() => offerFormToTerms(form({ totalLimit: "1.5" })), /whole number/);
  assert.equal(validateOfferTerms(offerFormToTerms(form({ totalLimit: "0" }))).ok, false);
});

test("editing unrelated fields preserves saved time precision and does not mutate terms", () => {
  const source = offerFormToTerms(form());
  source.startsAt = "2026-11-14T08:00:23.123Z";
  const original = structuredClone(source);
  const editing = termsToOfferForm(source);
  editing.title = "Updated title";
  const result = offerFormToTerms(editing);
  assert.equal(result.startsAt, source.startsAt);
  assert.deepEqual(source, original);
  assert.equal(result.title, "Updated title");
  editing.startsAt = "2026-11-14T10:00";
  assert.equal(offerFormToTerms(editing).startsAt, "2026-11-14T09:00:00.000Z");
});
