import test from "node:test";
import assert from "node:assert/strict";
import { connectedVoucherCard, connectedVoucherKey, connectedSavingsPill, connectedWalletCards, connectedRequest, walletPageCards } from "../lib/retail-rewards/connected-voucher-ui.mjs";
import { createShopperMobilePreview } from "./fixtures/shopper-mobile-preview.mjs";

const preview = createShopperMobilePreview({ delayMs: 0, clock: () => new Date("2026-11-22T12:00:00.000Z") });
const data = await preview.transport("/api/rewards/discovery/shops/urban-edit?page=1", {});

test("real public DTO becomes the same vivid card without transferring credentials or private IDs", () => {
  const card = connectedVoucherCard({ ...data.shop, organisationId: "private", logoUrl: "https://private.invalid/secret" }, { ...data.offers[0], token: "secret", code: "secret" });
  assert.equal(card.id, "urban-edit/urban-edit-ten"); assert.equal(card.shopName, "Urban Edit"); assert.equal(card.benefit, "10% off");
  assert.equal(card.usesLeft, 7); assert.equal(card.usesLabel, "7 of 10 uses left");
  assert.match(card.terms, /€50\.00/); assert.match(card.number, /^RUV\d{10}$/);
  for (const key of ["token", "code", "qrPayload", "credentialExpiresAt", "organisationId", "logoUrl"]) assert.equal(card[key], undefined);
  assert.equal(connectedVoucherCard(data.shop, data.offers[0]).number, card.number);
});

test("card identity includes both public shop and offer, and bad DTOs fail closed", () => {
  assert.notEqual(connectedVoucherKey("shop-one", "offer-one"), connectedVoucherKey("shop-two", "offer-one"));
  assert.equal(connectedVoucherKey("../secret", "offer-one"), null);
  assert.equal(connectedVoucherCard(data.shop, { ...data.offers[0], revision: 0 }), null);
  assert.equal(connectedVoucherCard(data.shop, { ...data.offers[0], terms: { ...data.offers[0].terms, timezone: "invalid" } }), null);
});

test("missing or inconsistent use evidence does not invent remaining uses", () => {
  const card = connectedVoucherCard(data.shop, { ...data.offers[0], usage: null });
  assert.equal(card.usesLeft, undefined); assert.equal(card.disabled, false); assert.match(card.usesLabel, /Up to 10/);
  const exhausted = connectedVoucherCard(data.shop, { ...data.offers[0], usage: { ...data.offers[0].usage, used: 10, remaining: 0 } });
  assert.equal(exhausted.disabled, true); assert.equal(exhausted.usesLeft, 0);
});

test("wallet projection only renders currently available public offers", () => {
  assert.deepEqual(connectedWalletCards([{ id: "private-id", status: "UNAVAILABLE", shop: data.shop, offer: data.offers[0] }]), []);
  const cards = connectedWalletCards([{ id: "saved-one", status: "AVAILABLE", shop: data.shop, offer: data.offers[0] }], new Date("2026-11-22T12:00:00Z"));
  assert.equal(cards.length, 1); assert.equal(cards[0].savedId, "saved-one");
});

test("Today uses the exact offer interval, the shop's weekday and known remaining uses", () => {
  const offer = data.offers[0];
  const startsAt = "2026-11-22T22:00:00.000Z", endsAt = "2026-11-23T09:00:00.000Z";
  function saved(instant, terms = {}, usage = offer.usage) {
    const item = { id: "saved", status: "AVAILABLE", shop: data.shop,
      offer: { ...offer, terms: { ...offer.terms, startsAt, endsAt, ...terms }, usage,
        credentialExpiresAt: "2099-01-01T00:00:00.000Z" } };
    return connectedWalletCards([item], new Date(instant))[0];
  }
  assert.equal(saved(Date.parse(startsAt) - 1).today, false);
  assert.equal(saved(startsAt).today, true);
  assert.equal(saved(Date.parse(endsAt) - 1).today, true);
  assert.equal(saved(startsAt).expiresAt, endsAt);
  assert.equal(saved(startsAt).credentialExpiresAt, undefined);
  assert.equal(saved(endsAt), undefined);
  assert.equal(saved(Date.parse(endsAt) + 1), undefined);
  const mondayOnly = { eligibleWeekdays: [1] };
  const sunday = saved("2026-11-22T22:59:59Z", mondayOnly);
  assert.equal(sunday.today, false); assert.equal(sunday.offDay, true);
  assert.equal(sunday.disabled, false); assert.equal(sunday.usesLeft, 7);
  assert.equal(saved("2026-11-22T23:00:00Z", mondayOnly).today, true);
  const exhausted = saved(startsAt, {}, { ...offer.usage, used: 10, remaining: 0 });
  assert.equal(exhausted.today, false); assert.equal(exhausted.disabled, true);
  for (const usage of [null, { ...offer.usage, remaining: 9 }]) {
    const unknown = saved(startsAt, {}, usage);
    assert.equal(unknown.today, false); assert.equal(unknown.usesLeft, undefined);
  }
});

