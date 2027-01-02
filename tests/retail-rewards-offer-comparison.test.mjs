import assert from "node:assert/strict";
import test from "node:test";
import { compareOfferTerms } from "../lib/retail-rewards/offer-comparison.mjs";
import { offerTermsSchema } from "../lib/retail-rewards/offer-contracts.mjs";
import { emptyOfferForm, offerFormToTerms } from "../lib/retail-rewards/offer-ui.mjs";

const original = offerTermsSchema.parse(offerFormToTerms({
  ...emptyOfferForm(new Date("2027-03-20T08:00:00Z")),
  title: "Lunch for two", category: "RESTAURANTS", percent: "10", legalTerms: "Lunch menu only.",
  locationIds: ["dining-one", "dining-two"]
}));
const shops = [
  { id: "dining-one", name: "Old Town" },
  { id: "dining-two", name: "The Square" },
  { id: "dining-three", name: "The Square" }
];
const changes = (patch, base = original) => compareOfferTerms(base, offerTermsSchema.parse({ ...base, ...patch }), shops);

test("shop order, legacy weekdays and equivalent timestamp representations do not create changes", () => {
  const pristine = structuredClone(original);
  assert.deepEqual(changes({
    locationIds: [...original.locationIds].reverse(), eligibleWeekdays: [1, 2, 3, 4, 5, 6, 7],
    startsAt: original.startsAt.replace(".000Z", "Z")
  }), []);
  assert.deepEqual(original, pristine);
  assert.deepEqual(compareOfferTerms(null, original, shops), []);
});

test("the comparison covers all configurable terms, including restrictions on issued coupons", () => {
  const rows = changes({
    title: "Evening meal", description: "Inside or outside", category: "LEISURE",
    type: "FIXED_AMOUNT", percentBps: null, amountMinor: 1250, currency: "GBP", minimumSpendMinor: 5000,
    usage: "REUSABLE", perShopperLimit: 10, perShopperDailyLimit: 2, totalLimit: 300,
    eligibleWeekdays: [6, 7], timezone: "Europe/London", startsAt: "2027-04-04T11:00:00Z", endsAt: "2027-05-01T10:00:00Z",
    locationIds: ["dining-two"], combinable: true, pausedClaimsPolicy: "BLOCK_WHILE_PAUSED",
    exclusions: "No drinks", legalTerms: "Dinner menu only."
  });
  const fields = Object.fromEntries(rows.map(row => [row.field, row.after]));
  assert.equal(rows.length, 19);
  assert.equal(Object.keys(fields).length, rows.length);
  assert.equal(fields["Offer name"], "Evening meal");
  assert.equal(fields.Category, "Leisure");
  assert.equal(fields.Discount, "£12.50 off");
  assert.equal(fields.Currency, "GBP");
  assert.equal(fields["Minimum spend"], "£50.00");
  assert.equal(fields["Shopper use"], "Reusable");
  assert.equal(fields["Uses per shopper"], "10");
  assert.equal(fields["Daily uses per shopper"], "2");
  assert.equal(fields["Total uses across all shoppers"], "300");
  assert.equal(fields["Eligible days"], "Sat, Sun");
  assert.equal(fields["Time zone"], "Europe/London");
  assert.match(fields["Valid from"], /12:00:00 GMT\+1/);
  assert.match(fields["Valid until"], /11:00:00 GMT\+1/);
  assert.equal(fields["Participating shops"], "None added");
  assert.equal(fields["Combines with other offers"], "Yes");
  assert.equal(fields["Issued coupons when paused"], "Block while paused");
  assert.equal(fields.Description, "Inside or outside");
  assert.equal(fields.Exclusions, "No drinks");
  assert.equal(fields["Offer terms"], "Dinner menu only.");
});

test("only changed shops appear, including same-name replacements and missing labels, without IDs", () => {
  const rows = changes({ locationIds: ["dining-one", "dining-three", "unlisted-location"] });
  assert.deepEqual(rows, [{
    field: "Participating shops", before: "1 removed\nThe Square", after: "2 added\nThe Square\nShop unavailable"
  }]);
  assert.doesNotMatch(JSON.stringify(rows), /dining-|unlisted-location|Old Town/);
});

test("an edit across the repeated hour in Malta shows two distinct local offsets", () => {
  const autumn = offerTermsSchema.parse({ ...original, startsAt: "2027-10-31T00:15:00Z", endsAt: "2027-11-02T18:00:00Z" });
  const [start] = changes({ startsAt: "2027-10-31T01:15:00Z" }, autumn);
  assert.equal(start.field, "Valid from");
  assert.match(start.before, /02:15:00 GMT\+2/);
  assert.match(start.after, /02:15:00 GMT\+1/);
  const [end] = changes({ endsAt: "2027-11-02T18:00:00.001Z" }, autumn);
  assert.notEqual(end.before, end.after);
});

test("a time zone unknown to this browser preserves exact UTC instants and other changes", () => {
  // Simulate server-validated terms from a newer time zone database.
  const draft = { ...original, timezone: "Test/Unsupported", endsAt: "2027-04-30T12:15:00.001Z", percentBps: 1500 };
  const rows = compareOfferTerms(original, draft, shops);
  assert.equal(rows.find(row => row.field === "Time zone").after, draft.timezone);
  assert.equal(rows.find(row => row.field === "Discount").after, "15% off");
  assert.equal(rows.find(row => row.field === "Valid from").after, `${original.startsAt} (UTC, local time unavailable)`);
  const end = rows.find(row => row.field === "Valid until");
  assert.match(end.before, /GMT\+2/);
  assert.equal(end.after, `${draft.endsAt} (UTC, local time unavailable)`);
});

test("the comparison treats textarea line endings equally and distinguishes a literal dash from a blank", () => {
  const multiline = { ...original, description: "Lunch\r\nmenu", exclusions: "Drinks\rDesserts", legalTerms: "Valid\r\ntoday" };
  assert.deepEqual(changes({ description: "Lunch\nmenu", exclusions: "Drinks\nDesserts", legalTerms: "Valid\ntoday" }, multiline), []);
  assert.equal(multiline.legalTerms, "Valid\r\ntoday");
  assert.deepEqual(changes({ description: "—", exclusions: "" }, { ...original, exclusions: "—" }), [
    { field: "Description", before: "Empty", after: "—" },
    { field: "Exclusions", before: "—", after: "Empty" }
  ]);
  assert.deepEqual(changes({ legalTerms: "Lunch\nmenu only." }),
    [{ field: "Offer terms", before: "Lunch menu only.", after: "Lunch\nmenu only." }]);
});

test("percentage fractions, buy and get amounts and a change of currency without a spend are visible", () => {
  assert.deepEqual(changes({ percentBps: 1255 }), [{ field: "Discount", before: "10% off", after: "12.55% off" }]);
  const deal = offerTermsSchema.parse({ ...original, type: "BOGO", percentBps: null, buyQuantity: 1, getQuantity: 1 });
  assert.deepEqual(changes({ buyQuantity: 3, getQuantity: 2 }, deal),
    [{ field: "Discount", before: "Buy 1, get 1 free", after: "Buy 3, get 2 free" }]);
  assert.deepEqual(changes({ currency: "CAD" }), [{ field: "Currency", before: "EUR", after: "CAD" }]);
  assert.deepEqual(changes({ usage: "REUSABLE" }), [{ field: "Shopper use", before: "Once per shopper", after: "Reusable" }]);
});
