import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import * as checkoutUi from "../lib/retail-rewards/checkout-ui.mjs";
import * as shopperUi from "../lib/retail-rewards/shopper-ui.mjs";
import * as offerUi from "../lib/retail-rewards/offer-ui.mjs";
import * as reversalUi from "../lib/retail-rewards/reversal-ui.mjs";
import * as checkoutQr from "../lib/retail-rewards/checkout-qr.mjs";
import * as receipts from "../lib/retail-rewards/receipt-contracts.mjs";

const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const source = readFileSync(new URL("../app/dashboard/retail/rewards/redeem/CheckoutClient.js", import.meta.url), "utf8");
const componentCode = babel.transformSync(source, { filename: "CheckoutClient.js", babelrc: false, configFile: false,
  envName: "test", presets: [require.resolve("next/babel")] }).code;
const CODE = "a".repeat(64);
const REVIEW = { offerTitle: "Synthetic private coupon", shopName: "Synthetic shop", revision: 1,
  tokenExpiresAt: "2026-11-30T12:00:00.000Z", claimExpiresAt: "2026-11-30T12:00:00.000Z",
  terms: { schemaVersion: 1, title: "Synthetic private coupon", category: "HOME", description: "Test", totalLimit: 10,
    type: "PERCENT_OFF", percentBps: 1000, amountMinor: null, buyQuantity: null, getQuantity: null, currency: "EUR", minimumSpendMinor: 5000,
    usage: "REUSABLE", perShopperLimit: 2, perShopperDailyLimit: 1,
    startsAt: "2026-11-01T00:00:00.000Z", endsAt: "2026-11-30T12:00:00.000Z", timezone: "Europe/Malta",
    legalTerms: "Synthetic private purchase conditions", exclusions: "Synthetic exclusions", combinable: false,
    pausedClaimsPolicy: "HONOUR_ISSUED" } };

