import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { pilotPreviewEnvironment } from "./fixtures/rewards-pilot-preview.mjs";
import * as pilotPreviewPolicy from "../lib/retail-rewards/pilot-preview-policy.mjs";
import * as featurePolicy from "../lib/retail-rewards/feature-policy.mjs";
import * as offerContracts from "../lib/retail-rewards/offer-contracts.mjs";
import * as offerUi from "../lib/retail-rewards/offer-ui.mjs";
import * as shopperAuthContracts from "../lib/retail-rewards/shopper-auth-contracts.mjs";
import * as rewardContracts from "../lib/retail-rewards/contracts.mjs";
import * as pilotLoginUi from "../lib/retail-rewards/pilot-login-ui.mjs";
import * as checkoutContracts from "../lib/retail-rewards/checkout-contracts.mjs";
import * as checkoutUi from "../lib/retail-rewards/checkout-ui.mjs";
import * as receipts from "../lib/retail-rewards/receipt-contracts.mjs";
import * as checkoutQr from "../lib/retail-rewards/checkout-qr.mjs";
import * as scanner from "../lib/retail-rewards/checkout-scanner.mjs";
import * as qrTestUi from "../lib/retail-rewards/qr-test-ui.mjs";
import * as shopperUi from "../lib/retail-rewards/shopper-ui.mjs";
import * as voucherFace from "../lib/retail-rewards/voucher-face.mjs";
import * as reversalUi from "../lib/retail-rewards/reversal-ui.mjs";

const require = createRequire(import.meta.url);
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const babel = require("next/dist/compiled/babel/core");
const h = React.createElement;
const styles = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
const compiled = new Map();
const staffShops = { ok: true, page: 1, hasMore: false, locations: [{ id: "shop-one", name: "Assigned shop" }] };
const cashierRoute = "app/dashboard/retail/rewards/redeem/";

