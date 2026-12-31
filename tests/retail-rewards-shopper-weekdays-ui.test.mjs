import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import * as checkout from "../lib/retail-rewards/checkout-ui.mjs";
import * as qr from "../lib/retail-rewards/checkout-qr.mjs";
import * as receipts from "../lib/retail-rewards/receipt-contracts.mjs";
import * as shopper from "../lib/retail-rewards/shopper-ui.mjs";
import * as offerUi from "../lib/retail-rewards/offer-ui.mjs";
import * as cards from "../lib/retail-rewards/vivid-voucher-ui.mjs";
import * as connected from "../lib/retail-rewards/connected-voucher-ui.mjs";
import * as offers from "../lib/retail-rewards/offer-contracts.mjs";
import { connectedVoucherCard, connectedWalletCards } from "../lib/retail-rewards/connected-voucher-ui.mjs";
import { createShopperMobilePreview } from "./fixtures/shopper-mobile-preview.mjs";

const sunday = new Date("2026-11-22T22:59:59Z"), monday = new Date("2026-11-22T23:00:00Z");
const fixture = createShopperMobilePreview({ clock: () => sunday, delayMs: 0 });
const { shop, offers: [original] } = await fixture.transport("/api/rewards/discovery/shops/urban-edit", {});
const terms = { ...original.terms, eligibleWeekdays: [1, 3] }, offer = { ...original, terms };
const claim = { ...fixture.loadSampleWallet().claims[0], terms };
const label = "Mon, Wed (Europe/Malta)";

test("the voucher's local midnight changes eligibility independently of uses and expiry", () => {
  const before = connectedVoucherCard(shop, offer, sunday), after = connectedVoucherCard(shop, offer, monday);
  assert.equal(before.weekdays, label);
  assert.equal(before.offDay, true);
  assert.deepEqual({ ...before, offDay: false }, after);
  assert.equal(before.disabled, false);
  assert.equal(before.usesLeft, 7);
  const [saved] = connectedWalletCards([{ id: "saved", status: "AVAILABLE", shop, offer }], sunday);
  assert.equal(saved.weekdays, label);
  assert.equal(saved.savedId, "saved");
  const allDays = { ...offer, terms: { ...terms, eligibleWeekdays: [1, 2, 3, 4, 5, 6, 7] } };
  assert.deepEqual(connectedVoucherCard(shop, allDays, sunday), connectedVoucherCard(shop, original, sunday));
});

test("QR refresh accepts copied days but refuses changed, missing, malformed or added restrictions", () => {
  const received = JSON.parse(JSON.stringify(claim));
  assert.equal(checkout.matchesIssuedVoucher(claim, received), true);
  assert.equal(checkout.matchesIssuedVoucher({ ...claim, terms: original.terms }, received), false);
  assert.equal(checkout.sameOfferWeekdays(terms, { ...terms, timezone: "UTC" }), false);
  assert.equal(connectedVoucherCard(shop, { ...offer, terms: { ...terms, timezone: undefined } }), null);
  const invalid = [null, [], [1, 1], [3, 1], [1, "3"], "1,3", [0, 8]];
  for (const days of [undefined, [1], [1, 3, 5], ...invalid]) {
    assert.equal(checkout.matchesIssuedVoucher(claim, { ...received, terms: { ...terms, eligibleWeekdays: days } }), false);
  }
  for (const days of invalid) {
    assert.equal(connectedVoucherCard(shop, { ...offer, terms: { ...terms, eligibleWeekdays: days } }), null);
  }
});