function mountCashier({ status = 401, reviewOnly = false, validate, redeem, setTimer = setTimeout,
  initialData = { ok: true, locations: [{ id: "shop-one", name: "Synthetic shop" }], page: 1, hasMore: false, ...(reviewOnly && { reviewOnly: true }) } } = {}) {
  const document = Object.assign(new EventTarget(), { hidden: false }), window = new EventTarget();
  const calls = [], cells = [], effects = [], camera = { stops: 0, disposes: 0, callbacks: null }; let cursor = 0, tree, keys = 0;
  const hooks = { ...React,
    useState(initial) { const index = cursor++; if (!(index in cells)) cells[index] = typeof initial === "function" ? initial() : initial;
      return [cells[index], value => { cells[index] = typeof value === "function" ? value(cells[index]) : value; }]; },
    useRef(value) { const index = cursor++; if (!(index in cells)) cells[index] = { current: value }; return cells[index]; },
    useEffect(fn, deps) { const index = cursor++, previous = cells[index];
      if (!previous || deps.some((value, at) => !Object.is(value, previous.deps[at]))) effects.push(() => { previous?.cleanup?.(); cells[index] = { deps, cleanup: fn() }; }); }
  };
  const css = { __esModule: true, default: new Proxy({}, { get: (_, name) => String(name) }) };
  const scannerFactory = callbacks => { camera.callbacks = callbacks; return {
    start() { callbacks.onState("SCANNING"); return true; },
    stop() { camera.stops++; callbacks.onState("CANCELLED"); },
    dispose() { camera.disposes++; callbacks.onState("CANCELLED"); }
  }; };
  const transport = async (path, options) => {
    calls.push({ path, body: options.body ? JSON.parse(options.body) : null, headers: options.headers });
    if (path.endsWith("/validate") && validate) return validate(calls.length);
    if (path.endsWith("/validate")) return Response.json({ ok: true, review: REVIEW });
    if (path.endsWith("/redeem") && redeem) return redeem();
    if (path.endsWith("/redeem")) return status === 401 ? new Response(null, { status }) :
      status === 403 ? new Response("{invalid-json", { status }) : Response.json({ ok: false, code: "UNAVAILABLE" }, { status });
    throw new Error("Unexpected synthetic route");
  };
  const mocks = { react: hooks, "@/lib/retail-rewards/checkout-ui.mjs": checkoutUi,
    "@/lib/retail-rewards/receipt-contracts.mjs": receipts,
    "@/lib/retail-rewards/shopper-ui.mjs": shopperUi, "@/lib/retail-rewards/offer-ui.mjs": offerUi,
    "@/lib/retail-rewards/reversal-ui.mjs": reversalUi, "@/lib/retail-rewards/checkout-qr.mjs": checkoutQr,
    "@/lib/retail-rewards/checkout-scanner.mjs": { createCheckoutScanner() { throw new Error("Real camera adapter must not run"); }, scannerStatusMessage: () => "Synthetic scan" },
    "./checkout.module.css": css };
  const module = { exports: {} };
  vm.runInNewContext(componentCode, { module, exports: module.exports, AbortController, Response, setTimeout: setTimer, clearTimeout,
    document, window, crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++keys).padStart(12, "0")}` },
    require(name) { if (Object.hasOwn(mocks, name)) return mocks[name]; if (name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`); throw new Error(`Unexpected dependency ${name}`); } });
  const render = () => { cursor = 0; tree = module.exports.default({ initialData, transport, scannerFactory, reviewOnly }); while (effects.length) effects.shift()(); };
  const nodes = () => { const found = []; const visit = value => { if (Array.isArray(value)) return value.forEach(visit); if (!value || typeof value !== "object") return;
    found.push(value); visit(value.props?.children); }; visit(tree); return found; };
  const find = predicate => nodes().find(predicate);
  render(); render();
  return { camera, calls, render, nodes, find, document, window, unmount() { for (const cell of cells) cell?.cleanup?.(); },
    codeField: () => find(node => node.type === "input" && node.props.name === "checkoutCode"),
    reviewPanel: () => find(node => node.type === "section" && node.props["aria-label"] === "Review coupon before redemption"),
    signIn: () => find(node => node.type === "a" && node.props.href === "/dashboard/retail/rewards" && node.props.children === "Return to Rewards"),
    async beginRedemption() {
      find(node => node.type === "select").props.onChange({ target: { value: "shop-one" } }); render();
      find(node => node.type === "button" && node.props.children === "Start camera").props.onClick(); render();
      this.codeField().props.onChange({ target: { value: CODE } }); render();
      await nodes().filter(node => node.type === "form")[0].props.onSubmit({ preventDefault() {} }); render();
      assert.ok(this.reviewPanel(), "Expected synthetic coupon review");
      find(node => node.type === "input" && node.props.type === "text").props.onChange({ target: { value: "50.00" } }); render();
      find(node => node.type === "input" && node.props.type === "checkbox").props.onChange({ target: { checked: true } }); render();
      this.redeemHandler = nodes().filter(node => node.type === "form")[1].props.onSubmit;
      await this.redeemHandler({ preventDefault() {} }); render();
    }
  };
}

for (const status of [401, 403]) test(`cashier clears private review after native ${status} and rejects late scan callbacks`, async t => {
  const h = mountCashier({ status }); t.after(() => h.unmount());
  await h.beginRedemption();
  assert.equal(h.reviewPanel(), undefined); assert.equal(h.codeField(), undefined);
  assert.equal(h.nodes().some(node => node.type === "input" && node.props.type === "text"), false);
  assert.equal(h.nodes().some(node => node.type === "select"), false);
  assert.ok(h.signIn()); assert.ok(h.camera.disposes > 0);
  const before = h.calls.length; h.camera.callbacks.onToken(CODE); h.render();
  await h.redeemHandler({ preventDefault() {} }); h.render();
  assert.equal(h.codeField(), undefined); assert.equal(h.calls.length, before);
});

