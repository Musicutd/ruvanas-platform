import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as adapter from "../lib/retail-rewards/connected-voucher-ui.mjs";
import * as checkoutUi from "../lib/retail-rewards/checkout-ui.mjs";
import * as shopper from "../lib/retail-rewards/shopper-ui.mjs";
import * as offers from "../lib/retail-rewards/offer-contracts.mjs";
import { createShopperMobilePreview } from "./fixtures/shopper-mobile-preview.mjs";
import { ACCESS, fixture as checkoutFixture } from "./fixtures/rewards-checkout.mjs";
import { createRewardReversalService } from "../lib/retail-rewards/reversal-service.mjs";
import { createShopperSavingsService } from "../lib/retail-rewards/shopper-savings-service.mjs";
import { createShopperSavedWalletHttp } from "../lib/retail-rewards/shopper-saved-wallet-http.mjs";
import { savedWalletNextRequest, SAVED_WALLET_TEST_ORIGIN } from "./fixtures/saved-wallet-next-request.mjs";

const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const code = babel.transformSync(readFileSync(new URL("../app/rewards/ConnectedShopperDashboard.js", import.meta.url), "utf8"), { filename: "ConnectedShopperDashboard.js", babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")] }).code;
const NOW = "2026-11-22T12:00:00.000Z";
function mount({ handler, initialWallet, failWallet = false, bookmarks = new Map(), enableClaims = true, enableBilling = false, qrTestOnly = false, reviewOnly = false } = {}) {
  const preview = createShopperMobilePreview({ clock: () => new Date(NOW), delayMs: 0 }); preview.state.savingsMode = "unavailable";
  const cells = [], effects = [], requests = []; let cursor = 0, tree, unmounted = false, afterUnmount = 0, failedWallet = failWallet;
  const walletHttp = createShopperSavedWalletHttp({
    env: { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true", RUVANAS_PUBLIC_URL: SAVED_WALLET_TEST_ORIGIN },
    authorize: async () => ({ ok: true, shopperId: "shopper-fixture" }),
    rateLimit: async () => ({ allowed: true }),
    loadService: async () => ({ remove: async id => {
      for (const [key, item] of bookmarks) if (item.id === id) bookmarks.delete(key);
      return { ok: true, removed: true };
    } })
  });
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial; return [cells[i], value => { if (unmounted) afterUnmount++; cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(value) { const i = cursor++; if (!(i in cells)) cells[i] = { current: value }; return cells[i]; },
    useEffect(fn, deps) { const i = cursor++, old = cells[i]; if (!old || deps.some((value, index) => !Object.is(value, old.deps[index]))) effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); }
  };
  async function transport(path, options) {
    const request = { path, ...options }; requests.push(request);
    const result = handler ? await handler(request, requests) : undefined; if (result !== undefined) return result;
    if (path === "/api/rewards/saved-wallet/status") return { ok: true, items: JSON.parse(options.body).offers.map(ref => ({ ...ref, savedId: bookmarks.get(`${ref.shopSlug}/${ref.offerSlug}`)?.id || null })) };
    if (path.startsWith("/api/rewards/saved-wallet?page=")) {
      if (failedWallet) return { ok: false, code: "UNAUTHENTICATED" };
      return { ok: true, items: [...bookmarks.values()], savedCount: bookmarks.size, page: Number(path.split("=")[1]), hasMore: false };
    }
    if (path === "/api/rewards/saved-wallet" && options.method === "POST") {
      const ref = JSON.parse(options.body), existing = await preview.transport(`/api/rewards/discovery/shops/${ref.shopSlug}/offers/${ref.offerSlug}`, {});
      const item = { id: `saved-${ref.offerSlug}`, status: "AVAILABLE", savedAt: NOW, shop: existing.shop, offer: existing.offer };
      bookmarks.set(`${ref.shopSlug}/${ref.offerSlug}`, item); return { ok: true, item };
    }
    if (path.startsWith("/api/rewards/saved-wallet/") && options.method === "DELETE") {
      return walletHttp.remove(savedWalletNextRequest(path, options), path.split("/").at(-1));
    }
    if (path === "/api/rewards/auth/logout") return { ok: true };
    return preview.transport(path, options);
  }
  const mocks = { react: hooks, "./ShopperVoucherDashboard": { __esModule: true, default: () => null }, "./ConnectedShopBrowsePane": { __esModule: true, default: () => null, ConnectedPagination: () => null }, "./ShopperClaimsClient": { ClaimOfferAction: () => null },
    "./useVoucherClock": { useVoucherClock() {} },
    "@/lib/retail-rewards/connected-voucher-ui.mjs": adapter, "@/lib/retail-rewards/checkout-ui.mjs": checkoutUi, "@/lib/retail-rewards/shopper-ui.mjs": shopper, "@/lib/retail-rewards/offer-contracts.mjs": offers,
    "./connected-shopper.module.css": { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) } };
  const module = { exports: {} };
  const document = Object.assign(new EventTarget(), { hidden: false });
  const window = Object.assign(new EventTarget(), { location: { assign() {}, replace() {} } });
  vm.runInNewContext(code, { module, exports: module.exports, Intl, AbortController, setTimeout, clearTimeout, document, window,
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [NOW])); }
      static now() { return Date.parse(NOW); }
    },
    require(name) { if (Object.hasOwn(mocks, name)) return mocks[name]; if (name.startsWith("react/jsx-")) return require(name); if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`); throw new Error(`Unexpected dependency ${name}`); } });
  const Component = module.exports.default, props = { initialData: preview.initialData, initialWallet: initialWallet || { ok: true, items: [], page: 1, hasMore: false, savedCount: 0 }, initialSavings: preview.initialSavings(), transport, enableClaims, enableBilling, qrTestOnly, reviewOnly, enableSignOut: true, onSignOut() {} };
  const render = () => { cursor = 0; tree = Component(props); while (effects.length) effects.shift()(); return tree; };
  const flush = async () => { await new Promise(resolve => setTimeout(resolve, 5)); render(); };
  const pane = () => { const fragment = tree.props.renderExplore(() => null); return fragment.props.children[0].props; };
  const openShop = async () => { pane().actions.chooseLocation({ locality: "Sliema", countryCode: "MT" }); render(); await pane().actions.chooseCategory("FASHION"); render(); await pane().actions.shop("urban-edit"); render(); await flush(); };
  const unmount = () => { unmounted = true; for (const cell of cells) cell?.cleanup?.(); };
  render(); render(); return { render, flush, pane, openShop, requests, bookmarks, unmount, preview, document, window, setFailWallet(value) { failedWallet = value; }, get tree() { return tree; }, get afterUnmount() { return afterUnmount; } };
}

function elementsIn(root) {
  const elements = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!React.isValidElement(node)) return;
    elements.push(node); visit(node.props.children);
  }
  visit(root);
  return elements;
}

async function simulateRedemption(h, card) {
  const { shopSlug, offerSlug, revision: expectedRevision } = card;
  const result = await h.preview.transport("/api/rewards/claims", { method: "POST",
    body: JSON.stringify({ shopSlug, offerSlug, expectedRevision, idempotencyKey: "fixture-" + card.id }) });
  assert.equal(result.ok, true);
  assert.equal(h.preview.redeemLatest(), true);
  const saved = h.bookmarks.get(card.id);
  if (saved) {
    const { offer } = await h.preview.transport(`/api/rewards/discovery/shops/${shopSlug}/offers/${offerSlug}`, {});
    h.bookmarks.set(card.id, { ...saved, offer });
  }
}

test("complimentary dashboard shows the confirmed term with coupon totals and removes it on lost access", async t => {
  const checkedAt = "2027-03-21T11:00:00.000Z";
  let allowed = true;
  const h = mount({ handler: ({ path }) => {
    if (path !== "/api/rewards/savings") return;
    if (!allowed) return { ok: false, code: "FORBIDDEN" };
    return { ok: true, checkedAt, period: { kind: "ALL_TIME", through: checkedAt }, paymentEvidence: "COMPLIMENTARY",
      currencies: [{ currency: "EUR", couponSavingsMinor: 600, netBenefitMinor: 600,
        subscriptionPaidMinor: 0, valuedRedemptions: 1, unvaluedRedemptions: 0 }] };
  } });
  t.after(() => h.unmount());
  const account = () => elementsIn(h.tree.props.accountActions);
  const term = () => account().find(node => node.props.className === "memberTerm");
  assert.equal(term(), undefined);
  h.tree.props.onViewChange("wallet"); await h.flush();
  assert.ok(account().some(node => node.props.children === "Complimentary"));
  assert.ok(term().props.children.includes("20 March 2028"));
  assert.equal(h.tree.props.totalSavedMinor, 600);
  assert.equal(h.tree.props.currency, "EUR");
  assert.ok(account().some(node => node.props.href === "/rewards/savings"));
  allowed = false;
  h.tree.props.onViewChange("explore"); await h.flush();
  assert.equal(term(), undefined);
  assert.equal(h.tree.props.totalSavedMinor, null);
});

test("closing checkout refreshes unsaved uses from staff confirmation and never spends a use itself", async t => {
  const h = mount(); t.after(() => h.unmount()); await h.openShop();
  const card = h.tree.props.cards[1];
  assert.equal(card.usesLeft, 1);
  for (const redeemed of [false, true]) {
    await h.tree.props.onRedeem(card); h.render();
    if (redeemed) await simulateRedemption(h, card);
    const before = h.requests.length;
    h.tree.props.children.props.onClose(); await h.flush();
    const calls = h.requests.slice(before);
    assert.equal(calls.filter(row => row.path === "/api/rewards/discovery/shops/urban-edit?page=1").length, 1);
    assert.equal(calls.filter(row => row.path.endsWith("/saved-wallet/status")).length, 1);
    assert.ok(calls.every(row => row.cache === "no-store" && row.credentials === "same-origin" &&
      (row.method === "GET" || row.path === "/api/rewards/saved-wallet/status")));
    assert.equal(h.tree.props.cards[1].usesLeft, redeemed ? 0 : 1);
    assert.equal(h.tree.props.cards[1].disabled, redeemed);
    assert.equal(h.tree.props.savedCount, 0);
    assert.equal(h.tree.props.modalOpen, false);
  }
});

test("checkout from My Wallet refreshes both saved and shop cards while preserving the bookmark", async t => {
  const h = mount(); t.after(() => h.unmount()); await h.openShop();
  const card = h.tree.props.cards[0];
  await h.tree.props.onToggleSave(card.id); h.render();
  h.tree.props.onViewChange("wallet"); await h.flush();
  await h.tree.props.onRedeem(h.tree.props.walletCards[0]); h.render();
  await simulateRedemption(h, card);
  h.tree.props.children.props.onClose(); await h.flush();
  for (const view of ["wallet", "stack", "explore"]) {
    assert.equal(h.tree.props.cards[0].usesLeft, card.usesLeft - 1);
    assert.equal(h.tree.props.walletCards[0].usesLeft, card.usesLeft - 1);
    assert.equal(h.tree.props.savedCount, 1);
    assert.ok(h.tree.props.savedIds.includes(card.id));
    h.tree.props.onViewChange(view); await h.flush();
  }
});

test("ordinary checkout, receipt retry and owner correction reconcile shop, saved card and savings", async t => {
  const f = checkoutFixture();
  f.data.offers[0].publishedRevision = f.data.snapshots[0].revision;
  Object.assign(f.data.snapshots[0].terms, { usage: "SINGLE_USE", perShopperLimit: 1, perShopperDailyLimit: 1 });
  f.input.eligibleSpendMinor = 6000;
  f.env.RUVANAS_RETAIL_REWARDS_REVERSALS_ENABLED = "true";
  const options = { db: f.db, env: f.env, clock: () => f.now };
  const savings = createShopperSavingsService({ ...options, loadShopper: async () => ACCESS });
  const corrections = createRewardReversalService({ ...options, loadContext: async () => structuredClone(f.context) });
  const id = "home-shop/home-ten", bookmark = { id: "saved-home-ten" };
  const shopPath = "/api/rewards/discovery/shops/home-shop";
  // Only the listing and bookmark envelopes are synthetic. Read uses and savings
  // from the same in-memory checkout records on every dashboard refresh.
  const h = mount({ bookmarks: new Map([[id, bookmark]]), async handler({ path }) {
    if (path === "/api/rewards/savings") return savings.inspect();
    if (![shopPath + "?page=1", shopPath + "/offers/home-ten", "/api/rewards/saved-wallet?page=1"].includes(path)) return;
    const [{ shop, revision, terms, usage }] = (await f.service.wallet()).claims;
    const offer = { slug: "home-ten", revision, terms, usage };
    if (path === shopPath + "/offers/home-ten") return { ok: true, shop, offer };
    const page = { ok: true, page: 1, hasMore: false };
    if (path === shopPath + "?page=1") return { ...page, shop, offers: [offer] };
    return { ...page, savedCount: 1, items: [{ ...bookmark, status: "AVAILABLE", shop, offer }] };
  } });
  t.after(() => h.unmount());
  function check(remaining, savedMinor) {
    const props = h.tree.props;
    assert.equal(props.savedCount, 1);
    assert.ok(props.savedIds.includes(id));
    assert.equal(props.walletCards[0].savedId, bookmark.id);
    for (const card of [props.cards[0], props.walletCards[0]]) {
      assert.equal(card.id, id);
      assert.equal(card.usesLeft, remaining);
      assert.equal(card.disabled, remaining === 0);
    }
    assert.equal(props.totalSavedMinor, savedMinor);
    if (savedMinor === null) assert.equal(props.savingsLabel, "No savings yet");
    else assert.equal(props.currency, "EUR");
  }
  await h.pane().actions.shop("home-shop"); h.render();
  h.tree.props.onViewChange("wallet"); await h.flush();
  check(1, null);
  await h.tree.props.onRedeem(h.tree.props.walletCards[0]); h.render();
  assert.equal(h.tree.props.children.props.checkout.offer.terms.minimumSpendMinor, 5000);
  const sale = await f.service.redeem(f.input);
  assert.equal(sale.ok, true);
  assert.equal(sale.receipt.discountMinor, 600);
  h.tree.props.children.props.onClose(); await h.flush();
  check(0, 600);

  assert.deepEqual(await f.service.redeem(f.input), sale);
  h.tree.props.onViewChange("stack"); await h.flush();
  check(0, 600);
  const correction = { redemptionId: sale.receipt.id, locationId: f.input.locationId,
    reason: "PURCHASE_CANCELLED", correctionConfirmed: true, idempotencyKey: randomUUID() };
  const reversed = await corrections.reverse(correction);
  assert.equal(reversed.ok, true);
  h.tree.props.onViewChange("explore"); await h.flush();
  check(1, null);
  assert.deepEqual(await corrections.reverse(correction), reversed);
  h.tree.props.onViewChange("wallet"); await h.flush();
  check(1, null);
  assert.equal(f.data.receipts.length, 1);
  assert.equal(f.data.reversals.length, 1);
  assert.equal((await f.service.wallet()).claims[0].status, "REVERSED");
  assert.ok(h.requests.every(row => row.method === "GET" || row.path === "/api/rewards/saved-wallet/status"));
});

for (const action of ["save", "remove"]) {
  test(`switching views during the final ${action} status check refreshes once and keeps saving available`, async t => {
    let hold = false, release, started;
    const waiting = new Promise(resolve => { started = resolve; });
    const h = mount({ handler({ path }) {
      if (hold && path === "/api/rewards/saved-wallet/status") {
        hold = false;
        started();
        return new Promise(resolve => { release = resolve; });
      }
    } });
    t.after(() => h.unmount()); await h.openShop();
    const card = h.tree.props.cards[0];
    if (action === "remove") { await h.tree.props.onToggleSave(card.id); h.render(); }
    hold = true;
    const change = h.tree.props.onToggleSave(card.id);
    await waiting;
    const before = h.requests.length;
    h.tree.props.onViewChange("wallet");
    h.tree.props.onViewChange("explore");
    await h.flush();
    release(); await change; await h.flush();
    assert.equal(h.tree.props.canSaveCard(h.tree.props.cards[1]), true);
    assert.equal(h.tree.props.savedIds.includes(card.id), action === "save");
    const after = h.requests.slice(before);
    assert.equal(after.filter(r => r.path.includes("/discovery/shops/")).length, 1);
    assert.equal(after.filter(r => r.path.startsWith("/api/rewards/saved-wallet?page=")).length, 1);
    assert.ok(after.every(r => r.method === "GET" || r.path.endsWith("/saved-wallet/status")));
  });
}

test("returning to the wallet mid-pagination keeps the newly requested page", async t => {
  let release;
  const h = mount({ handler({ path }) {
    if (path === "/api/rewards/saved-wallet?page=2" && !release) return new Promise(resolve => { release = resolve; });
  } });
  t.after(() => h.unmount());
  const pages = () => elementsIn(h.tree.props.walletFooter).find(node => node.props.label === "Saved wallet").props;
  const next = pages().onPage(2);
  h.render();
  assert.equal(h.tree.props.walletState.busy, true);
  h.tree.props.onViewChange("wallet");
  await h.flush();
  release(); await next; await h.flush();
  assert.equal(pages().page, 2);
  assert.equal(h.tree.props.walletState.paged, true);
  assert.equal(h.tree.props.walletState.busy, false);
  assert.ok(!h.requests.some(r => r.path === "/api/rewards/saved-wallet?page=1"));
});

test("return events coalesce, refresh the submitted shop page, and stop after unmount", async () => {
  const h = mount();
  await h.openShop();
  await h.pane().actions.shop("urban-edit", 2, "fifteen"); h.render();
  h.pane().actions.field("voucherSearch", "unsent"); h.render();
  const count = () => h.requests.filter(row => row.path === "/api/rewards/discovery/shops/urban-edit?page=2&search=fifteen").length;
  const settle = async () => { await new Promise(resolve => setTimeout(resolve, 75)); h.render(); };
  h.document.hidden = true; h.document.dispatchEvent(new Event("visibilitychange"));
  h.window.dispatchEvent(new Event("focus")); await settle(); assert.equal(count(), 1);
  h.document.hidden = false; h.document.dispatchEvent(new Event("visibilitychange"));
  h.window.dispatchEvent(new Event("focus"));
  h.window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  await settle(); assert.equal(count(), 2);
  assert.equal(h.pane().state.voucherSearch, "unsent");
  h.window.dispatchEvent(new Event("focus")); await settle(); assert.equal(count(), 3);
  h.window.dispatchEvent(new Event("focus")); h.unmount();
  h.document.dispatchEvent(new Event("visibilitychange"));
  await new Promise(resolve => setTimeout(resolve, 75));
  assert.equal(count(), 3); assert.equal(h.afterUnmount, 0);
});

test("a late pre-redemption refresh cannot restore spent uses or replace another shop", async t => {
  const pending = []; let hold = false;
  const h = mount({ handler: request => hold && request.path.startsWith("/api/rewards/discovery/shops/urban-edit?")
    ? new Promise(resolve => pending.push({ resolve, signal: request.signal })) : undefined });
  t.after(() => h.unmount()); await h.openShop();
  const before = h.pane().shopData, card = h.tree.props.cards[1];
  await h.tree.props.onRedeem(card); h.render();
  hold = true; h.tree.props.onViewChange("wallet");
  await simulateRedemption(h, card);
  hold = false; h.tree.props.children.props.onClose(); await h.flush();
  assert.equal(pending[0].signal.aborted, true);
  pending[0].resolve(before); await h.flush();
  assert.equal(h.tree.props.cards[1].usesLeft, 0);
  hold = true; h.tree.props.onViewChange("explore");
  await h.pane().actions.shop("table-and-co"); h.render();
  assert.equal(pending[1].signal.aborted, true);
  pending[1].resolve(before); await h.flush();
  assert.equal(h.pane().shopData.shop.slug, "table-and-co");
});

test("failed use refresh clears stale cards, allows retry, and on session expiry clears all projections", async t => {
  let problem;
  const h = mount({ handler: request => request.path.startsWith("/api/rewards/discovery/shops/urban-edit?") ? problem : undefined });
  t.after(() => h.unmount()); await h.openShop();
  await h.tree.props.onToggleSave(h.tree.props.cards[0].id); h.render();
  problem = { ok: false, code: "UNAVAILABLE" };
  h.tree.props.onViewChange("explore"); await h.flush();
  assert.equal(h.tree.props.cards.length, 0); assert.ok(h.pane().error);
  problem = undefined; await h.pane().actions.retry(); h.render();
  assert.equal(h.tree.props.cards.length, 2);
  await h.tree.props.onRedeem(h.tree.props.cards[0]); h.render();
  problem = new Response(null, { status: 401 });
  h.tree.props.children.props.onClose(); await h.flush();
  assert.equal(h.tree.props.cards.length, 0); assert.equal(h.tree.props.walletCards.length, 0);
  assert.equal(h.tree.props.totalSavedMinor, null); assert.equal(h.tree.props.onRedeem, undefined);
  assert.equal(h.tree.props.walletState.accessUnavailable, true);
  assert.ok(elementsIn(h.tree.props.accountActions).some(node => node.props.href === "/rewards/sign-in"));
  const before = h.requests.length;
  h.window.dispatchEvent(new Event("focus")); await new Promise(resolve => setTimeout(resolve, 75));
  assert.equal(h.requests.length, before);
});

test("connected discovery follows location then category then paged shops and existing shop offers", async () => {
  const h = mount(); assert.equal(h.pane().state.step, "locations"); assert.equal(h.tree.props.cards.length, 0);
  await h.openShop();
  assert.ok(h.requests.some(row => row.path === "/api/rewards/discovery/shops?page=1&category=FASHION&locality=Sliema&countryCode=MT"));
  assert.ok(h.requests.some(row => row.path === "/api/rewards/discovery/shops/urban-edit?page=1"));
  assert.equal(h.tree.props.cards.length, 2); assert.equal(h.tree.props.cards[0].shopName, "Urban Edit");
  assert.equal(h.tree.props.canSaveCard(h.tree.props.cards[0]), true);
  await h.pane().actions.shop("urban-edit", 2, "fifteen"); h.render();
  assert.equal(h.requests.at(-1).path, "/api/rewards/discovery/shops/urban-edit?page=2&search=fifteen"); h.unmount();
});

test("save and remove use persistent owned wallet endpoints without claims or changing savings", async () => {
  const h = mount(); await h.openShop(); const card = h.tree.props.cards[0], savings = h.tree.props.totalSavedMinor;
  await h.tree.props.onToggleSave(card.id); h.render();
  assert.equal(h.bookmarks.size, 1); assert.equal(h.tree.props.walletCards.length, 1); assert.equal(h.tree.props.savedCount, 1); assert.equal(h.tree.props.totalSavedMinor, savings);
  const save = h.requests.find(row => row.path === "/api/rewards/saved-wallet" && row.method === "POST");
  assert.deepEqual(JSON.parse(save.body), { shopSlug: "urban-edit", offerSlug: "urban-edit-ten" });
  assert.ok(!h.requests.some(row => row.path.includes("/claims") || row.path.includes("/redeem")));
  await h.tree.props.onToggleSave(card.id); h.render(); assert.equal(h.bookmarks.size, 0); assert.equal(h.tree.props.walletCards.length, 0); assert.ok(!h.tree.props.savedIds.includes(card.id)); h.unmount();
});

test("saved cards remove through Next, refresh to two and re-save to three without changing uses or savings", async t => {
  const bookmarks = new Map(), h = mount({ bookmarks }); t.after(() => h.unmount());
  await h.openShop(); const [first, second] = h.tree.props.cards;
  for (const card of [first, second]) { await h.tree.props.onToggleSave(card.id); h.render(); }
  await h.pane().actions.shop("table-and-co"); h.render(); await h.flush();
  await h.tree.props.onToggleSave(h.tree.props.cards[0].id); h.render();
  assert.equal(h.tree.props.savedCount, 3);
  const original = JSON.stringify([...bookmarks.values()]), savings = h.tree.props.totalSavedMinor;
  await h.tree.props.onToggleSave(second.id); h.render();
  assert.equal(h.bookmarks.size, 2); assert.equal(h.tree.props.savedCount, 2);
  assert.ok(!h.tree.props.savedIds.includes(second.id));
  const remove = h.requests.find(row => row.method === "DELETE");
  assert.equal(remove.path, "/api/rewards/saved-wallet/saved-urban-edit-fifteen");
  assert.deepEqual(JSON.parse(remove.body), {}); assert.equal(remove.headers["Content-Type"], "application/json");
  assert.equal(remove.credentials, "same-origin"); assert.equal(remove.cache, "no-store");
  h.tree.props.onViewChange("wallet"); await h.flush();
  assert.equal(h.tree.props.walletCards.length, 2); assert.equal(h.tree.props.savedCount, 2);
  h.unmount();
  const reload = mount({ bookmarks }); t.after(() => reload.unmount());
  reload.tree.props.onViewChange("wallet"); await reload.flush();
  assert.equal(reload.tree.props.savedCount, 2);
  await reload.openShop();
  assert.ok(!reload.tree.props.savedIds.includes(second.id));
  await reload.tree.props.onToggleSave(second.id); reload.render();
  reload.tree.props.onViewChange("wallet"); await reload.flush();
  assert.equal(reload.tree.props.savedCount, 3); assert.equal(reload.tree.props.walletCards.length, 3);
  assert.equal(new Set(reload.tree.props.savedIds).size, 3);
  assert.equal(reload.tree.props.totalSavedMinor, savings);
  assert.deepEqual([...bookmarks.values()].sort((a, b) => a.id.localeCompare(b.id)), JSON.parse(original).sort((a, b) => a.id.localeCompare(b.id)));
  assert.ok(![...h.requests, ...reload.requests].some(row => /\/(claims|redeem|redemption)/.test(row.path)));
});

test("removal locks all wallet changes and paging until completion and recovers after failure", async t => {
  const items = ["old-a", "old-b"].map(id => ({ id, status: "UNAVAILABLE", savedAt: NOW }));
  let release, hold = true;
  const h = mount({ bookmarks: new Map(items.map(item => [item.id, item])),
    initialWallet: { ok: true, items, page: 1, hasMore: true, savedCount: 27 },
    handler: request => request.method === "DELETE" && hold ? new Promise(resolve => { release = resolve; }) : undefined });
  t.after(() => h.unmount());
  const controls = () => elementsIn(h.tree.props.walletFooter);
  const buttons = () => controls().filter(node => node.type === "button");
  const removals = buttons().filter(node => node.props.children === "Remove");
  assert.equal(removals.length, 2);
  const pending = removals[0].props.onClick(); h.render();
  assert.equal(h.tree.props.walletState.busy, true);
  assert.ok(buttons().every(node => node.props.disabled));
  assert.equal(controls().find(node => node.props.label === "Saved wallet").props.busy, true);
  await removals[1].props.onClick();
  assert.equal(h.requests.filter(request => request.method === "DELETE").length, 1);
  release({ ok: false, code: "UNAVAILABLE" }); await pending; h.render();
  assert.equal(h.tree.props.walletState.busy, false);
  assert.equal(h.tree.props.walletState.unavailable, 2);
  assert.ok(buttons().every(node => !node.props.disabled));
  assert.ok(elementsIn(h.tree.props.accountActions).some(node => node.props.role === "alert"));
  hold = false;
  await buttons().find(node => node.props.children === "Remove").props.onClick(); h.render();
  assert.equal(h.tree.props.walletState.unavailable, 1);
  assert.ok(h.bookmarks.has("old-b"));
  assert.equal(h.tree.props.walletState.busy, false);
});

test("removing the only visible card stays busy while the updated count is on its way", async t => {
  let release, hold = false;
  const h = mount({ handler: request => hold && request.path.startsWith("/api/rewards/saved-wallet?")
    ? new Promise(resolve => { release = resolve; }) : undefined });
  t.after(() => h.unmount()); await h.openShop();
  const card = h.tree.props.cards[0];
  await h.tree.props.onToggleSave(card.id); h.render();
  assert.equal(h.tree.props.walletCards.length, 1);
  hold = true;
  const pending = h.tree.props.onToggleSave(card.id); await h.flush();
  assert.equal(h.tree.props.walletCards.length, 0);
  assert.equal(h.tree.props.walletState.busy, true);
  assert.equal(h.tree.props.canSaveCard(card), false);
  release(); await pending; h.render();
  assert.equal(h.tree.props.savedCount, 0);
  assert.equal(h.tree.props.walletState.busy, false);
  assert.equal(h.tree.props.canSaveCard(card), true);
});

test("unavailable saved vouchers remove through Next and stay absent after refresh", async t => {
  const unavailable = { id: "saved-unavailable", status: "UNAVAILABLE", savedAt: NOW };
  const bookmarks = new Map([["unavailable", unavailable]]);
  const h = mount({ bookmarks, initialWallet: { ok: true, items: [unavailable], page: 1, hasMore: false, savedCount: 1 } });
  t.after(() => h.unmount());
  const savings = h.tree.props.totalSavedMinor;
  const details = () => elementsIn(h.tree.props.walletFooter).find(node => node.type === "details");
  assert.equal(h.tree.props.savedCount, 1);
  assert.equal(h.tree.props.walletState.unavailable, 1);
  assert.equal(h.tree.props.walletCards.length, 0);
  assert.ok(details() && !details().props.open);
  const actions = elementsIn(details()).filter(node => node.type === "button" &&
    /^Remove unavailable voucher 1\b/.test(node.props["aria-label"]));
  assert.equal(actions.length, 1);
  assert.equal(actions[0].props.disabled, false);
  await actions[0].props.onClick(); h.render();
  assert.equal(h.bookmarks.size, 0); assert.equal(h.tree.props.savedCount, 0); assert.equal(details(), undefined);
  assert.equal(h.tree.props.walletState.unavailable, 0);
  const remove = h.requests.find(row => row.method === "DELETE");
  assert.equal(remove.path, "/api/rewards/saved-wallet/saved-unavailable");
  assert.deepEqual(JSON.parse(remove.body), {}); assert.equal(remove.headers["Content-Type"], "application/json");
  h.tree.props.onViewChange("wallet"); await h.flush();
  assert.equal(h.tree.props.savedCount, 0); assert.equal(details(), undefined);
  assert.equal(h.tree.props.totalSavedMinor, savings);
  assert.ok(!h.requests.some(row => /\/(claims|redeem|redemption)/.test(row.path)));
});

test("redeem opens freshly checked published terms; browsing cannot confirm merchant redemption", async () => {
  const h = mount(); await h.openShop(); const card = h.tree.props.cards[0];
  await h.tree.props.onRedeem(card); h.render();
  assert.equal(h.tree.props.modalOpen, true); assert.equal(h.tree.props.children.props.checkout.offer.slug, card.offerSlug);
  assert.equal(h.requests.at(-1).method, "GET"); assert.match(h.requests.at(-1).path, /\/offers\/urban-edit-ten$/);
  assert.ok(!h.requests.some(row => row.path.includes("/claims") || row.path.includes("/redemption"))); h.unmount();
});

test("failed wallet refresh clears prior private saved cards and disables unknown saves", async () => {
  const h = mount(); await h.openShop(); const card = h.tree.props.cards[0]; await h.tree.props.onToggleSave(card.id); h.render(); assert.equal(h.tree.props.walletCards.length, 1);
  h.setFailWallet(true); h.tree.props.onViewChange("wallet"); await h.flush();
  assert.equal(h.tree.props.walletCards.length, 0); assert.equal(h.tree.props.savedIds.length, 0); assert.equal(h.tree.props.canSaveCard(card), false); assert.equal(h.tree.props.cards.length, 0); h.unmount();
});

test("switching views refreshes saved status after another device removes a bookmark", async () => {
  const h = mount(); await h.openShop(); const card = h.tree.props.cards[0]; await h.tree.props.onToggleSave(card.id); h.render();
  assert.ok(h.tree.props.savedIds.includes(card.id)); h.bookmarks.clear(); h.tree.props.onViewChange("explore"); await h.flush(); await h.flush();
  assert.ok(!h.tree.props.savedIds.includes(card.id)); assert.equal(h.tree.props.walletCards.length, 0); h.unmount();
});

test("a stale shop response cannot overwrite a new location selection", async () => {
  let release;
  const h = mount({ handler: request => request.path === "/api/rewards/discovery/shops/urban-edit?page=1" ? new Promise(resolve => { release = resolve; }) : undefined });
  const pending = h.pane().actions.shop("urban-edit"); h.render(); h.pane().actions.chooseLocation({ locality: "Valletta", countryCode: "MT" }); h.render();
  release({ ok: true, shop: { slug: "urban-edit", name: "Old shop" }, offers: [], page: 1, hasMore: false }); await pending; h.render();
  assert.equal(h.pane().state.step, "categories"); assert.equal(h.pane().state.location.locality, "Valletta"); assert.equal(h.pane().shopData, null); h.unmount();
});

test("late reads after component unmount do not update shopper state", async () => {
  let release; const h = mount({ handler: request => request.path.startsWith("/api/rewards/discovery/locations") ? new Promise(resolve => { release = resolve; }) : undefined });
  const pending = h.pane().actions.locations(); h.unmount(); release({ ok: true, locations: [], page: 1, hasMore: false }); await pending;
  assert.equal(h.afterUnmount, 0);
});

test("revoked shopper membership clears checkout, uses and wallet and rejects late successful reads", async () => {
  let forbidden = false, releaseSavings;
  const h = mount({ handler: request => {
    if (!forbidden) return undefined;
    if (request.path.startsWith("/api/rewards/saved-wallet?page=")) return { ok: false, code: "FORBIDDEN" };
    if (request.path === "/api/rewards/savings") return new Promise(resolve => { releaseSavings = resolve; });
    return undefined;
  } });
  await h.openShop(); const card = h.tree.props.cards[0]; await h.tree.props.onToggleSave(card.id); h.render();
  await h.tree.props.onRedeem(card); h.render(); assert.equal(h.tree.props.modalOpen, true);
  forbidden = true; h.tree.props.onViewChange("wallet"); await h.flush();
  assert.equal(h.tree.props.modalOpen, false); assert.equal(h.tree.props.cards.length, 0); assert.equal(h.tree.props.walletCards.length, 0);
  assert.equal(h.tree.props.savedIds.length, 0); assert.equal(h.tree.props.totalSavedMinor, null);
  const after = h.requests.length;
  releaseSavings({ ok: true, checkedAt: NOW, period: { kind: "ALL_TIME", through: NOW }, paymentEvidence: "UNAVAILABLE", currencies: [] });
  await h.flush(); h.tree.props.onViewChange("wallet"); await h.flush();
  assert.equal(h.tree.props.totalSavedMinor, null); assert.equal(h.requests.length, after); h.unmount();
});

test("temporary wallet outages do not invalidate the shopper or an open checkout", async () => {
  let unavailable = false;
  const h = mount({ handler: request => unavailable && request.path.startsWith("/api/rewards/saved-wallet?page=") ? { ok: false, code: "UNAVAILABLE" } : undefined });
  await h.openShop(); await h.tree.props.onRedeem(h.tree.props.cards[0]); h.render();
  unavailable = true; h.tree.props.onViewChange("wallet"); await h.flush();
  assert.equal(h.tree.props.modalOpen, true); assert.equal(h.tree.props.cards.length, 2);
  unavailable = false; const before = h.requests.length; h.tree.props.onViewChange("wallet"); await h.flush();
  assert.ok(h.requests.length > before); assert.equal(h.tree.props.modalOpen, true); h.unmount();
});

test("a checkout credential access denial removes the modal and aborts its child flow", async () => {
  const h = mount({ handler: request => request.path === "/api/rewards/claims/issued-fixture/credential" ? { ok: false, code: "FORBIDDEN" } : undefined });
  await h.openShop(); await h.tree.props.onRedeem(h.tree.props.cards[0]); h.render();
  assert.equal(h.tree.props.modalOpen, true);
  const response = await h.tree.props.children.props.transport("/api/rewards/claims/issued-fixture/credential", { method: "POST", body: "{}" });
  assert.equal(response.code, "FORBIDDEN"); h.render();
  assert.equal(h.tree.props.modalOpen, false); assert.equal(h.tree.props.cards.length, 0); assert.equal(h.tree.props.savedIds.length, 0); h.unmount();
});

test("checkout denial inspection preserves the native response body for the existing claim flow", async () => {
  const h = mount({ handler: request => request.path === "/api/rewards/claims/issued-fixture/credential"
    ? Response.json({ ok: false, code: "FORBIDDEN" }, { status: 403 }) : undefined });
  await h.openShop(); await h.tree.props.onRedeem(h.tree.props.cards[0]); h.render();
  const response = await h.tree.props.children.props.transport("/api/rewards/claims/issued-fixture/credential", { method: "POST", body: "{}" });
  assert.equal(response.bodyUsed, false); assert.deepEqual(await response.json(), { ok: false, code: "FORBIDDEN" });
  h.render(); assert.equal(h.tree.props.modalOpen, false); assert.equal(h.tree.props.onRedeem, undefined); h.unmount();
});

test("disabled checkout opens voucher terms without a claim or checkout action", async t => {
  const h = mount({ enableClaims: false });
  t.after(() => h.unmount());
  await h.openShop();
  assert.equal(h.tree.props.detailsOnly, true);
  await h.tree.props.onRedeem(h.tree.props.cards[0]); h.render();
  const dialog = h.tree.props.children;
  assert.equal(dialog.props.enableClaims, false);
  const html = require("react-dom/server").renderToStaticMarkup(dialog.type(dialog.props));
  assert.match(html, /Terms and conditions/);
  assert.match(html, /Checkout is not available/);
  assert.doesNotMatch(html, /Get coupon|Get test coupon|Redeem Now/);
  assert.ok(h.requests.every(row => !row.path.includes("/claims")));
});

test("connected review-only checkout keeps the test mode from cards through the claim dialog", async t => {
  const h = mount({ reviewOnly: true });
  t.after(() => h.unmount());
  await h.openShop();
  assert.equal(h.tree.props.reviewOnly, true);
  assert.equal(h.tree.props.detailsOnly, false);
  await h.tree.props.onRedeem(h.tree.props.cards[0]); h.render();
  const dialog = h.tree.props.children;
  assert.equal(dialog.props.reviewOnly, true);
  const claim = elementsIn(dialog.type(dialog.props)).find(node => node.type.name === "ClaimOfferAction");
  assert.equal(claim.props.reviewOnly, true);
  assert.equal(claim.props.qrTestOnly, false);
  assert.equal(h.requests.some(row => row.path.includes("/claims")), false);
});

test("connected QR checkout keeps the voucher through a failed replacement, reads recovery once and clears on access loss", async t => {
  const endpoint = "/api/rewards/claims/issued-fixture/credential";
  const recovered = { ok: true, qrTestOnly: true, qrVersion: ["b".repeat(64), "e".repeat(64)].join("."), token: "c".repeat(64) };
  const success = Response.json(recovered);
  success.clone = () => { throw new Error("A mobile QR reply must be read only once"); };
  const replies = [Response.json({ ok: false, code: "UNAVAILABLE" }, { status: 503 }),
    new Response('{"ok":'), success, new Response(null, { status: 403 })];
  const h = mount({ qrTestOnly: true, handler: request => request.path === endpoint ? replies.shift() : undefined });
  t.after(() => h.unmount());
  await h.openShop(); const card = h.tree.props.cards[0];
  await h.tree.props.onRedeem(card); h.render();
  const body = { replaceVersion: ["a".repeat(64), "d".repeat(64)].join(".") };
  const retry = () => {
    const { transport, qrTestOnly } = h.tree.props.children.props;
    assert.equal(qrTestOnly, true);
    return checkoutUi.checkoutRequest(transport, endpoint, { method: "POST", body, qrTestOnly });
  };
  for (const code of ["UNAVAILABLE", "QR_RESPONSE"]) {
    await assert.rejects(retry(), { code }); h.render();
    assert.equal(h.tree.props.modalOpen, true);
    assert.equal(h.tree.props.children.props.checkout.offer.slug, card.offerSlug);
  }
  assert.deepEqual(await retry(), recovered); h.render();
  assert.equal(success.bodyUsed, true); assert.equal(h.tree.props.modalOpen, true);
  await assert.rejects(retry(), { code: "FORBIDDEN" }); h.render();
  assert.equal(h.tree.props.modalOpen, false); assert.equal(h.tree.props.cards.length, 0);
  const attempts = h.requests.filter(request => request.path === endpoint);
  assert.equal(attempts.length, 4);
  for (const request of attempts) {
    assert.equal(request.headers["X-Ruvanas-QR-Test"], "2");
    assert.deepEqual(JSON.parse(request.body), body);
  }
});

test("a terminal savings denial also clears private wallet and current offers", async () => {
  let denied = false;
  const h = mount({ handler: request => denied && request.path === "/api/rewards/savings" ? { ok: false, code: "FORBIDDEN" } : undefined });
  await h.openShop(); await h.tree.props.onToggleSave(h.tree.props.cards[0].id); h.render();
  denied = true; h.tree.props.onViewChange("wallet"); await h.flush(); await h.flush();
  assert.equal(h.tree.props.cards.length, 0); assert.equal(h.tree.props.walletCards.length, 0); assert.equal(h.tree.props.savedIds.length, 0);
  assert.equal(h.tree.props.totalSavedMinor, null); assert.equal(h.tree.props.onRedeem, undefined); h.unmount();
});

for (const [label, status, code] of [["expired session", 401, "UNAUTHENTICATED"], ["revoked membership", 403, "FORBIDDEN"]]) {
  test(`${label} credential denial clears private state and discards late wallet and offer successes`, async t => {
    // This uses the real connected component with a hook harness and synthetic
    // transport. It checks client handling of a denial, not server expiry policy.
    const pending = []; let holdReads = false;
    const h = mount({ handler: request => {
      if (!holdReads) return undefined;
      if (request.path === "/api/rewards/claims/issued-fixture/credential") return Response.json({ ok: false, code }, { status });
      if (request.path.startsWith("/api/rewards/saved-wallet?page=") || request.path.endsWith("/offers/urban-edit-ten")) {
        return new Promise(resolve => pending.push({ request, resolve }));
      }
      return undefined;
    } });
    t.after(() => h.unmount());
    await h.openShop(); const card = h.tree.props.cards[0];
    await h.tree.props.onToggleSave(card.id); h.render();
    await h.tree.props.onRedeem(card); h.render();
    const priorCheckout = h.tree.props.children.props.checkout;
    const priorWallet = { ok: true, items: [...h.bookmarks.values()], savedCount: 1, page: 1, hasMore: false };
    const checkoutTransport = h.tree.props.children.props.transport;
    assert.equal(h.tree.props.walletCards.length, 1); assert.equal(h.tree.props.modalOpen, true);
    holdReads = true;
    h.tree.props.onViewChange("wallet");
    const delayedOffer = h.tree.props.onRedeem(card); h.render();
    assert.equal(pending.length, 2);
    const denial = await checkoutTransport("/api/rewards/claims/issued-fixture/credential", { method: "POST", body: "{}" });
    assert.equal(denial.status, status); assert.equal(denial.bodyUsed, false);
    assert.deepEqual(await denial.json(), { ok: false, code }); h.render();
    const assertCleared = () => {
      assert.equal(h.tree.props.modalOpen, false); assert.equal(h.tree.props.children, null);
      assert.equal(h.tree.props.cards.length, 0); assert.equal(h.tree.props.walletCards.length, 0);
      assert.equal(h.tree.props.savedIds.length, 0); assert.equal(h.tree.props.totalSavedMinor, null);
      assert.equal(h.tree.props.onRedeem, undefined); assert.equal(h.tree.props.onToggleSave, undefined);
      assert.equal(h.tree.props.canSaveCard(card), false);
    };
    assertCleared();
    assert.ok(pending.every(row => row.request.signal.aborted));
    // Deliberately ignore AbortSignal, as an already-completed server response
    // can still arrive after the UI has learned that authority was lost.
    for (const row of pending) row.resolve(Response.json(row.request.path.includes("saved-wallet") ? priorWallet : { ok: true, shop: priorCheckout.shop, offer: priorCheckout.offer }));
    await delayedOffer; await h.flush(); assertCleared();
    const count = h.requests.length; h.tree.props.onViewChange("wallet"); await h.flush();
    assert.equal(h.requests.length, count); assertCleared();
    assert.equal(h.bookmarks.size, 1, "client clearing must not delete persisted synthetic history");
  });
}

test("existing account navigation has a focusable account destination with sign-out", () => {
  const h = mount(), account = h.tree.props.accountActions;
  assert.equal(account.type, "section"); assert.equal(account.props.id, "account"); assert.equal(account.props.tabIndex, -1);
  assert.equal(account.props["aria-label"], "Your Rewards account");
  assert.ok(account.props.children.some(child => child?.type === "button" && child.props.children === "Sign out of Rewards"));
  h.unmount();
});

test("the account still opens issued vouchers and receipts when claims are enabled", t => {
  for (const enableClaims of [false, true]) {
    const h = mount({ enableClaims }); t.after(() => h.unmount());
    const links = elementsIn(h.tree.props.accountActions).filter(node => node.type === "a" && node.props.href === "/rewards/wallet");
    assert.equal(links.length, enableClaims ? 1 : 0);
    if (enableClaims) {
      assert.match(links[0].props.children, /Issued vouchers & receipts/);
      const visits = [];
      h.window.location.assign = path => visits.push(path);
      links[0].props.onClick({ preventDefault() {} });
      assert.deepEqual(visits, ["/rewards/wallet"]);
    }
  }
});

test("subscription testing appears only with its explicit gate and disappears on access loss", async () => {
  for (const enableBilling of [undefined, false, "true", true]) {
    let deny = false;
    const h = mount({ enableBilling, handler: request => deny && request.path.startsWith("/api/rewards/saved-wallet?") ? new Response(null, { status: 403 }) : undefined });
    const link = () => h.tree.props.accountActions.props.children.some(child => child?.type === "a" && child.props.href === "/rewards/subscription");
    assert.equal(link(), enableBilling === true);
    deny = true; h.tree.props.onViewChange("wallet"); await h.flush();
    assert.equal(link(), false); h.unmount();
  }
});

for (const [status, body] of [[401, JSON.stringify({ error: "Rewards pilot sign-in required." })], [403, null]]) {
  for (const via of ["wallet", "credential"]) {
    test(`connected ${via} HTTP ${status} without a service envelope clears all private state`, async t => {
      let deny = false, deniedResponse;
      const h = mount({ handler: request => {
        const target = via === "wallet" ? request.path.startsWith("/api/rewards/saved-wallet?page=") : request.path.endsWith("/credential");
        if (deny && target) return deniedResponse = new Response(body, { status });
        return undefined;
      } }); t.after(() => h.unmount());
      await h.openShop(); const card = h.tree.props.cards[0];
      await h.tree.props.onToggleSave(card.id); h.render(); await h.tree.props.onRedeem(card); h.render();
      deny = true;
      if (via === "wallet") { h.tree.props.onViewChange("wallet"); await h.flush(); }
      else { await h.tree.props.children.props.transport("/api/rewards/claims/synthetic/credential", { method: "POST" }); h.render(); }
      assert.equal(deniedResponse.bodyUsed, false);
      assert.equal(h.tree.props.modalOpen, false); assert.equal(h.tree.props.cards.length, 0); assert.equal(h.tree.props.walletCards.length, 0);
      assert.equal(h.tree.props.savedIds.length, 0); assert.equal(h.tree.props.totalSavedMinor, null); assert.equal(h.tree.props.onRedeem, undefined);
      assert.equal(h.bookmarks.size, 1);
    });
  }
}