function loadUi(file, { env = pilotPreviewEnvironment(), checkout = false, loadStaff = async () => staffShops, loadOffers, hooks = React } = {}) {
  if (!compiled.has(file)) {
    // Resolve the page's lazy server modules through this harness's strict
    // dependency map; never import a real database or authorization service.
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
      .replace(/await import\(("[^"\n]+")\)/g, "require($1)");
    compiled.set(file, babel.transformSync(source, {
      filename: file, babelrc: false, configFile: false, envName: "test",
      presets: [require.resolve("next/babel")]
    }).code);
  }
  const module = { exports: {} };
  const forbidden = () => { throw new Error("UNEXPECTED_UI_SIDE_EFFECT"); };
  const mocks = {
    "next/navigation": { notFound: () => { throw new Error("NOT_FOUND"); } },
    "@/lib/retail-rewards/feature-policy.mjs": featurePolicy,
    "@/lib/retail-rewards/pilot-preview-policy.mjs": pilotPreviewPolicy,
    "@/lib/retail-rewards/checkout-contracts.mjs": checkoutContracts,
    "@/lib/retail-rewards/checkout-server": { loadStaffCheckoutPage: loadStaff },
    "@/lib/retail-rewards/checkout-ui.mjs": checkoutUi,
    "@/lib/retail-rewards/receipt-contracts.mjs": receipts,
    "@/lib/retail-rewards/checkout-qr.mjs": checkoutQr,
    "@/lib/retail-rewards/checkout-scanner.mjs": scanner,
    "@/lib/retail-rewards/qr-test-ui.mjs": qrTestUi,
    "@/lib/retail-rewards/shopper-ui.mjs": shopperUi,
    "@/lib/retail-rewards/voucher-face.mjs": voucherFace,
    "@/app/rewards/vivid-voucher-card.module.css": styles,
    "./vivid-voucher-card.module.css": styles,
    "./offer-card-preview.module.css": styles,
    "@/lib/retail-rewards/reversal-ui.mjs": reversalUi,
    "./checkout.module.css": styles,
    "./qr-test.module.css": styles,
    "@/lib/retail-rewards/reversal-contracts.mjs": { readReversalPolicy: () => ({ enabled: false }) },
    "@/lib/retail-rewards/reports-contracts.mjs": { readReportsPolicy: () => ({ enabled: false }) },
    "@/lib/retail-rewards/campaign-review-contracts.mjs": { readCampaignReviewPolicy: () => ({ enabled: false }) },
    "@/lib/retail-rewards/campaign-link-contracts.mjs": { readCampaignLinkPolicy: () => ({ enabled: false }) },
    "@/lib/retail-rewards/staff-admin-contracts.mjs": { readStaffAdminPolicy: () => ({ enabled: false }) },
    "@/lib/retail-rewards/offer-server": { loadRewardOfferService: async () => ({ list: loadOffers ?? (async () => ({ ok: false, error: "Offer management is not available for this account." })) }) },
    "@/lib/retail-rewards/offer-contracts.mjs": offerContracts,
    "@/lib/retail-rewards/offer-ui.mjs": offerUi,
    "@/lib/retail-rewards/shopper-auth-contracts.mjs": shopperAuthContracts,
    "@/lib/retail-rewards/contracts.mjs": rewardContracts,
    "@/lib/retail-rewards/pilot-login-ui.mjs": pilotLoginUi,
    "./RewardOffersClient": () => h("main", null, "Offers"),
    "../BusinessSignOutButton": ({ pilot }) => {
      assert.equal(pilot, true);
      return h("button", { type: "button", disabled: true }, "Sign out");
    },
    "./reward-offers.module.css": styles,
    "./team-memberships.module.css": styles,
    "./pilot-business-shell.module.css": styles,
    "../shopper-auth.module.css": styles
  };
  vm.runInNewContext(compiled.get(file), {
    module, exports: module.exports, process: { env: { NODE_ENV: "test",
      ...(checkout && { RUVANAS_RETAIL_REWARDS_CHECKOUT_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true" }), ...env } },
    fetch: forbidden, console, crypto: globalThis.crypto, URLSearchParams, AbortController, setTimeout, clearTimeout, requestAnimationFrame: fn => fn(),
    require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name === "./TeamMemberships") return loadUi("app/dashboard/retail/rewards/TeamMemberships.js");
      if (name === "./OfferCardPreview") return loadUi("app/dashboard/retail/rewards/OfferCardPreview.js");
      if (name === "@/app/rewards/VoucherArtwork") return loadUi("app/rewards/VoucherArtwork.js");
      if (file === cashierRoute + "page.js" && ["./QrTestCheckout", "./CheckoutClient"].includes(name)) {
        return loadUi(cashierRoute + name.slice(2) + ".js", { env, checkout, loadStaff });
      }
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime" || name === "react/jsx-dev-runtime") return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw new Error(`UNEXPECTED_UI_DEPENDENCY:${name}`);
    }
  });
  return module.exports.default;
}

test("pilot denied offer management keeps cashier and fallback navigation within Rewards", async () => {
  for (const checkout of [false, true]) {
    const Page = loadUi("app/dashboard/retail/rewards/page.js", { checkout });
    const html = renderToStaticMarkup(await Page());
    assert.match(html, /href="\/rewards\/pilot-sign-in"/);
    assert.doesNotMatch(html, /href="\/dashboard\/retail"/);
    assert.equal(html.includes('href="/dashboard/retail/rewards/redeem"'), checkout);
    assert.equal(html.includes("Open checkout to validate coupons at your assigned shops."), checkout);
  }
});

const qrEnv = () => ({ ...pilotPreviewEnvironment(), RUVANAS_RETAIL_REWARDS_QR_TEST_ONLY_ENABLED: "true" });
const testShops = { ...staffShops, qrTestOnly: true };
const reviewEnv = () => ({ ...pilotPreviewEnvironment(), RUVANAS_RETAIL_REWARDS_CHECKOUT_REVIEW_ONLY_ENABLED: "true" });
const reviewShops = { ...staffShops, reviewOnly: true };

test("review-only checkout opens from the assigned cashier dashboard with no sale or QR replacement steps", async () => {
  const options = { checkout: true, env: reviewEnv(), loadStaff: async () => reviewShops };
  const Dashboard = loadUi("app/dashboard/retail/rewards/page.js", options);
  const links = renderToStaticMarkup(await Dashboard());
  assert.match(links, /href="\/dashboard\/retail\/rewards\/redeem">Open review-only checkout<\/a>/);
  assert.match(links, /Redemption is disabled/);
  assert.doesNotMatch(links, /Open QR test|Open shop coupon checkout|Correct a redemption/);
  const Page = loadUi(cashierRoute + "page.js", options);
  const html = renderToStaticMarkup(await Page());
  assert.match(html, /Review only · Redemption disabled/);
  assert.match(html, /Assigned shop/);
  assert.match(html, /Review coupon/);
  assert.doesNotMatch(html, /Scan first QR|Redeem a coupon|Review purchase|Confirm redemption|Qualifying purchase amount/);
});

test("review-only checkout requires matching server confirmation before showing shops or asking for a code", async () => {
  for (const result of [staffShops, { ...staffShops, reviewOnly: false }, { ok: false, code: "FORBIDDEN" }, { ok: false, code: "UNAVAILABLE" }]) {
    const options = { checkout: true, env: reviewEnv(), loadStaff: async () => result };
    const Dashboard = loadUi("app/dashboard/retail/rewards/page.js", options);
    assert.doesNotMatch(renderToStaticMarkup(await Dashboard()), /href="\/dashboard\/retail\/rewards\/redeem"/);
    const Page = loadUi(cashierRoute + "page.js", options);
    const html = renderToStaticMarkup(await Page());
    assert.match(html, /Review-only checkout unavailable/);
    assert.doesNotMatch(html, /<form|<input|<select|<video|Assigned shop|Redeem a coupon/);
  }
});

test("cashier-only navigation offers the private QR test only for an assigned shop", async () => {
  for (const result of [testShops, { ...testShops, locations: [] }, { ok: false, code: "FORBIDDEN" }]) {
    const Page = loadUi("app/dashboard/retail/rewards/page.js", { checkout: true, env: qrEnv(), loadStaff: async () => result });
    const html = renderToStaticMarkup(await Page());
    assert.equal(html.includes('href="/dashboard/retail/rewards/redeem">Open QR test</a>'), result === testShops);
    assert.equal(html.includes("Redemption is disabled."), result === testShops);
    assert.match(html, /href="\/rewards\/pilot-sign-in"/);
    assert.doesNotMatch(html, /Open shop coupon checkout|Correct a redemption|Manage staff access/);
  }
});

test("cashier route renders the actual validation-only client and keeps ordinary checkout separate", async () => {
  const Test = loadUi(cashierRoute + "page.js", { checkout: true, env: qrEnv(), loadStaff: async () => testShops });
  const html = renderToStaticMarkup(await Test());
  assert.match(html, /Test only · Redemption disabled/);
  assert.match(html, /Assigned shop/);
  assert.match(html, /Scan first QR/);
  assert.doesNotMatch(html, /Redeem a coupon|Review coupon|Confirm redemption|Qualifying purchase amount/);
  const Normal = loadUi(cashierRoute + "page.js", { checkout: true });
  const normal = renderToStaticMarkup(await Normal());
  assert.match(normal, /Redeem a coupon/);
  assert.doesNotMatch(normal, /QR replacement test|Scan first QR/);
});

test("QR test route cannot offer a sale or a scan on denial or missing test-mode confirmation", async () => {
  for (const result of [staffShops, { ...staffShops, qrTestOnly: false }, { ok: false, code: "UNAUTHENTICATED" },
    { ok: false, code: "FORBIDDEN" }, { ok: false, code: "UNAVAILABLE" }]) {
    const Page = loadUi(cashierRoute + "page.js", { checkout: true, env: qrEnv(), loadStaff: async () => result });
    const html = renderToStaticMarkup(await Page());
    assert.match(html, /QR test unavailable/);
    assert.doesNotMatch(html, /<form|<input|<select|<video|Scan first QR|Assigned shop|Redeem a coupon/);
  }
});

test("closed and invalid QR test windows stop the route before loading cashier data", async () => {
  for (const patch of [{ RUVANAS_RETAIL_REWARDS_ENABLED: "false" }, { RUVANAS_RETAIL_REWARDS_PILOT_EXPIRES_AT: undefined },
    { RUVANAS_RETAIL_REWARDS_QR_TEST_ONLY_ENABLED: "TRUE" }]) {
    const Page = loadUi(cashierRoute + "page.js", { checkout: true, env: { ...qrEnv(), ...patch },
      loadStaff: async () => assert.fail("Closed route attempted to load staff data") });
    await assert.rejects(Page(), /NOT_FOUND/);
  }
});

test("ordinary offer-management denial returns to its workspace without assuming a Retail Radio subscription", async () => {
  const Page = loadUi("app/dashboard/retail/rewards/page.js", {
    env: { RUVANAS_RETAIL_REWARDS_ENABLED: "true" }, checkout: true
  });
  const html = renderToStaticMarkup(await Page());
  assert.match(html, /href="\/dashboard">Back to your workspace/);
  assert.doesNotMatch(html, /pilot-sign-in|href="\/dashboard\/retail"/);
  assert.match(html, /href="\/dashboard\/retail\/rewards\/redeem"/);
});

test("pilot shell preserves one child main landmark and only its fixed workspace links", () => {
  const Shell = loadUi("app/rewards/PilotBusinessShell.js");
  for (const [role, pilotLanding] of [["SUPER_ADMIN", "/admin/retail-rewards/pilot"],
    ["OWNER", "/dashboard/retail/rewards"], ["VIEWER", "/dashboard/retail/rewards/redeem"]]) {
    const html = renderToStaticMarkup(h(Shell, { session: { user: { role, name: "Synthetic account" }, pilotLanding } },
      h("main", { "aria-label": "Rewards content" }, h("h1", null, "Local pilot"))));
    assert.equal((html.match(/<main(?:\s|>)/g) || []).length, 1);
    assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map(match => match[1]), [pilotLanding, pilotLanding]);
    assert.match(html, /<button type="button" disabled="">Sign out<\/button>/);
    assert.doesNotMatch(html, /<form/);
    assert.match(html, /Public registration remains closed/);
  }
});

function renderOffers(teamMemberships) {
  const Offers = loadUi("app/dashboard/retail/rewards/RewardOffersClient.js");
  return renderToStaticMarkup(h(Offers, { initialData: {
    ok: true, offers: [], locations: [], capabilities: { manage: true, publish: true },
    limits: {}, page: 1, hasMore: false, teamMemberships
  } }));
}

test("shop owners see a read-only summary above their offers with no invitation controls or member identifiers", () => {
  const html = renderOffers({ phase: "current", slots: ["accepted", "invited", "assigned", "revoked", "empty"] });
  const panel = html.match(/<section [^>]*aria-labelledby="team-memberships-title">[\s\S]*?<\/section>/)?.[0];
  assert.ok(panel && html.indexOf(panel) < html.indexOf('aria-label="Your offers"'));
  assert.match(panel, /4 of 5 assigned.*1 unassigned/);
  assert.match(panel, /21 March 2027.*20 March 2028.*Malta time/);
  assert.match(panel, /Revoked places cannot be reused/);
  assert.match(panel, /Super Admin/);
  assert.match(panel, /Shopping history stays private/);
  assert.deepEqual([...panel.matchAll(/<li [^>]*><span[^>]*>(\d)<\/span> (\w+)<\/li>/g)]
    .map(match => match.slice(1)), [["1", "Accepted"], ["2", "Invited"], ["3", "Assigned"], ["4", "Revoked"], ["5", "Unassigned"]]);
  assert.doesNotMatch(panel, /<(?:button|a |form|input)|@|stripe|savings|payment/i);
});

test("owners get time-specific guidance, including when all five places were assigned", () => {
  const future = renderOffers({ phase: "scheduled", slots: ["scheduled", ...Array(4).fill("empty")] });
  assert.match(future, /1 of 5 assigned.*4 unassigned/);
  assert.match(future, /Invitations can be issued once the term starts/);
  const ended = renderOffers({ phase: "ended", slots: Array(5).fill("expired") });
  assert.match(ended, /5 of 5 assigned.*0 unassigned/);
  assert.match(ended, /The term has ended/);
  assert.doesNotMatch(ended, /Invitations can be issued/);
});

test("the panel is absent without permission and unavailable data never looks like five empty places", () => {
  assert.doesNotMatch(renderOffers(undefined), /Team memberships|Membership places/);
  for (const summary of [null, { phase: "current", slots: [] },
    { phase: "current", slots: ["private@example.invalid", ...Array(4).fill("empty")] },
    { phase: "unknown", slots: Array(5).fill("empty") }]) {
    const html = renderOffers(summary);
    assert.match(html, /Team memberships are unavailable/);
    assert.match(html, /aria-label="Your offers"/);
    assert.match(html, />Refresh<\/button>/);
    assert.doesNotMatch(html, /of 5 assigned|Membership places|private@example.invalid/);
  }
});

function offerEditorHarness(owner, transport) {
  const cells = [];
  let cursor;
  const hooks = { ...React,
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = initial;
      return [cells[i], next => { cells[i] = typeof next === "function" ? next(cells[i]) : next; }];
    },
    useRef(current) { return cells[cursor++] ??= { current }; },
    useMemo(fn) { return fn(); }
  };
  const Offers = loadUi("app/dashboard/retail/rewards/RewardOffersClient.js", { hooks });
  function render(initialData = owner) {
    cursor = 0;
    return Offers({ initialData, transport });
  }
  function find(tree, match) {
    if (!React.isValidElement(tree)) return;
    if (match(tree)) return tree;
    for (const child of React.Children.toArray(tree.props.children)) {
      const result = find(child, match);
      if (result) return result;
    }
  }
  const button = name => find(render(), el => el.type === "button" && React.Children.toArray(el.props.children).includes(name));
  return { render, find, button };
}

test("offer edits and server refreshes cannot keep a previous owner's panel after a permission change", async () => {
  let finishRecheck;
  const offer = { id: "offer-A", state: "DRAFT", version: 1, draft: offerUi.offerFormToTerms({
    ...offerUi.emptyOfferForm(new Date("2027-03-21T08:00:00Z")), title: "Test offer",
    legalTerms: "Show this offer at checkout.", locationIds: ["shop-one"]
  }) };
  const staff = { ...staffShops, offers: [offer], capabilities: { manage: true, publish: false } };
  const owner = { ...staff, teamMemberships: { phase: "current", slots: Array(5).fill("accepted") } };
  const calls = [];
  function transport(path, options) {
    calls.push(options.method || "GET");
    if (options.method === "PATCH") return Promise.resolve({ ok: true, offer: { ...offer, version: 2 } });
    if (calls.length === 2) return new Promise(resolve => { finishRecheck = resolve; });
    return Promise.resolve(calls.length === 3 ? staff : { ok: false, error: "Access ended" });
  }
  const { render, find, button } = offerEditorHarness(owner, transport);
  const panel = tree => find(tree, el => Object.hasOwn(el.props, "summary")).props.summary;
  assert.equal(panel(render()), owner.teamMemberships);
  button("Review / edit").props.onClick();
  button("Review").props.onClick();
  await find(render(), el => el.type === "form" && el.props.noValidate).props.onSubmit({ preventDefault() {} });
  assert.deepEqual(calls, ["PATCH", "GET"]);
  assert.equal(panel(render()), undefined);
  await button("Refresh").props.onClick();
  finishRecheck(owner);
  await Promise.resolve();
  assert.equal(panel(render()), undefined, "a late owner response must not restore the panel");
  const fresh = { ...owner };
  assert.equal(panel(render(fresh)), fresh.teamMemberships);
  assert.equal(panel(render(staff)), undefined);
  await button("Refresh").props.onClick();
  assert.equal(panel(render()), undefined);
});

test("a fresh authorised page isolates the previous editor, location selection and confirmation", async () => {
  const Page = loadUi("app/dashboard/retail/rewards/page.js", {
    loadOffers: async () => ({ ...staffShops, offers: [], capabilities: { manage: true, publish: true } })
  });
  const editor = async () => React.Children.toArray((await Page()).props.children).find(el => el.props.initialData);
  const first = await editor(), second = await editor();
  assert.notEqual(first.key, second.key);
  assert.equal(first.props.initialData.locations[0].name, "Assigned shop");
  assert.doesNotMatch(first.key, /shop-one|Assigned shop/);
});

test("merchant guidance distinguishes offer publication from shopper discovery approval", () => {
  const Offers = loadUi("app/dashboard/retail/rewards/RewardOffersClient.js");
  const html = renderToStaticMarkup(h(Offers, { initialData: {
    offers: [], locations: [], capabilities: { manage: true, publish: true }, limits: {}, page: 1, hasMore: false
  } }));
  assert.match(html, /Published revisions need separate approval for shopper discovery/);
  assert.match(html, /Shoppers use their own accounts/);
  assert.match(html, /authorised shop staff confirm redemptions/);
  assert.doesNotMatch(html, /not available yet|remain unavailable in this stage/);
});

test("pilot sign-in gives the existing preview owner the usual login and never natively submits passwords by GET", () => {
  const SignIn = loadUi("app/rewards/pilot-sign-in/PilotSignInClient.js");
  const html = renderToStaticMarkup(h(SignIn));
  assert.match(html, /href="\/login">usual administrator sign-in/);
  assert.match(html, /Rewards pilot setup/);
  assert.match(html, /Use your existing administrator account/);
  assert.match(html, /<form method="post" action="\/api\/retail-rewards\/pilot-login"/);
  assert.match(html, /type="password"/);
  assert.match(html, /Public registration remains closed/);
  assert.doesNotMatch(html, /create (?:a |an )?Super Admin|registration link|href="\/register/);
});

function previewEditor(offers = []) {
  const requests = [];
  const { render, find, button } = offerEditorHarness({
    ...staffShops, offers, capabilities: { manage: true, publish: true },
    locations: [...staffShops.locations, { id: "shop-two", name: "Harbour shop" }]
  }, async path => { requests.push(path); return { ok: false }; });
  function click(name) {
    const control = button(name);
    assert.ok(control && !control.props.disabled, `Expected enabled button ${name}`);
    assert.equal(control.props.type, "button");
    control.props.onClick();
  }
  function change(label, target) {
    const field = find(render(), el => el.type === "label" && React.Children.toArray(el.props.children).includes(label));
    const input = find(field, el => el.type === "input" || el.type === "textarea");
    assert.ok(input, `Expected input for ${label}`);
    input.props.onChange({ target });
  }
  const review = () => renderToStaticMarkup(find(render(), el => el.type === "form" && el.props.noValidate));
  const confirmation = () => renderToStaticMarkup(find(render(), el => el.props["aria-label"] === "Confirm offer change"));
  return { click, change, review, confirmation, button, requests };
}

function onlyPreview(html) {
  const cards = html.match(/<figure\b[^>]*aria-label="[^"]*voucher preview"[^>]*>[\s\S]*?<\/figure>/gi) || [];
  assert.equal(cards.length, 1, "expected one voucher preview in the selected step");
  assert.doesNotMatch(cards[0], /<code\b|checkout QR|Redeem Now|Save to Wallet|shop-one|shop-two/i);
  return cards[0];
}

test("Review shows the unsaved voucher and removes it when the terms become invalid", () => {
  const { click, change, review, button, requests } = previewEditor();
  click("＋ Create an offer");
  change("Offer name", { value: "Spring styles" });
  change("Discount (%)", { value: "17" });
  click("Shops & rules");
  change("Harbour shop", { checked: true });
  change("Starts", { value: "2027-03-21T09:00" });
  change("Ends", { value: "2027-04-21T18:00" });
  change("Offer terms", { value: "Show this offer before paying." });
  click("Review");
  const card = onlyPreview(review());
  assert.match(card, /Spring styles/);
  assert.match(card, /Harbour shop/);
  assert.match(card, /17%/);
  assert.doesNotMatch(card, /Assigned shop/);
  assert.equal(button("Save draft").props.disabled, false);

  click("Shops & rules");
  change("Offer terms", { value: "" });
  click("Review");
  assert.match(review(), /Please complete the earlier steps/);
  assert.doesNotMatch(review(), /<figure\b|Spring styles/);
  assert.equal(button("Save draft").props.disabled, true);
  assert.deepEqual(requests, []);
});

function savedReview(transport) {
  const offer = { id: "offer-A", state: "DRAFT", version: 1, draft: offerUi.offerFormToTerms({
    ...offerUi.emptyOfferForm(new Date("2027-03-21T08:00:00Z")), title: "Lunch menu",
    legalTerms: "Lunch only.", locationIds: ["shop-one"]
  }) };
  const owner = { ...staffShops, offers: [offer], capabilities: { manage: true, publish: true } };
  const ui = offerEditorHarness(owner, (path, options) => {
    assert.equal(options.method, undefined, "refresh must never submit a publication");
    return transport(owner, offer);
  });
  ui.button("Review / edit").props.onClick();
  ui.button("Review").props.onClick();
  ui.button("Review & publish").props.onClick();
  const confirmation = ui.find(ui.render(), el => el.props["aria-label"] === "Confirm offer change");
  ui.find(confirmation, el => el.type === "input" && el.props.type === "checkbox").props.onChange({ target: { checked: true } });
  assert.equal(ui.button("Publish offer").props.disabled, false);
  return ui;
}

test("refresh dismisses confirmed publication even before the permission response arrives", async () => {
  let finish;
  const { button } = savedReview(owner => new Promise(resolve => {
    finish = () => resolve({ ...owner, capabilities: { manage: true, publish: false } });
  }));
  const pending = button("Refresh").props.onClick();
  assert.equal(button("Publish offer"), undefined);
  finish();
  await pending;
  assert.equal(button("Review & publish"), undefined);
  assert.equal(button("Publish offer"), undefined);
  assert.ok(button("Save draft"));
});

test("a newer saved version blocks publication until its terms are opened and reviewed again", async () => {
  const { button, render } = savedReview((owner, offer) => ({
    ...owner, offers: [{ ...offer, version: 2, draft: { ...offer.draft, title: "Dinner menu" } }]
  }));
  await button("Refresh").props.onClick();
  assert.equal(button("Publish offer"), undefined);
  assert.equal(button("Review & publish").props.disabled, true);
  assert.match(renderToStaticMarkup(render()), /changed in another session/);
  button("Review / edit").props.onClick();
  button("Review & publish").props.onClick();
  assert.equal(button("Publish offer").props.disabled, true);
  const card = onlyPreview(renderToStaticMarkup(render()));
  assert.match(card, /Dinner menu/);
  assert.doesNotMatch(card, /Lunch menu/);
});

test("refresh failures clear confirmation and only an access denial clears the private editor", async () => {
  for (const result of [{ status: 401 }, { code: "FORBIDDEN" }, { status: 503 }]) {
    const { button, render } = savedReview(() => ({ ...result, ok: false, error: "Unable to load offers." }));
    await button("Refresh").props.onClick();
    assert.equal(button("Publish offer"), undefined);
    const html = renderToStaticMarkup(render());
    if (result.status === 503) {
      assert.match(onlyPreview(html), /Lunch menu/);
      button("Review & publish").props.onClick();
      assert.equal(button("Publish offer").props.disabled, true);
    } else {
      assert.doesNotMatch(html, /Lunch menu|Assigned shop|Offer editor|Review &amp; publish|voucher preview/);
    }
  }
});

test("Publish previews the saved draft while Resume previews only the paused published revision", () => {
  const form = { ...offerUi.emptyOfferForm(new Date("2027-03-21T08:00:00Z")), legalTerms: "Show this offer at checkout." };
  const { click, confirmation, button, requests } = previewEditor([{
    id: "offer-A", state: "PAUSED", version: 5, publishedRevision: 2,
    draft: offerUi.offerFormToTerms({ ...form, title: "New jackets", category: "FASHION", percent: "25", locationIds: ["shop-two"] }),
    publishedTerms: offerUi.offerFormToTerms({ ...form, title: "Lunch menu", category: "RESTAURANTS", percent: "10", locationIds: ["shop-one"] })
  }]);
  click("Review / edit");
  click("Review & publish");
  const draft = onlyPreview(confirmation());
  assert.match(draft, /data-palette="fashion"/);
  assert.match(draft, /New jackets/);
  assert.match(draft, /Harbour shop/);
  assert.match(draft, /25%/);
  assert.doesNotMatch(draft, /Lunch menu|Assigned shop|10%/);
  assert.equal(button("Publish offer").props.disabled, true);
  click("Keep as it is");
  click("Resume published offer");
  const published = onlyPreview(confirmation());
  assert.match(published, /data-palette="dining"/);
  assert.match(published, /Lunch menu/);
  assert.match(published, /Assigned shop/);
  assert.match(published, /10%/);
  assert.doesNotMatch(published, /New jackets|Harbour shop|25%/);
  assert.equal(button("Resume offer").props.disabled, true);
  assert.deepEqual(requests, []);
});

test("card previews reflect real offer limits and local expiry without inventing shopper data", () => {
  const Preview = loadUi("app/dashboard/retail/rewards/OfferCardPreview.js");
  const form = {
    ...offerUi.emptyOfferForm(new Date("2027-03-21T08:00:00Z")), title: "Dinner for two",
    category: "RESTAURANTS", type: "FIXED_AMOUNT", amount: "12.50", minimumSpend: "60",
    endsAt: "2027-04-01T00:30", eligibleWeekdays: [1, 3, 5], usage: "REUSABLE",
    perShopperLimit: "10", perShopperDailyLimit: "2", locationIds: ["shop-one", "shop-two"],
    legalTerms: "Show before paying."
  };
  const terms = offerUi.offerFormToTerms(form);
  assert.equal(offerContracts.validateOfferTerms(terms).ok, true);
  assert.match(terms.endsAt, /^2027-03-31/);
  const locations = [
    { id: "shop-one", name: "Dine & Co", secret: "private-token" },
    { id: "other", name: "Different branch" }, { id: "shop-two", name: "Harbour shop" }
  ];
  const card = onlyPreview(renderToStaticMarkup(h(Preview, {
    terms, locations, category: "Restaurants", heading: "Draft terms"
  })));
  assert.match(card, /€12\.50 off/);
  assert.match(card, /When you spend €60\.00 or more/);
  assert.match(card, /Up to 10 uses per shopper · 2 per day/);
  assert.match(card, /Mon, Wed, Fri \(Europe\/Malta\)/);
  assert.match(card, /04\/27/);
  assert.match(card, /1 Apr 2027, 00:30/);
  assert.match(card, /Dine &amp; Co/);
  assert.match(card, /aria-label="Preview location · Draft terms"/);
  assert.match(card, /Harbour shop/);
  assert.equal((card.match(/<option\b/g) || []).length, 2);
  assert.equal((card.match(/<button\b/g) || []).length, 1);
  assert.match(card, /type="button"/);
  assert.doesNotMatch(card, /Different branch|private-token|uses left|Not today|wallet|RUVANAS-REWARDS|data-voucher-id|type="submit"/i);
});

test("a missing location cannot substitute an unrelated shop or leak internal references", () => {
  const Preview = loadUi("app/dashboard/retail/rewards/OfferCardPreview.js");
  const terms = offerUi.offerFormToTerms({
    ...offerUi.emptyOfferForm(new Date("2027-03-21T08:00:00Z")), title: "Cinema offer",
    category: "LEISURE", type: "BOGO", legalTerms: "Standard screenings only.", locationIds: ["shop-one"]
  });
  const show = locations => renderToStaticMarkup(h(Preview, { terms, locations, category: "Leisure", heading: "Draft terms" }));
  const missing = show([{id: "other", name: "Different branch"}, {id: "shop-one", name: " "}]);
  assert.match(missing, /Voucher preview unavailable/);
  assert.doesNotMatch(missing, /<figure|<button|Different branch|shop-one/);
  const card = onlyPreview(show(staffShops.locations));
  assert.match(card, /Buy 1, get 1 free/);
  assert.match(card, /No minimum spend/);
  assert.match(card, /Every day/);
  assert.match(card, /Once per shopper/);
  assert.doesNotMatch(card, /<select|uses left/);
});