test("temporary checkout failure retains review, purchase and one retry key", async t => {
  const h = mountCashier({ status: 503 }); t.after(() => h.unmount());
  await h.beginRedemption(); assert.ok(h.reviewPanel()); assert.equal(h.codeField().props.value, CODE); assert.equal(h.signIn(), undefined);
  await h.nodes().filter(node => node.type === "form")[1].props.onSubmit({ preventDefault() {} }); h.render();
  const attempts = h.calls.filter(row => row.path.endsWith("/redeem"));
  assert.equal(attempts.length, 2); assert.deepEqual(attempts[0].body, attempts[1].body);
});

test("initial denied access never mounts private shop choices", t => {
  const h = mountCashier({ initialData: { ok: false, code: "UNAUTHENTICATED", locations: [{ id: "private", name: "Private shop" }] } }); t.after(() => h.unmount());
  assert.equal(h.nodes().some(node => node.type === "select"), false); assert.ok(h.signIn());
});

const reviewReply = () => Response.json({ ok: true, reviewOnly: true,
  review: { ...REVIEW, tokenExpiresAt: new Date(Date.now() + 60_000).toISOString() } });
const button = (h, text) => h.find(node => node.type === "button" && node.props.children === text);
const visibleText = h => h.nodes().flatMap(node => React.Children.toArray(node.props.children))
  .filter(child => typeof child === "string").join(" ");
const submit = { preventDefault() {} };
const receipt = { id: "receipt-one", offerTitle: REVIEW.offerTitle, shopName: REVIEW.shopName, revision: 1,
  redeemedAt: "2026-11-30T11:58:00.000Z", eligibleSpendMinor: 5000, discountMinor: 500, currency: "EUR", reversal: null };
const reversal = { id: "correction-one", reversedAt: "2026-11-30T11:59:00.000Z", reason: "PURCHASE_CANCELLED" };

test("lost sale reply keeps checkout locked to the original attempt until recovery", async t => {
  let first = true;
  const h = mountCashier({
    validate: n => n === 1 ? Response.json({ ok: true, review: REVIEW }) :
      Response.json({ ok: false, code: "ALREADY_REDEEMED" }, { status: 409 }),
    redeem() {
      if (first) { first = false; throw new Error("Lost response"); }
      return Response.json({ ok: true, receipt });
    }
  });
  t.after(() => h.unmount());
  await h.beginRedemption();
  const [check, sale] = h.nodes().filter(node => node.type === "form");
  await check.props.onSubmit(submit); h.render();
  assert.equal(h.calls.length, 2, "rechecking the consumed code would lose the recoverable receipt");
  assert.ok(button(h, "Review coupon").props.disabled && button(h, "Start camera").props.disabled);
  assert.ok(h.nodes().filter(node => ["select", "input"].includes(node.type)).every(node => node.props.disabled));
  h.camera.callbacks.onToken("b".repeat(64)); h.render();
  await Promise.all([sale.props.onSubmit(submit), sale.props.onSubmit(submit)]); h.render();
  assert.equal(h.calls.length, 3);
  assert.deepEqual(h.calls[1].body, h.calls[2].body);
  assert.match(visibleText(h), /COUPON REDEEMED/);
  await h.redeemHandler(submit); h.render();
  assert.equal(h.calls.length, 3, "a completed review cannot be submitted again");
});

test("cashier can deliberately clear an unresolved checkout without another sale", async t => {
  const h = mountCashier({ status: 503 });
  t.after(() => h.unmount());
  await h.beginRedemption();
  button(h, "Clear after checking report").props.onClick(); h.render();
  assert.equal(h.reviewPanel(), undefined);
  assert.equal(h.codeField().props.value, "");
  assert.equal(h.codeField().props.disabled, false);
  await h.redeemHandler(submit); h.render();
  assert.equal(h.calls.length, 2);
});

