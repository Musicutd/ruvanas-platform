import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as voucherUi from "../lib/retail-rewards/vivid-voucher-ui.mjs";
import { connectedVoucherCards, connectedWalletCards, walletPageCards } from "../lib/retail-rewards/connected-voucher-ui.mjs";
import { createShopperMobilePreview } from "./fixtures/shopper-mobile-preview.mjs";

const require = createRequire(import.meta.url), React = require("react"), { renderToStaticMarkup } = require("react-dom/server");
const babel = require("next/dist/compiled/babel/core");
const styles = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
function component(name, mocks, react = React) {
  const code = babel.transformSync(readFileSync(new URL(`../app/rewards/${name}.js`, import.meta.url), "utf8"), {
    filename: `${name}.js`, babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
  }).code;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, setTimeout, clearTimeout,
    require(value) {
      if (value === "react") return react;
      if (value.startsWith("react/jsx-")) return require(value);
      if (value.startsWith("@babel/runtime/")) return require(value.replace("@babel/runtime/", "next/dist/compiled/@babel/runtime/"));
      if (value.endsWith(".module.css")) return styles;
      if (Object.hasOwn(mocks, value)) return mocks[value];
      throw new Error(`Unexpected component dependency: ${value}`);
    }
  });
  return module.exports;
}
const cardModule = component("VividVoucherCard", {
  "@/lib/retail-rewards/vivid-voucher-ui.mjs": voucherUi,
  "./VoucherArtwork": component("VoucherArtwork", {})
});
const Card = cardModule.default;
const dashboardMocks = {
  "./VividVoucherCard": cardModule,
  "./ShopBrowsePane": { __esModule: true, default: () => null, initialShopBrowse: () => ({ location: "" }) },
  "@/lib/retail-rewards/connected-voucher-ui.mjs": { walletPageCards }
};
const preview = createShopperMobilePreview({ delayMs: 0, clock: () => new Date("2026-11-22T12:00:00.000Z") });
const data = await preview.transport("/api/rewards/discovery/shops/urban-edit?page=1", {});
const controls = html => [...html.matchAll(/<button\b[^>]*aria-label="([^"]+)"/g)].map(match => match[1]);
const render = (cards, saved = false) => renderToStaticMarkup(React.createElement(React.Fragment, null, ...cards.map(card =>
  React.createElement(Card, { key: card.id, card: { ...card, code: "ab".repeat(32), qrPayload: `RUVANAS-REWARDS:1:${"ab".repeat(32)}`, credentialExpiresAt: "2099-01-01T00:00:00.000Z" }, saved, onSave() {}, onRedeem() {} }))));

test("same-shop offers have distinct flip, copy, save, remove and redeem button names", () => {
  const cards = connectedVoucherCards(data.shop, data.offers);
  assert.equal(cards.length, 2); assert.equal(cards[0].shopName, cards[1].shopName);
  assert.notEqual(cards[0].accessibleName, cards[1].accessibleName);
  const names = controls(render(cards));
  for (const card of cards) {
    for (const name of [`Flip ${card.accessibleName} voucher`, `Back to ${card.accessibleName} voucher`, `Copy ${card.accessibleName} code`, `Save ${card.accessibleName} to wallet`, `Redeem ${card.accessibleName} voucher`]) {
      assert.equal(names.filter(value => value === name).length, 1, name);
    }
  }
  assert.equal(new Set(names).size, names.length);
  const saved = controls(render(cards, true));
  for (const card of cards) assert.equal(saved.filter(value => value === `Remove ${card.accessibleName} from wallet`).length, 1);
});

test("identical titles use distinct stable spoken numbers in browse and saved wallet", () => {
  const offers = data.offers.map(offer => ({ ...offer, terms: { ...offer.terms, title: "Weekend offer" } }));
  const forward = connectedVoucherCards(data.shop, offers), reverse = connectedVoucherCards(data.shop, [...offers].reverse());
  assert.deepEqual(new Set(forward.map(card => card.accessibleName)), new Set(["Urban Edit — Weekend offer — voucher 1", "Urban Edit — Weekend offer — voucher 2"]));
  for (const card of forward) assert.equal(reverse.find(value => value.id === card.id).accessibleName, card.accessibleName);
  const wallet = connectedWalletCards(offers.map((offer, index) => ({ id: `saved-${index}`, status: "AVAILABLE", shop: data.shop, offer })));
  assert.deepEqual(wallet.map(card => card.accessibleName), forward.map(card => card.accessibleName));
  assert.equal(new Set(controls(render(forward))).size, controls(render(forward)).length);
});