// Use the shipped JSX with an in-memory clock and responses. No browser,
// network, camera or live voucher is needed.
const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const { renderToStaticMarkup } = require("react-dom/server");
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
function load(path, react = React, clock = () => sunday, globals = {}) {
  const code = babel.transformSync(readFileSync(new URL(`../app/${path}.js`, import.meta.url), "utf8"), {
    filename: `${path}.js`, babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
  }).code;
  const mocks = { react, "@/lib/retail-rewards/vivid-voucher-ui.mjs": cards, "@/lib/retail-rewards/checkout-ui.mjs": checkout,
    "./ShopperVoucherDashboard": () => null, "./ConnectedShopBrowsePane": { ConnectedPagination: () => null },
    "./ShopperClaimsClient": { ClaimOfferAction: () => "Claim now" }, "@/lib/retail-rewards/offer-contracts.mjs": offers,
    "@/lib/retail-rewards/connected-voucher-ui.mjs": connected,
    "@/lib/retail-rewards/checkout-qr.mjs": qr, "@/lib/retail-rewards/receipt-contracts.mjs": receipts,
    "@/lib/retail-rewards/offer-ui.mjs": offerUi, "@/lib/retail-rewards/checkout-scanner.mjs": {},
    "@/lib/retail-rewards/reversal-ui.mjs": {}, "./ShopperChrome": { ShopperHeader: () => null, ShopperNav: () => null },
    "@/lib/retail-rewards/shopper-ui.mjs": { ...shopper, shopperCouponSummary: t => shopper.shopperCouponSummary(t, clock()),
      shopperRedemptionDays: t => shopper.shopperRedemptionDays(t, clock()) } };
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, AbortController, setTimeout, clearTimeout, crypto,
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [clock().getTime()])); }
      static now() { return clock().getTime(); }
    }, ...globals,
    require(name) {
      if (name === "./useVoucherClock") return load("rewards/useVoucherClock", react, clock, globals);
      if (name === "./VoucherArtwork") return load("rewards/VoucherArtwork", react, clock, globals);
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.endsWith(".module.css")) return {};
      if (name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw new Error(`Unexpected dependency ${name}`);
    } });
  return module.exports;
}

test("the open shopper dialog and wallet cross Malta midnight locally without requesting a code", async () => {
  const cells = [], effects = [], timers = new Map(), requests = [];
  let cursor, now = sunday, changes = 0;
  const hooks = { ...React,
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], next => { cells[i] = typeof next === "function" ? next(cells[i]) : next; changes++; }];
    },
    useRef(current) { return cells[cursor++] ??= { current }; },
    useEffect(fn, deps) {
      const i = cursor++, old = cells[i];
      if (!old || deps.some((d, j) => !Object.is(d, old.deps[j]))) {
        effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; });
      }
    }
  };
  const document = Object.assign(new EventTarget(), { hidden: false });
  const Dashboard = load("rewards/ConnectedShopperDashboard", hooks, () => now, {
    document, window: Object.assign(new EventTarget(), { location: {} }),
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
      static now() { return now.getTime(); }
    },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); }
  }).default;
  const timed = { ...offer, terms: { ...terms, endsAt: "2026-11-22T23:01:17.000Z" } };
  const props = { enableClaims: true, initialSavings: {}, initialWallet: { ok: true, savedCount: 1,
    items: [{ id: "saved", status: "AVAILABLE", shop, offer: timed }] },
    transport: async path => { requests.push(path); return { ok: true, shop, offer: timed }; } };
  function draw() {
    cursor = 0;
    const tree = Dashboard(props);
    while (effects.length) effects.shift()();
    return tree.props;
  }
  const before = draw();
  assert.equal(before.walletCards[0].offDay, true);
  assert.equal(before.walletCards[0].today, false);
  await before.onRedeem(before.walletCards[0]);
  assert.match(renderToStaticMarkup(draw().children), /Not valid today/);
  assert.deepEqual([...timers.values()], [1000]);
  const count = changes;
  now = monday;
  [...timers.keys()][0]();
  assert.equal(changes, count + 1);
  const after = draw();
  assert.equal(after.walletCards[0].offDay, false);
  assert.equal(after.walletCards[0].today, true);
  assert.match(renderToStaticMarkup(after.children), /Claim now/);
  assert.deepEqual([...timers.values()], [60_000]);
  now = new Date("2026-11-22T23:01:00Z");
  [...timers.keys()][0]();
  assert.equal(draw().walletCards.length, 1);
  assert.deepEqual([...timers.values()], [17_000]);
  now = new Date(timed.terms.endsAt);
  [...timers.keys()][0]();
  const expired = draw();
  assert.equal(expired.walletCards.length, 0);
  assert.equal(expired.walletState.unavailable, 1);
  assert.equal(expired.savedCount, 1);
  assert.match(renderToStaticMarkup(expired.walletFooter), /Remove unavailable voucher 1/);
  assert.match(renderToStaticMarkup(expired.children), /This offer has expired/);
  assert.doesNotMatch(renderToStaticMarkup(expired.children), /Claim now/);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(timers.size, 0);
  for (const cell of cells) cell?.cleanup?.();
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(timers.size, 0);
  assert.deepEqual(requests, [`/api/rewards/discovery/shops/${shop.slug}/offers/${offer.slug}`]);
});