test("an incomplete ordinary review cannot open the purchase form", async t => {
  const h = mountCashier({ validate: () => Response.json({ ok: true, review: {} }) });
  t.after(() => h.unmount());
  h.find(node => node.type === "select").props.onChange({ target: { value: "shop-one" } }); h.render();
  h.codeField().props.onChange({ target: { value: CODE } }); h.render();
  await h.find(node => node.type === "form").props.onSubmit(submit); h.render();
  assert.equal(h.reviewPanel(), undefined);
  assert.match(visibleText(h), /Review unavailable/);
  assert.equal(h.calls.length, 1);
});

test("a receipt must have been recorded before expiry and corrected within the allowed window", () => {
  for (const patch of [{ redeemedAt: REVIEW.tokenExpiresAt }, { redeemedAt: "2026-10-31T23:59:59.999Z" },
    { reversal: { ...reversal, reversedAt: "2026-12-01T11:58:00.000Z" } }]) {
    assert.equal(receipts.confirmedRedemption({ ok: true, receipt: { ...receipt, ...patch } }, REVIEW, 5000), null);
  }
  const lastMoment = { ...reversal, reversedAt: "2026-12-01T11:57:59.999Z" };
  assert.ok(receipts.confirmedRedemption({ ok: true, receipt: { ...receipt, reversal: lastMoment } }, REVIEW, 5000));
});

test("cashier keeps the same sale after a lost response or mismatched receipt until a matching confirmation arrives", async t => {
  const replies = [null, { ok: true }, ...[{ shopName: "Other" }, { offerTitle: "Other" }, { revision: 2 },
    { eligibleSpendMinor: 4900 }, { currency: "GBP" }, { discountMinor: 600 }, { id: "" }, { reversal: {} }]
    .map(patch => ({ ok: true, receipt: { ...receipt, ...patch } })), { ok: true, receipt }];
  const h = mountCashier({ redeem() {
    const reply = replies.shift();
    if (!reply) throw new Error("Dropped after commit");
    return Response.json(reply);
  } });
  t.after(() => h.unmount());
  await h.beginRedemption();
  while (replies.length) {
    assert.ok(button(h, "Retry the same redemption"));
    assert.doesNotMatch(visibleText(h), /COUPON REDEEMED/);
    await h.nodes().filter(node => node.type === "form")[1].props.onSubmit(submit); h.render();
  }
  const attempts = h.calls.filter(row => row.path.endsWith("/redeem"));
  for (const call of attempts) assert.deepEqual(call.body, attempts[0].body);
  assert.match(visibleText(h), /COUPON REDEEMED/);
  assert.match(visibleText(h), /receipt-one/);
  assert.equal(h.codeField(), undefined);
});

for (const bogo of [false, true]) test(`replayed reversed receipt gives no purchase instructions (buy/get: ${bogo})`, async t => {
  const terms = bogo ? { ...REVIEW.terms, type: "BOGO", buyQuantity: 2, getQuantity: 1, percentBps: null } : REVIEW.terms;
  let first = true;
  const h = mountCashier({
    validate: () => Response.json({ ok: true, review: { ...REVIEW, terms } }),
    redeem() {
      if (first) { first = false; return new Response(null, { status: 503 }); }
      return Response.json({ ok: true, receipt: { ...receipt, discountMinor: bogo ? null : 500, reversal } });
    }
  });
  t.after(() => h.unmount());
  await h.beginRedemption();
  await h.nodes().filter(node => node.type === "form")[1].props.onSubmit(submit); h.render();
  assert.match(visibleText(h), /REDEMPTION REVERSED/);
  assert.match(visibleText(h), /Do not apply this discount/);
  assert.doesNotMatch(visibleText(h), /Complete the purchase|Apply the published|Retry the same redemption/);
  assert.deepEqual(h.calls[1].body, h.calls[2].body);
});