test("the voucher back shows the updated use count without an extra flip", () => {
  const card = connectedVoucherCards(data.shop, data.offers)[0];
  for (const usesLabel of ["2 uses left", "1 use left", "No uses left"]) {
    // Connected cards use the separate checkout dialog. The render() helper
    // above injects an active QR credential, so render the actual card here.
    const markup = renderToStaticMarkup(React.createElement(Card, { card: { ...card, usesLabel } }));
    const back = markup.split('data-voucher-face="back"')[1];
    assert.ok(back.includes(usesLabel));
  }
});

test("disabled checkout shows only terms on each card and hides any stale code", () => {
  const cards = connectedVoucherCards(data.shop, data.offers).map(card => ({ ...card, code: "ab".repeat(32),
    qrPayload: `RUVANAS-REWARDS:1:${"ab".repeat(32)}`, credentialExpiresAt: "2099-01-01T00:00:00.000Z" }));
  const Dashboard = component("ShopperVoucherDashboard", dashboardMocks).default;
  const html = renderToStaticMarkup(React.createElement(Dashboard, { detailsOnly: true, cards, onRedeem() {},
    renderExplore: renderCard => cards.map(renderCard) }));
  for (const card of cards) assert.ok(controls(html).includes(`View terms for ${card.accessibleName}`));
  assert.match(html, /Checkout unavailable/);
  assert.doesNotMatch(html, /Redeem Now|aria-label="Redeem|Prepare at checkout|Test checkout|Private checkout QR code|(?:ab){32}/);
});

test("review-only cards label the test, hide stale credentials and omit redemption actions", () => {
  const cards = connectedVoucherCards(data.shop, data.offers);
  for (const card of cards) {
    const markup = renderToStaticMarkup(React.createElement(Card, { reviewOnly: true, onRedeem() {},
      card: { ...card, code: "ab".repeat(32), qrPayload: `RUVANAS-REWARDS:1:${"ab".repeat(32)}`, credentialExpiresAt: "2099-01-01T00:00:00.000Z" } }));
    assert.ok(controls(markup).includes(`Test checkout for ${card.accessibleName}`));
    assert.match(markup, /Redemption disabled/);
    assert.doesNotMatch(markup, /Redeem Now|aria-label="Redeem|Private checkout QR code|(?:ab){32}/);
  }
});

const walletReact = { ...React, useState(initial) { return React.useState(initial === "explore" ? "wallet" : initial); } };
const Wallet = component("ShopperVoucherDashboard", dashboardMocks, walletReact).default;
function renderWallet({ walletCards = [], savedCount = walletCards.length, state, ...props } = {}) {
  return renderToStaticMarkup(React.createElement(Wallet, {
    walletCards, savedIds: walletCards.map(card => card.id), savedCount,
    walletState: { ready: true, busy: false, unavailable: 0, paged: false, ...state }, ...props
  }));
}

test("My Wallet distinguishes unavailable favourites, empty pages, loading and failed reads from no saves", () => {
  const unavailable = renderWallet({ savedCount: 5, state: { unavailable: 5 } });
  assert.match(unavailable, /<h2>All 5 saved vouchers are unavailable<\/h2>/);
  assert.doesNotMatch(unavailable, /No saved vouchers yet|Save to Wallet|type="search"|Tap a card to flip/);
  const page = renderWallet({ savedCount: 30, state: { unavailable: 5, paged: true } });
  assert.match(page, /<h2>No cards to show on this page<\/h2>/);
  assert.doesNotMatch(page, /All 30 saved vouchers are unavailable|No saved vouchers yet/);
  const empty = renderWallet();
  assert.match(empty, /<h2>No saved vouchers yet<\/h2>/);
  assert.match(empty, /Explore vouchers/);
  const loading = renderWallet({ state: { ready: false, busy: true } });
  const removing = renderWallet({ savedCount: 1, state: { ready: true, busy: true } });
  assert.match(removing, /Loading your wallet/);
  assert.doesNotMatch(removing, /couldn’t be displayed|No saved vouchers yet|Explore vouchers/);
  const denied = renderWallet({ state: { ready: false, accessUnavailable: true } });
  assert.match(denied, /Sign in to Rewards again/);
  assert.doesNotMatch(denied, /Refresh your wallet|Explore vouchers/);
  assert.match(loading, /<h2>Loading your wallet…<\/h2>/);
  const error = renderWallet({ state: { ready: false } });
  assert.match(error, /<h2>Wallet unavailable<\/h2>/);
  assert.doesNotMatch(error, /No saved vouchers yet|Save to Wallet|0 saved in total/);
});

test("My Wallet counts Today on the current page and shows today’s cards first without changing checkout mode", () => {
  const [later, today] = connectedWalletCards(data.offers.map((offer, index) => ({
    id: `saved-${index}`, status: "AVAILABLE", shop: data.shop,
    offer: index === 0 ? { ...offer, terms: { ...offer.terms, eligibleWeekdays: [1] } } : offer
  })), new Date("2026-11-22T12:00:00Z"));
  const props = { walletCards: [later, today], savedCount: 27, state: { paged: true }, onRedeem() {} };
  const html = renderWallet(props);
  assert.match(html, /27 saved in total/);
  assert.match(html, /aria-pressed="true">All <span>2<\/span>/);
  assert.match(html, /aria-pressed="false">Today <span>1<\/span>/);
  assert.match(html, /aria-label="Sort saved vouchers"/);
  assert.deepEqual(controls(html).filter(name => name.startsWith("Flip ")),
    [`Flip ${today.accessibleName} voucher`, `Flip ${later.accessibleName} voucher`]);
  for (const [mode, label] of [["detailsOnly", "View terms"], ["reviewOnly", "Test checkout"], ["qrTestOnly", "Test QR"]]) {
    const markup = renderWallet({ ...props, [mode]: true });
    assert.ok(controls(markup).includes(`${label} for ${today.accessibleName}`));
    assert.ok(controls(markup).includes(`View terms for ${later.accessibleName}`));
    assert.doesNotMatch(markup, /Redeem Now|aria-label="Redeem/);
  }
});

test("clearing an empty wallet search also clears the Today filter and restores the cards", () => {
  const cells = [];
  let cursor, tree;
  const Dashboard = component("ShopperVoucherDashboard", dashboardMocks, {
    ...React, useEffect() {}, useRef: current => ({ current }),
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], value => { cells[i] = value; }];
    }
  }).default;
  const cards = connectedVoucherCards(data.shop, data.offers).map(card => ({ ...card, today: false }));
  function draw() {
    cursor = 0;
    tree = Dashboard({ walletState: { ready: true }, walletCards: cards, savedIds: cards.map(card => card.id), savedCount: cards.length });
    return renderToStaticMarkup(tree);
  }
  function find(predicate, node = tree) {
    if (!React.isValidElement(node)) return;
    if (predicate(node)) return node;
    for (const child of React.Children.toArray(node.props.children)) {
      const match = find(predicate, child);
      if (match) return match;
    }
  }
  const text = node => React.isValidElement(node) ? React.Children.toArray(node.props.children).map(text).join("") : String(node);
  const click = label => find(node => node.type === "button" && text(node).trim().startsWith(label)).props.onClick();
  draw();
  click("My Wallet");
  assert.match(draw(), /2 results/);
  click("Today");
  assert.match(draw(), /<h2>No vouchers for today<\/h2>/);
  find(node => node.type === "input" && node.props.type === "search").props.onChange({ target: { value: "No such shop" } });
  assert.match(draw(), /<h2>No matching vouchers<\/h2>/);
  click("Show all cards");
  const restored = draw();
  assert.match(restored, /2 results/);
  assert.doesNotMatch(restored, /No such shop|No matching vouchers|No saved vouchers yet/);
});