test("off-day cards keep save, remove and terms actions without showing stale codes or checkout", () => {
  const Card = load("rewards/VividVoucherCard").default;
  const token = "ab".repeat(32);
  const card = { ...connectedVoucherCard(shop, offer, sunday), code: token, qrPayload: qr.checkoutQrPayload(token),
    credentialExpiresAt: "2099-01-01T00:00:00.000Z" };
  for (const props of [{}, { saved: true }, { qrTestOnly: true }, { reviewOnly: true }]) {
    const html = render(Card, { card, onSave() {}, onRedeem() {}, ...props });
    assert.ok(html.includes(label));
    assert.match(html, /Not valid today/);
    assert.match(html, props.saved ? /aria-label="Remove .* from wallet"/ : /aria-label="Save .* to wallet"/);
    assert.match(html, /aria-label="View terms for /);
    assert.doesNotMatch(html, /Redeem Now|Test QR|Test checkout|Private checkout QR|(?:ab){32}/);
  }
  assert.match(render(Card, { card: connectedVoucherCard(shop, offer, monday), onRedeem() {} }), /Redeem Now/);
});

test("the wallet explains an off-day and claim actions stay closed in all checkout modes", () => {
  const { default: Wallet, ClaimOfferAction } = load("rewards/ShopperClaimsClient");
  for (const props of [{}, { qrTestOnly: true }, { reviewOnly: true }]) {
    const html = render(ClaimOfferAction, { shopSlug: shop.slug, offer, ...props });
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /<button/);
    const wallet = render(Wallet, { initialData: { ok: true, claims: [{ ...claim, status: "UNAVAILABLE" }], ...props } });
    assert.match(wallet, /Not valid today/);
    assert.ok(wallet.includes(label));
  }
  assert.match(render(ClaimOfferAction, { shopSlug: shop.slug, offer: original }), /Get coupon/);
});

test("a cashier cannot start a sale after local midnight but can retry an uncertain sale with the same key", async () => {
  const cells = [], requests = [];
  let cursor, tree, now = new Date("2026-11-23T22:59:59Z");
  const hooks = { ...React, useEffect() {},
    useState(value) {
      const index = cursor++;
      if (!(index in cells)) cells[index] = value;
      return [cells[index], next => { cells[index] = next; }];
    },
    useRef(current) { return cells[cursor++] ??= { current }; }
  };
  const Cashier = load("dashboard/retail/rewards/redeem/CheckoutClient", hooks, () => now).default;
  const review = { shopName: shop.name, offerTitle: terms.title, revision: 1, terms,
    tokenExpiresAt: "2026-11-23T23:00:00.000Z", claimExpiresAt: terms.endsAt };
  const initialData = { ok: true, locations: [{ id: "shop-one", name: shop.name }] };
  const transport = async (path, options) => {
    if (path.endsWith("/validate")) return Response.json({ ok: true, review });
    assert.ok(path.endsWith("/redeem"));
    requests.push(JSON.parse(options.body));
    throw new Error("Missing confirmation");
  };
  function draw() { cursor = 0; tree = Cashier({ initialData, transport }); }
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) :
    React.isValidElement(value) ? [value, ...nodes(value.props.children)] : [];
  const find = (type, inputType) => nodes(tree).find(n => n.type === type && (!inputType || n.props.type === inputType));
  const submit = { preventDefault() {} }, sale = () => nodes(tree).filter(n => n.type === "form")[1];
  draw();
  find("select").props.onChange({ target: { value: "shop-one" } }); draw();
  find("input", "password").props.onChange({ target: { value: "a".repeat(64) } }); draw();
  await find("form").props.onSubmit(submit); draw();
  assert.ok(renderToStaticMarkup(tree).includes(label));
  find("input", "text").props.onChange({ target: { value: "50.00" } }); draw();
  find("input", "checkbox").props.onChange({ target: { checked: true } }); draw();
  const mondayAtTill = now, tuesday = new Date(review.tokenExpiresAt);
  now = tuesday;
  await sale().props.onSubmit(submit); draw();
  assert.equal(requests.length, 0);
  assert.equal(sale(), undefined);
  assert.match(renderToStaticMarkup(tree), /Not valid today/);
  now = mondayAtTill; draw();
  await sale().props.onSubmit(submit); draw();
  now = tuesday; draw();
  await sale().props.onSubmit(submit);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
});