for (const code of ["ALREADY_REDEEMED", "CLAIM_EXPIRED", "CLAIM_UNAVAILABLE", "LOCATION_UNAVAILABLE"]) {
  test(`cashier discards stale review after ${code}`, async t => {
    const h = mountCashier({ redeem: () => Response.json({ ok: false, code }, { status: 409 }) });
    t.after(() => h.unmount());
    await h.beginRedemption();
    assert.equal(h.reviewPanel(), undefined);
    assert.ok(!h.codeField()?.props.value);
    assert.ok(!button(h, "Retry the same redemption"));
    if (code === "LOCATION_UNAVAILABLE") assert.ok(h.signIn());
  });
}

function checkReviewOnly(h) {
  const text = visibleText(h);
  assert.match(text, /Review only · Redemption disabled/);
  assert.doesNotMatch(text, /Confirm redemption|Retry the same redemption|Redeem a coupon|Review purchase|Coupon redeemed|test passed/i);
  assert.ok(!h.find(node => node.type === "input" && node.props.type !== "password"));
  assert.ok(!h.find(node => node.props["aria-label"] === "Redemption receipt"));
  for (const call of h.calls) {
    assert.equal(call.path, "/api/retail-rewards/checkout/validate");
    assert.equal(call.headers["X-Ruvanas-Review-Only"], "1");
    assert.deepEqual(call.body, { token: CODE, locationId: "shop-one" });
  }
}

async function firstReview(t, secondReply, setTimer) {
  const h = mountCashier({ reviewOnly: true, validate: count => count === 1 ? reviewReply() : secondReply(), setTimer });
  t.after(() => h.unmount());
  h.find(node => node.type === "select").props.onChange({ target: { value: "shop-one" } }); h.render();
  button(h, "Start camera").props.onClick(); h.render();
  h.camera.callbacks.onState("SUCCESS"); h.camera.callbacks.onToken(CODE); h.render();
  assert.match(visibleText(h), /Code scanned/);
  assert.equal(h.calls.length, 0);
  checkReviewOnly(h);
  await h.find(node => node.type === "form").props.onSubmit(submit); h.render();
  h.camera.callbacks.onToken("b".repeat(64)); h.render();
  assert.match(visibleText(h), /First review accepted/);
  assert.match(visibleText(h), /Wait for the shop owner/);
  assert.match(visibleText(h), /Code expires/);
  assert.equal(h.calls.length, 1);
  assert.ok(!h.find(node => ["input", "select", "video", "form"].includes(node.type)));
  assert.ok(h.camera.disposes > 0);
  checkReviewOnly(h);
  return h;
}

for (const status of [401, 403, 404]) test(`review-only recheck clears private data on access loss (${status}) without certifying a pass`, async t => {
  const h = await firstReview(t, () => status === 404
    ? Response.json({ ok: false, code: "LOCATION_UNAVAILABLE" }, { status })
    : new Response("denied", { status }));
  const recheck = button(h, "Review coupon again").props.onClick;
  await Promise.all([recheck(submit), recheck(submit)]); h.render();
  assert.match(visibleText(h), /Checkout access ended/);
  assert.doesNotMatch(visibleText(h), /Synthetic|First review accepted|Code expires/);
  assert.ok(h.signIn());
  assert.ok(!h.find(node => ["input", "select", "video", "form"].includes(node.type)));
  h.camera.callbacks.onToken(CODE); await recheck(submit); h.render();
  assert.equal(h.calls.length, 2);
  checkReviewOnly(h);
});

test("review-only recheck with unchanged access stays read-only and can be cleared", async t => {
  const h = await firstReview(t, reviewReply);
  await button(h, "Review coupon again").props.onClick(submit); h.render();
  assert.match(visibleText(h), /Review accepted again/);
  assert.match(visibleText(h), /access was still active/);
  assert.equal(h.calls.length, 2);
  checkReviewOnly(h);
  button(h, "Clear review").props.onClick(); h.render();
  assert.equal(h.codeField().props.value, "");
  assert.doesNotMatch(visibleText(h), /Review accepted again|Synthetic private coupon/);
  checkReviewOnly(h);
});