test("stack controls distinguish each saved offer from the same shop", () => {
  const cards = connectedVoucherCards(data.shop, data.offers);
  const stackReact = { ...React, useState(initial) { return React.useState(initial === "explore" ? "stack" : initial); } };
  const Dashboard = component("ShopperVoucherDashboard", dashboardMocks, stackReact).default;
  const names = controls(renderToStaticMarkup(React.createElement(Dashboard, { cards, walletCards: cards, savedIds: cards.map(card => card.id) })));
  for (const card of cards) {
    assert.equal(names.filter(value => value === `Select ${card.accessibleName} card`).length, 1);
    assert.equal(names.filter(value => value === `Show ${card.accessibleName}`).length, 1);
  }
});

test("fictional cards keep previous labels and spoken names remain plain escaped text", () => {
  const card = { ...connectedVoucherCards(data.shop, [data.offers[0]])[0], accessibleName: undefined, shopName: "Fuego Kitchen" };
  assert.ok(controls(render([card])).includes("Flip Fuego Kitchen voucher"));
  const malicious = connectedVoucherCards({ ...data.shop, name: "Shop\n\u202eName" }, [{ ...data.offers[0], terms: { ...data.offers[0].terms, title: '<script>alert("bad")</script>' } }]);
  assert.equal(malicious[0].accessibleName.startsWith("Shop Name — "), true);
  assert.doesNotMatch(render(malicious), /<script>/);
});