test("wallet filters and ordering apply to the page and preserve saved order for ties and Stack", () => {
  const cards = Object.freeze([
    { id: "a", shopName: "Urban Edit", today: false, expiresAt: "2026-12-05T13:00:00Z", subtitle: "Lunch" },
    { id: "b", shopName: "Zeta", today: true, expiresAt: "2026-12-05T11:00:00Z", benefit: "15% off" },
    { id: "c", shopName: "Alpha", today: false, expiresAt: "2026-12-05T12:00:00Z", category: "Dining" },
    { id: "d", shopName: "Urban Edit", today: true, expiresAt: "2026-12-05T11:00:00Z", subtitle: "Lunch" }
  ].map(Object.freeze));
  const ids = options => walletPageCards(cards, options).map(card => card.id);
  assert.deepEqual(ids(), ["b", "d", "a", "c"]);
  assert.deepEqual(ids({ sort: "expiry" }), ["b", "d", "c", "a"]);
  assert.deepEqual(ids({ sort: "shop" }), ["c", "a", "d", "b"]);
  assert.deepEqual(ids({ sort: "saved" }), ["a", "b", "c", "d"]);
  assert.deepEqual(ids({ todayOnly: true, sort: "shop" }), ["d", "b"]);
  assert.deepEqual(ids({ todayOnly: true, search: "  URBAN " }), ["d"]);
  assert.deepEqual(ids({ search: "lunch" }), ["d", "a"]);
  assert.deepEqual(ids({ search: "15%" }), ["b"]);
  assert.deepEqual(ids({ search: "dining" }), ["c"]);
  assert.deepEqual(ids({ search: "dining", todayOnly: true }), []);
  assert.deepEqual(walletPageCards([], { todayOnly: true }), []);
});

test("savings uses server currency totals, never combines currencies or treats unknown savings as zero", () => {
  preview.state.savingsMode = "unavailable";
  assert.deepEqual(connectedSavingsPill(preview.initialSavings()), { totalSavedMinor: 2500, currency: "EUR" });
  preview.state.savingsMode = "multiple";
  assert.deepEqual(connectedSavingsPill(preview.initialSavings()), { totalSavedMinor: null, savingsLabel: "View currencies" });
  preview.state.savingsMode = "unknown";
  assert.equal(connectedSavingsPill(preview.initialSavings()).savingsLabel, "View savings");
  preview.state.savingsMode = "empty";
  assert.equal(connectedSavingsPill(preview.initialSavings()).savingsLabel, "No savings yet");
  assert.equal(connectedSavingsPill({ ok: true, totalSaved: 2500 }).savingsLabel, "Not available");
});

test("requests keep shopper credentials same-origin, disable caching and propagate server denial", async () => {
  let call;
  await connectedRequest(async (path, options) => { call = { path, options }; return Response.json({ ok: true }); }, "/api/rewards/saved-wallet", { method: "POST", body: { shopSlug: "urban-edit", offerSlug: "urban-edit-ten" } });
  assert.equal(call.options.credentials, "same-origin"); assert.equal(call.options.cache, "no-store");
  assert.deepEqual(JSON.parse(call.options.body), { shopSlug: "urban-edit", offerSlug: "urban-edit-ten" });
  await assert.rejects(connectedRequest(async () => Response.json({ ok: false, code: "UNAUTHENTICATED", error: "private error" }, { status: 401 }), "/api/rewards/saved-wallet"), error => error.code === "UNAUTHENTICATED" && !error.message.includes("private"));
});

for (const [status, body] of [[401, JSON.stringify({ error: "Rewards pilot sign-in required." })], [401, null], [403, null], [403, "{invalid-json"]]) {
  test(`connected requests normalize HTTP ${status} denial without parsing its ${body === null ? "empty" : "non-envelope"} body`, async () => {
    const response = new Response(body, { status });
    await assert.rejects(connectedRequest(async () => response, "/api/rewards/saved-wallet"), error => error.code === (status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN"));
    assert.equal(response.bodyUsed, false);
  });
}

test("connected native denial does not await a stalled response body", async () => {
  let bodyRead = false;
  await assert.rejects(connectedRequest(async () => ({ status: 401, json() { bodyRead = true; throw new Error("Body must not be read"); } }), "/api/rewards/saved-wallet"), error => error.code === "UNAUTHENTICATED");
  assert.equal(bodyRead, false);
});