test("review-only expired QR clears the code without attributing the result to revocation", async t => {
  const h = await firstReview(t, () => Response.json({ ok: false, code: "CLAIM_EXPIRED" }, { status: 409 }));
  await button(h, "Review coupon again").props.onClick(submit); h.render();
  assert.equal(h.codeField().props.value, "");
  assert.match(visibleText(h), /has expired/);
  assert.doesNotMatch(visibleText(h), /Checkout access ended|First review accepted|Synthetic private coupon/);
  checkReviewOnly(h);
});

test("review-only idle screen drops expired review data without a second request", async t => {
  let expire;
  const h = await firstReview(t, reviewReply, (fn, delay) => {
    if (delay > 20_000) expire = fn;
    else return setTimeout(fn, delay);
  });
  expire(); h.render();
  assert.equal(h.codeField().props.value, "");
  assert.match(visibleText(h), /code timed out/);
  assert.doesNotMatch(visibleText(h), /Checkout access ended|First review accepted|Synthetic private coupon/);
  assert.equal(h.calls.length, 1);
  checkReviewOnly(h);
});

test("review-only recheck rejects a successful response from an ordinary checkout server", async t => {
  const h = await firstReview(t, () => Response.json({ ok: true, review: REVIEW }));
  await button(h, "Review coupon again").props.onClick(submit); h.render();
  assert.ok(h.signIn());
  assert.doesNotMatch(visibleText(h), /Synthetic|First review accepted|Code expires/);
  checkReviewOnly(h);
});

test("review-only unavailable coupon clears the code without claiming the shop is inaccessible", async t => {
  const h = await firstReview(t, () => Response.json({ ok: false, code: "CLAIM_UNAVAILABLE" }, { status: 404 }));
  await button(h, "Review coupon again").props.onClick(submit); h.render();
  assert.equal(h.codeField().props.value, "");
  assert.doesNotMatch(visibleText(h), /Checkout access ended|First review accepted|Synthetic private coupon/);
  checkReviewOnly(h);
});

test("review-only checkout does not retain a scan indefinitely before review", t => {
  let expire;
  const h = mountCashier({ reviewOnly: true, setTimer(fn, delay) {
    assert.ok(delay > 0 && delay <= 300000);
    expire = fn;
  } });
  t.after(() => h.unmount());
  h.find(node => node.type === "select").props.onChange({ target: { value: "shop-one" } }); h.render();
  button(h, "Start camera").props.onClick(); h.render();
  h.camera.callbacks.onToken(CODE); h.render();
  assert.ok(h.codeField().props.value === CODE);
  expire(); h.render();
  assert.equal(h.codeField().props.value, "");
  assert.equal(h.calls.length, 0);
  checkReviewOnly(h);
});

for (const event of ["pagehide", "visibilitychange"]) test(`review-only checkout clears a pending recheck on ${event} and ignores late replies`, async t => {
  let finish;
  const h = await firstReview(t, () => new Promise(resolve => { finish = resolve; }));
  const second = button(h, "Review coupon again").props.onClick(submit); h.render();
  if (event === "pagehide") h.window.dispatchEvent(new Event(event));
  else {
    h.document.hidden = true;
    h.document.dispatchEvent(new Event(event));
    h.document.hidden = false;
  }
  h.render();
  finish(reviewReply()); await second; h.render();
  assert.doesNotMatch(visibleText(h), /Checkout access ended|First review accepted|Review accepted again|Synthetic private coupon/);
  assert.equal(h.codeField()?.props.value, "");
  assert.equal(h.calls.length, 2);
  checkReviewOnly(h);
});
