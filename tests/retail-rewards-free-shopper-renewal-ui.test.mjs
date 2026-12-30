import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as ui from "../lib/retail-rewards/free-shopper-renewal-ui.mjs";
import { rewardIdSchema } from "../lib/retail-rewards/contracts.mjs";

const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const file = "app/admin/retail-rewards/merchants/shopper-renewal/FreeShopperRenewal.js";
const code = babel.transformSync(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
  filename: file, babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
}).code;
const NOW = "2026-12-11T12:00:00.000Z", EXPIRED = "2026-12-10T18:20:00.000Z", END = "2026-12-11T13:00:00.000Z";
const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
function snapshot() { return { ok: true, organisation: { id: "org-one", name: "Free Test Shop" }, participation: { id: "participation-one", version: 3, status: "ACTIVE", expiresAt: null },
  shoppers: [{ shopperId: "shopper-one", email: "shopper@example.invalid", displayName: "Test shopper", membershipStatus: "ACTIVE", membershipSource: "MANUAL_INTERNAL", membershipExpiresAt: EXPIRED, accepted: true, eligible: true },
    { shopperId: "not-accepted", email: "pending@example.invalid", displayName: "Pending shopper", membershipStatus: "ACTIVE", membershipSource: "MANUAL_INTERNAL", membershipExpiresAt: EXPIRED, accepted: false, eligible: false },
    { shopperId: "stripe-shopper", email: "stripe@example.invalid", displayName: "Stripe shopper", membershipStatus: "ACTIVE", membershipSource: "STRIPE_TEST", membershipExpiresAt: EXPIRED, accepted: true, eligible: false }],
  rewardsEnabled: false, webhookEnabled: false, endToEndTest: "NOT_VERIFIED" }; }
function review() { return { ok: true, organisationId: "org-one", shopperId: "shopper-one", email: "shopper@example.invalid", displayName: "Test shopper", programId: "program-one",
  participation: { id: "participation-one", version: 3, expiresAt: null }, membership: { id: "membership-one", expiresAt: EXPIRED, version: 4 },
  invitation: { id: "invite-one", status: "ACCEPTED" }, expiresAt: END, expectedState: "a".repeat(64), checkedAt: NOW }; }
function result(body) { return { ok: true, shopperId: body.shopperId, programId: "program-one", participationId: "participation-one", participationVersion: 3,
  membershipId: "membership-one", membershipVersion: 5, expiresAt: body.expiresAt, requestId: body.requestId }; }
function nodes(tree) { return Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" && tree.props ? [tree, ...nodes(tree.props.children)] : []; }
function text(tree) { return Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : typeof tree === "string" || typeof tree === "number" ? String(tree) : ""; }
function mount(handler, initialSnapshot = snapshot()) {
  const cells = [], effects = [], requests = []; let cursor = 0, tree, unmounted = false, writesAfterUnmount = 0, madeIds = 0;
  const hookReact = { ...React,
    useState(initial) { const slot = cursor++; if (!(slot in cells)) cells[slot] = typeof initial === "function" ? initial() : initial;
      return [cells[slot], value => { if (unmounted) writesAfterUnmount++; cells[slot] = typeof value === "function" ? value(cells[slot]) : value; }]; },
    useReducer(reducer, initial, initializer) { const slot = cursor++; if (!(slot in cells)) cells[slot] = initializer ? initializer(initial) : initial;
      return [cells[slot], action => { if (unmounted) writesAfterUnmount++; cells[slot] = reducer(cells[slot], action); }]; },
    useRef(initial) { const slot = cursor++; if (!(slot in cells)) cells[slot] = { current: initial }; return cells[slot]; },
    useEffect(fn, dependencies) { const slot = cursor++, old = cells[slot];
      if (!old || dependencies.some((value, i) => !Object.is(value, old.dependencies[i]))) effects.push(() => { old?.cleanup?.(); cells[slot] = { dependencies, cleanup: fn() }; }); }
  };
  const module = { exports: {} };
  const mocks = { react: hookReact, "@/lib/retail-rewards/free-shopper-renewal-ui.mjs": { ...ui,
    freeShopperRenewalExpiry: value => ui.freeShopperRenewalExpiry(value, new Date(NOW)),
    freeShopperRenewalAttempt: (previous, data) => ui.freeShopperRenewalAttempt(previous, data, () => { madeIds++; return REQUEST_ID; }) } };
  vm.runInNewContext(code, { module, exports: module.exports, Date, Intl, AbortController, setTimeout, clearTimeout,
    require(name) { if (Object.hasOwn(mocks, name)) return mocks[name]; if (name.startsWith("react/jsx-")) return require(name);
      if (name.endsWith(".module.css")) return { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`); throw Error(`Unexpected dependency: ${name}`); },
    fetch() { throw Error("Real network access is forbidden"); } });
  const request = async (path, options) => {
    const sent = { path, options, method: options.method, encoded: options.body, body: options.body ? JSON.parse(options.body) : null, signal: options.signal };
    requests.push(sent); return handler ? handler(sent, requests) : Response.json(sent.body?.operation === "review" ? review() : sent.body ? result(sent.body) : snapshot());
  };
  const props = { organisationId: "org-one", initialSnapshot, request }, Component = module.exports.default;
  const render = () => { cursor = 0; tree = Component(props); while (effects.length) effects.shift()(); return tree; };
  const find = predicate => { const found = nodes(tree).find(predicate); assert.ok(found, "Expected UI control"); return found; };
  const label = value => find(node => node.props["aria-label"] === value);
  const button = value => find(node => node.type === "button" && text(node) === value);
  const change = (node, value) => { node.props.onChange({ target: { value, checked: value } }); render(); };
  function choose() { change(label("Existing accepted shopper"), "shopper-one"); change(label("New membership end (Malta time)"), "2026-12-11T14:00"); }
  async function open() { choose(); await button("Review renewal").props.onClick(); render(); }
  async function submit() { await find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); render(); }
  function unmount() { unmounted = true; for (const cell of cells) cell?.cleanup?.(); }
  render(); return { render, find, label, button, change, choose, open, submit, unmount, requests,
    get madeIds() { return madeIds; }, get writesAfterUnmount() { return writesAfterUnmount; }, get tree() { return tree; } };
}

test("renewal snapshot rejects wrong tenant, unknown fields, open gates and false eligibility", () => {
  assert.ok(ui.safeFreeShopperRenewalSnapshot(snapshot(), "org-one"));
  assert.equal(ui.safeFreeShopperRenewalSnapshot(snapshot(), "other-org"), null);
  for (const mutate of [s => s.rewardsEnabled = true, s => s.webhookEnabled = true, s => s.endToEndTest = "PASS", s => s.secret = "private",
    s => s.shoppers.push(s.shoppers[0]), s => s.shoppers[0].accepted = false, s => s.shoppers[0].membershipSource = "STRIPE_LIVE", s => s.participation.status = "SUSPENDED"]) {
    const data = snapshot(); mutate(data); assert.equal(ui.safeFreeShopperRenewalSnapshot(data, "org-one"), null, String(mutate));
  }
});

test("review binds exact shopper and deadline, accepted invitation and expired membership", () => {
  const input = { organisationId: "org-one", shopperId: "shopper-one", expiresAt: END };
  assert.ok(ui.safeFreeShopperRenewalReview(review(), input));
  for (const mutate of [r => r.organisationId = "other-org", r => r.shopperId = "other-shopper", r => r.expiresAt = "2026-12-11T13:01:00.000Z",
    r => r.expectedState = "bad", r => r.membership.expiresAt = END, r => r.invitation.status = "PENDING", r => r.participation.expiresAt = NOW, r => r.password = "private"]) {
    const data = review(); mutate(data); assert.equal(ui.safeFreeShopperRenewalReview(data, input), null, String(mutate));
  }
});

test("fixed Malta deadline must be future, within two hours and unambiguous", () => {
  assert.equal(ui.freeShopperRenewalExpiry("2026-12-11T14:00", new Date(NOW)), END);
  assert.equal(ui.freeShopperRenewalExpiry("2026-12-11T15:00", new Date(NOW)), "2026-12-11T14:00:00.000Z");
  for (const value of ["", "2026-12-11T13:00", "2026-12-11T12:59", "2026-12-11T15:01"]) assert.throws(() => ui.freeShopperRenewalExpiry(value, new Date(NOW)));
  assert.throws(() => ui.freeShopperRenewalExpiry("2027-03-28T02:30", new Date("2027-03-28T00:30:00Z")), /does not exist|clock|time/i);
  assert.throws(() => ui.freeShopperRenewalExpiry("2027-10-31T02:30", new Date("2027-10-31T00:00:00Z")), /twice|clock|time/i);
});

test("retry identity is stable and successful result changes only the reviewed membership version", () => {
  const data = review(), attempt = ui.freeShopperRenewalAttempt(null, data, () => REQUEST_ID);
  assert.equal(ui.freeShopperRenewalAttempt(attempt, data, () => assert.fail("Retry must retain request ID")), attempt);
  assert.equal(Object.isFrozen(attempt.body), true);
  assert.ok(ui.safeFreeShopperRenewalResult(result(attempt.body), attempt, data));
  for (const body of [{ ...attempt.body, organisationId: "other" }, { ...attempt.body, expectedState: "b".repeat(64) }, { ...attempt.body, confirm: false }]) {
    assert.equal(ui.safeFreeShopperRenewalResult(result(attempt.body), { ...attempt, body }, data), null);
  }
  for (const mutate of [r => r.shopperId = "other", r => r.participationVersion++, r => r.membershipVersion++, r => r.membershipId = "other",
    r => r.programId = "other", r => r.participationId = "other", r => r.expiresAt = NOW, r => r.requestId = "other", r => r.password = "private"]) {
    const value = result(attempt.body); mutate(value); assert.equal(ui.safeFreeShopperRenewalResult(value, attempt, data), null, String(mutate));
  }
});

test("mount, selection and refresh cannot renew; review needs explicit deadline before confirmation", async () => {
  const h = mount(); assert.equal(h.requests.length, 0);
  assert.deepEqual(nodes(h.tree).filter(node => node.type === "option").map(node => node.props.value), ["", "shopper-one"]);
  h.choose(); assert.equal(h.requests.length, 0);
  await h.button("Refresh saved shoppers").props.onClick(); h.render();
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].method, "GET"); assert.equal(h.label("Existing accepted shopper").props.value, "");
  await h.open(); assert.equal(h.requests[1].body.operation, "review"); assert.equal(h.requests[1].body.expiresAt, END);
  assert.equal(h.button("Confirm membership renewal").props.disabled, true);
  await h.submit(); assert.equal(h.requests.length, 2);
  assert.match(text(h.tree), /shopper@example.invalid/); assert.match(text(h.tree), /11 Dec 2026, 14:00/);
  assert.match(text(h.tree), /Accepted — stays accepted/); assert.match(text(h.tree), /does not open shopper access/);
  assert.equal(nodes(h.tree).some(node => node.props.type === "password"), false);
});

test("explicit confirmation sends one renewal and reports saved state without claiming access", async () => {
  const h = mount(); await h.open(); h.change(h.label("Confirm shopper renewal"), true); await h.submit();
  assert.equal(h.requests.length, 2); assert.deepEqual(h.requests[1].body, { operation: "renew", organisationId: "org-one", shopperId: "shopper-one", expiresAt: END, expectedState: "a".repeat(64), confirm: true, requestId: REQUEST_ID });
  assert.match(text(h.tree), /Membership deadline saved/); assert.match(text(h.tree), /Free shop participation, password, accepted invitation, wallet, trial usage and history are unchanged/);
  assert.match(text(h.tree), /No sign-in, wallet access or checkout has been verified/); assert.match(text(h.tree), /NOT_VERIFIED/);
  assert.equal(h.requests.every(r => r.path.startsWith("/api/admin/retail-rewards/merchants/shopper-renewal")), true);
});

test("uncertain save locks inputs and retries byte-identical payload using one request ID", async () => {
  const committed = new Map(); let effects = 0;
  const h = mount(sent => {
    if (sent.body.operation === "review") return Response.json(review());
    if (!committed.has(sent.body.requestId)) { effects++; committed.set(sent.body.requestId, result(sent.body)); throw Error("Response lost after commit"); }
    return Response.json(committed.get(sent.body.requestId));
  });
  await h.open(); h.change(h.label("Confirm shopper renewal"), true); await h.submit();
  assert.equal(h.label("Existing accepted shopper").props.disabled, true); assert.equal(h.label("New membership end (Malta time)").props.disabled, true);
  assert.equal(h.label("Confirm shopper renewal").props.disabled, true);
  await h.button("Retry same renewal").props.onClick(); h.render();
  assert.equal(h.requests[1].encoded, h.requests[2].encoded); assert.equal(h.madeIds, 1); assert.equal(effects, 1);
  assert.match(text(h.tree), /Membership deadline saved/);
});

test("failed refresh after an uncertain save preserves the identical retry", async () => {
  let renewalRequests = 0;
  const h = mount(sent => {
    if (sent.method === "GET") throw Error("Refresh network failure");
    if (sent.body.operation === "review") return Response.json(review());
    if (++renewalRequests === 1) throw Error("Save response lost");
    return Response.json(result(sent.body));
  });
  await h.open(); h.change(h.label("Confirm shopper renewal"), true); await h.submit();
  await h.button("Refresh saved shoppers").props.onClick(); h.render();
  assert.ok(h.button("Retry same renewal")); assert.equal(h.label("Existing accepted shopper").props.disabled, true);
  await h.button("Retry same renewal").props.onClick(); h.render();
  assert.equal(h.requests[1].encoded, h.requests[3].encoded); assert.equal(h.madeIds, 1);
});

test("explicit authority loss clears saved identity, review and retry controls", async () => {
  for (const operation of ["review", "renew", "refresh"]) {
    for (const status of [401, 403]) {
      const h = mount(sent => {
        const actual = sent.body?.operation || "refresh";
        if (actual === operation) return new Response("Not authorized", { status });
        return Response.json(actual === "review" ? review() : actual === "renew" ? result(sent.body) : snapshot());
      });
      if (operation === "refresh") { await h.button("Refresh saved shoppers").props.onClick(); h.render(); }
      else { await h.open(); if (operation === "renew") { h.change(h.label("Confirm shopper renewal"), true); await h.submit(); } }
      assert.doesNotMatch(text(h.tree), /shopper@example.invalid|Free Test Shop|A save may have completed/);
      assert.match(text(h.tree), /Refresh saved shoppers after restoring access/);
      assert.equal(nodes(h.tree).some(node => node.type === "form" || node.type === "select" || text(node) === "Retry same renewal"), false);
      assert.ok(h.button("Refresh saved shoppers"));
    }
  }
});

test("changed selection or expiry discards the review and confirmation", async () => {
  const h = mount(); await h.open(); h.change(h.label("Confirm shopper renewal"), true);
  h.change(h.label("New membership end (Malta time)"), "2026-12-11T14:30");
  assert.equal(nodes(h.tree).some(node => node.type === "form"), false); assert.equal(h.requests.length, 1);
  const state = { ...ui.initialFreeShopperRenewalState(), shopperId: "shopper-one", expiry: "2026-12-11T14:00", review: review(), confirmed: true, attempt: { body: { requestId: REQUEST_ID } } };
  for (const action of [{ type: "select", shopperId: "other" }, { type: "expiry", expiry: "2026-12-11T14:30" }, { type: "review", review: review() }]) {
    const next = ui.freeShopperRenewalReducer(state, action); assert.equal(next.confirmed, false); assert.equal(next.attempt, null);
  }
});

test("incorrect review and ambiguous success never show a confirmed change", async () => {
  for (const mutate of [r => r.organisationId = "other", r => r.email = "other@example.invalid", r => r.expiresAt = "2026-12-11T13:01:00.000Z", r => r.participation.version++]) {
    const h = mount(() => { const value = review(); mutate(value); return Response.json(value); }); await h.open();
    assert.equal(nodes(h.tree).some(node => node.type === "form"), false); assert.equal(h.requests.length, 1);
  }
  const h = mount(sent => Response.json(sent.body.operation === "review" ? review() : { ...result(sent.body), participationVersion: 4 }));
  await h.open(); h.change(h.label("Confirm shopper renewal"), true); await h.submit();
  assert.doesNotMatch(text(h.tree), /Membership deadline saved/); assert.ok(h.button("Retry same renewal"));
});

test("invalid deadline cannot reach review; double submit cannot send two renewals", async () => {
  let release;
  const h = mount(sent => sent.body.operation === "review" ? Response.json(review()) : new Promise(resolve => { release = () => resolve(Response.json(result(sent.body))); }));
  h.choose(); h.change(h.label("New membership end (Malta time)"), "2026-12-11T16:00"); await h.button("Review renewal").props.onClick(); h.render();
  assert.equal(h.requests.length, 0); assert.match(text(h.tree), /within the next two hours/);
  await h.open(); h.change(h.label("Confirm shopper renewal"), true);
  const pending = h.submit(); await h.submit(); assert.equal(h.requests.length, 2); release(); await pending;
});

test("unmount aborts a pending review and ignores its late response", async () => {
  let release; const h = mount(() => new Promise(resolve => { release = resolve; })); h.choose();
  const pending = h.button("Review renewal").props.onClick(); h.unmount();
  assert.equal(h.requests[0].signal.aborted, true); release(Response.json(review())); await pending;
  assert.equal(h.writesAfterUnmount, 0);
});

test("server page pins the chosen organisation and uses the rate-limited page loader after authorization", async () => {
  const calls = [];
  let allowed = true;
  const page = setupComponent("app/admin/retail-rewards/merchants/shopper-renewal/page.js", {
    "@/lib/retail-rewards/contracts.mjs": { rewardIdSchema },
    "@/lib/retail-rewards/free-shopper-renewal-server": {
      authorizeFreeShopperRenewalPage: async organisationId => { calls.push(["authorize", organisationId]); return { ok: allowed }; },
      loadFreeShopperRenewalPage: async organisationId => { calls.push(["snapshot", organisationId]); return snapshot(); }
    },
    "./FreeShopperRenewal": props => React.createElement("div", { "data-organisation": props.organisationId })
  });
  for (const searchParams of [{}, { organisationId: ["org-one", "other"] }, { organisationId: "org-one", extra: "unreviewed" }]) {
    await page({ searchParams: Promise.resolve(searchParams) }); assert.equal(calls.length, 0);
  }
  allowed = false; await assert.rejects(() => page({ searchParams: { organisationId: "org-one" } }), /redirect:\/admin\/organisations/);
  assert.deepEqual(calls, [["authorize", "org-one"]]); calls.length = 0;
  allowed = true; const tree = await page({ searchParams: { organisationId: "org-one" } });
  assert.deepEqual(calls, [["authorize", "org-one"], ["snapshot", "org-one"]]);
  assert.ok(nodes(tree).some(node => node.props.organisationId === "org-one" && node.props.initialSnapshot?.organisation.id === "org-one"));
});

function setupComponent(filename, mocks = {}, fetch = () => { throw Error("Unexpected request"); }) {
  const compiled = babel.transformSync(readFileSync(new URL(`../${filename}`, import.meta.url), "utf8"), {
    filename, babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
  }).code, module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, process: { env: {} }, fetch,
    FormData: class { constructor(form) { this.form = form; } get(name) { return this.form[name]; } },
    require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name === "react" || name.startsWith("react/jsx-")) return require(name);
      if (name === "next/link") return ({ children, ...props }) => React.createElement("a", props, children);
      if (name === "next/navigation") return { redirect: path => { throw Error(`redirect:${path}`); } };
      if (name.endsWith(".module.css")) return { __esModule: true, default: {} };
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw Error(`Unexpected dependency: ${name}`);
    } });
  return module.exports.default;
}

const { renderToStaticMarkup } = require("react-dom/server");
const FreeMerchantSetup = setupComponent("app/admin/retail-rewards/merchants/FreeMerchantSetup.js");
function merchant(organisationId, overrides = {}) {
  return { id: `participation-${organisationId}`, organisationId, name: organisationId, status: "ACTIVE", version: 1,
    expiresAt: null, networkOptIn: false, onboarding: { prepareCashier: true, prepareShopper: true, reviewPilot: false }, ...overrides };
}
function merchantList(...merchants) {
  return renderToStaticMarkup(React.createElement(FreeMerchantSetup, { initialData: { ok: true, merchants } }));
}

function mountMerchantDirectory(initialData, fetch) {
  const cells = [];
  let cursor, tree;
  const hooks = { ...React,
    useState(initial) { const key = cursor++; if (!(key in cells)) cells[key] = initial;
      return [cells[key], value => { cells[key] = value; }]; },
    useRef(initial) { const key = cursor++; return cells[key] ??= { current: initial }; }
  };
  const component = setupComponent("app/admin/retail-rewards/merchants/FreeMerchantSetup.js", { react: hooks }, fetch);
  const render = () => { cursor = 0; tree = component({ initialData }); };
  const controls = () => nodes(tree).flatMap(n => typeof n.type === "function" ? nodes(n.type(n.props)) : [n]);
  const button = name => controls().find(n => n.type === "button" && text(n) === name);
  return { render, controls, button, output: () => text(tree) };
}

test("a confirmed shop change survives a failed list refresh and requires a fresh review", async () => {
  const requests = [];
  const shop = merchant("org-one", { status: "PENDING" }), active = { ...shop, status: "ACTIVE", version: 2 };
  const { render, button, controls, output } = mountMerchantDirectory({ ok: true, merchants: [shop] }, async (_, options) => {
    requests.push(options.method ?? "GET");
    if (options.method === "POST") return Response.json({ ok: true, merchant: active });
    if (requests.length === 2) throw Error("synthetic refresh error");
    return Response.json({ ok: true, merchants: [active] });
  });
  render(); button("Review activation").props.onClick(); render();
  controls().find(n => n.props.checked === false).props.onChange({ target: { checked: true } });
  render(); await button("Confirm active").props.onClick(); render();
  assert.match(output(), /org-one: active/);
  assert.match(output(), /Refresh the list/);
  assert.equal(button("Review activation"), undefined);
  await button("Refresh").props.onClick(); render();
  button("Review suspension").props.onClick(); render();
  assert.ok(button("Confirm suspended"));
  const pending = button("Refresh").props.onClick(); render();
  assert.equal(button("Refresh").props.disabled, true);
  await pending; render();
  assert.equal(button("Confirm suspended"), undefined);
  assert.deepEqual(requests, ["POST", "GET", "GET", "GET"]);
});

test("directory search, pagination, refresh and clear keep results and review actions scoped to the visible shops", async () => {
  const api = "/api/admin/retail-rewards/merchants", requests = [];
  const first = merchant("shop-first"), last = merchant("shop-last");
  const response = (merchants, page = 1, total = 21) => ({ ok: true, merchants, pageSize: 20, page, total });
  const { render, controls, button, output } = mountMerchantDirectory(response([first]), async (url, opts) => {
    requests.push(url);
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.method, undefined);
    if (url.includes("missing")) return Response.json(response([], 1, 0));
    if (url.includes("page=2")) return Response.json(response([last], 2));
    return Response.json(response([first]));
  });
  const enter = (type, value) => {
    controls().find(n => n.type === type && (type !== "input" || n.props.type === "search")).props.onChange({ target: { value } });
    render();
  };
  const search = () => controls().find(n => n.props.role === "search").props.onSubmit({ preventDefault() {} });
  render();
  assert.equal(button("Previous").props.disabled, true);
  button("Review suspension").props.onClick(); render();
  assert.ok(button("Confirm suspended"));
  enter("input", "  Ħamrun & Co  "); enter("select", "ACTIVE");
  assert.equal(button("Confirm suspended"), undefined);
  assert.equal(button("Review suspension").props.disabled, true);
  assert.equal(button("Next").props.disabled, true);
  assert.equal(requests.length, 0);
  await Promise.all([search(), search()]); render();
  const filtered = api + "?q=%C4%A6amrun%20%26%20Co&status=ACTIVE";
  assert.deepEqual(requests, [filtered]);
  assert.match(output(), /matching “Ħamrun & Co”/);
  button("Review suspension").props.onClick(); render();
  await button("Next").props.onClick(); render();
  assert.equal(button("Confirm suspended"), undefined);
  assert.match(output(), /shop-last/); assert.doesNotMatch(output(), /shop-first/);
  assert.equal(button("Next").props.disabled, true);
  await button("Refresh").props.onClick(); render();
  await button("Previous").props.onClick(); render();
  assert.deepEqual(requests, [filtered, filtered + "&page=2", filtered + "&page=2", filtered]);
  enter("input", "missing"); await search(); render();
  assert.match(output(), /No shops match/); assert.equal(button("Next"), undefined);
  await button("Clear").props.onClick(); render();
  assert.equal(requests.at(-1), api); assert.match(output(), /shop-first/);
  assert.equal(controls().find(n => n.type === "select").props.value, "");
});

test("Refresh retries the failed search and page without exposing stale shops or losing access guidance", async () => {
  const api = "/api/admin/retail-rewards/merchants?q=Valletta", requests = [];
  const first = { ok: true, merchants: [merchant("first")], page: 1, total: 21, pageSize: 20 };
  const { render, controls, button, output } = mountMerchantDirectory(first, async url => {
    requests.push(url);
    if (requests.length === 1) return Response.json({ ok: false }, { status: 429 });
    if (requests.length === 2) return Response.json(first);
    if (requests.length === 3) throw Error("private diagnostic");
    if (requests.length === 4) return Response.json({ ...first, merchants: [merchant("last-shop")], page: 2 });
    return Response.json({ ok: false }, { status: 401 });
  });
  render();
  controls().find(n => n.props.type === "search").props.onChange({ target: { value: "Valletta" } });
  render(); await controls().find(n => n.props.role === "search").props.onSubmit({ preventDefault() {} });
  render(); assert.match(output(), /wait/i); assert.equal(button("Review suspension"), undefined);
  await button("Refresh").props.onClick(); render();
  await button("Next").props.onClick(); render();
  assert.doesNotMatch(output(), /private diagnostic/);
  assert.equal(button("Review suspension"), undefined);
  await button("Refresh").props.onClick(); render();
  assert.match(output(), /last-shop/);
  await button("Refresh").props.onClick(); render();
  assert.match(output(), /sign in/i); assert.doesNotMatch(output(), /last-shop/);
  assert.deepEqual(requests, [api, api, api + "&page=2", api + "&page=2", api + "&page=2"]);
});

test("a rejected Super Admin request clears the previous shop and checked confirmation", async () => {
  const first = { ok: true, merchants: [merchant("restricted-shop")], page: 1, total: 1, pageSize: 20 };
  const { render, controls, button, output } = mountMerchantDirectory(first,
    async () => Response.json({ ok: false, error: "Only a Super Admin can do that." }, { status: 403 }));
  render(); button("Review suspension").props.onClick(); render();
  controls().find(n => n.props.checked === false).props.onChange({ target: { checked: true } });
  render(); await button("Confirm suspended").props.onClick(); render();
  assert.match(output(), /Super Admin/); assert.doesNotMatch(output(), /restricted-shop/);
  assert.equal(button("Confirm suspended"), undefined);
});

test("a saved pending shop stays discoverable after a failed automatic refresh from an active-only view", async () => {
  const api = "/api/admin/retail-rewards/merchants", requests = [];
  const pending = merchant("new-shop", { status: "PENDING" });
  const start = { ok: true, merchants: [merchant("old-shop")], pageSize: 20, page: 1, total: 1 };
  const { render, controls, button, output } = mountMerchantDirectory(start, async (url, opts) => {
    requests.push([opts.method ?? "GET", url]);
    if (opts.method === "POST") return Response.json({ ok: true, merchant: pending });
    if (requests.length === 3) throw Error("synthetic outage");
    return Response.json(url === api ? { ...start, merchants: [pending] } : start);
  });
  render();
  controls().find(n => n.type === "select").props.onChange({ target: { value: "ACTIVE" } });
  render(); await controls().find(n => n.props.role === "search").props.onSubmit({ preventDefault() {} });
  render();
  const prepare = controls().find(n => n.type === "form" && text(n).includes("Prepare existing shop"));
  await prepare.props.onSubmit({ preventDefault() {}, currentTarget: { organisationId: "new-shop", locationId: "place", confirm: "on" } });
  render(); assert.match(output(), /Saved new-shop: pending/);
  await button("Refresh").props.onClick(); render();
  assert.deepEqual(requests, [["GET", api + "?status=ACTIVE"], ["POST", api], ["GET", api], ["GET", api]]);
  assert.match(output(), /new-shop/);
  assert.equal(controls().find(n => n.type === "select").props.value, "");
});

test("shop list labels assigned places, location and review-only access without implying a revoked place is available", () => {
  const html = merchantList(merchant("shop-five", { status: "CLOSED", complimentaryAssigned: 5,
    locations: [{ name: "Main <Store>", city: "Ħamrun" }], onboarding: { manageComplimentary: true } }));
  assert.match(html, /5 of 5 assigned/);
  assert.equal(html.match(/data-filled="true"/g).length, 5);
  assert.match(html, /Review complimentary memberships/);
  assert.match(html, /Main &lt;Store&gt; · Ħamrun/);
  assert.doesNotMatch(html, /Manage 5 complimentary memberships|Review activation|100 prepared shops/);
});

test("active independent shops pin cashier, Stripe sandbox and manual shopper links to their own workspace", () => {
  const shops = [merchant("org-one"), merchant("other-shop")];
  const rows = merchantList(...shops).match(/<li\b[^>]*>[\s\S]*?<\/li>/g);
  assert.equal(rows.length, 2);
  for (const [index, shop] of shops.entries()) {
    const row = rows[index];
    assert.match(row, /no checkout permissions/);
    assert.match(row, /Manage staff access/);
    assert.match(row, /\/rewards\/pilot-sign-in/);
    assert.match(row, /terms and an expiry date/);
    assert.match(row, /Prepare an unpaid shopper for the Stripe sandbox/);
    assert.match(row, /Manual test shopper/);
    for (const path of ["retail-rewards/preparation/cashier", "retail-rewards/preparation/unpaid-shopper", "shoppers/new", "retail-rewards/merchants/shopper-renewal"])
      assert.ok(row.includes(`href="/admin/${path}?organisationId=${shop.organisationId}"`));
    assert.ok(!row.includes(shops[1 - index].organisationId));
    assert.doesNotMatch(row, /href="\/admin\/retail-rewards\/pilot/);
  }
});

test("pending, suspended, closed and non-allowlisted shops have no private setup links", () => {
  for (const status of ["PENDING", "SUSPENDED", "CLOSED"]) {
    const html = merchantList(merchant("shop", { status }));
    assert.doesNotMatch(html, /href=|Set up this shop/);
    if (status !== "CLOSED") assert.match(html, /Review activation/);
  }
  const unavailable = { prepareCashier: false, prepareShopper: false, reviewPilot: false };
  for (const onboarding of [undefined, unavailable]) {
    const html = merchantList(merchant("shop", { networkOptIn: true, onboarding }));
    assert.match(html, /test list/);
    assert.doesNotMatch(html, /href=/);
  }
  const shopperOnly = merchantList(merchant("existing-shop", { onboarding: { ...unavailable, prepareShopper: true } }));
  assert.match(shopperOnly, /shoppers\/new\?organisationId=existing-shop/);
  assert.doesNotMatch(shopperOnly, /preparation\/(cashier|unpaid-shopper)/);
  const cashierOnly = merchantList(merchant("shop", { onboarding: { ...unavailable, prepareCashier: true } }));
  assert.doesNotMatch(cashierOnly, /unpaid-shopper|Stripe sandbox/);
});

test("publication review needs discovery consent and pilot access, independently of closed-site setup", () => {
  const onboarding = { prepareCashier: false, prepareShopper: false, reviewPilot: true };
  const before = merchantList(merchant("shop", { onboarding }));
  assert.match(before, /Record discovery consent/);
  assert.doesNotMatch(before, /href=/);
  const after = merchantList(merchant("shop", { onboarding, networkOptIn: true }));
  assert.match(after, /href="\/admin\/retail-rewards\/pilot\?organisationId=shop"/);
  assert.match(after, /shop profile and each published offer/);
  assert.doesNotMatch(after, /preparation\/(cashier|unpaid-shopper)|shoppers\/new|shopper-renewal/);
});

test("pilot review carries through only the requested approved workspace, even with identical names", async () => {
  const organisations = [{ id: "org-one", name: "One shop" }, { id: "org-two", name: "One shop" }];
  const page = setupComponent("app/admin/retail-rewards/pilot/page.js", {
    "./RewardsPilotAdmin": () => null,
    "next/navigation": { notFound() { throw Error("not found"); } },
    "@/lib/retail-rewards/pilot-admin-contracts.mjs": { readPilotAdminPolicy: () => ({ enabled: true }) },
    "@/lib/retail-rewards/pilot-admin-access.mjs": { freeShopperPilotDeadline: () => null },
    "@/lib/retail-rewards/pilot-admin-server": { loadPilotAdminPage: async () => ({ ok: true, organisations }) }
  });
  assert.equal((await page()).props.initialOrganisations.length, 2);
  const selected = await page({ searchParams: Promise.resolve({ organisationId: "org-two" }) });
  assert.deepEqual(selected.props.initialOrganisations, [organisations[1]]);
  assert.equal(selected.props.initialSelection, "org-two");
  for (const organisationId of ["", "not-allowed", ["org-one", "org-two"]])
    await assert.rejects(() => page({ searchParams: { organisationId } }), /not found/);
});

const CreateDisabledShopperForm = setupComponent("app/admin/shoppers/new/CreateDisabledShopperForm.js");
function shopperPage(allowed = true) {
  const calls = [], shops = [{ id: "org-one", name: "First shop" }, { id: "other-shop", name: "Second shop" }];
  const page = setupComponent("app/admin/shoppers/new/page.js", {
    "./CreateDisabledShopperForm": CreateDisabledShopperForm,
    "@/lib/dormant-shopper-server": { authorizeDormantShopperCreation: async () => ({ ok: allowed }) },
    "@/lib/prisma": { prisma: {
      organisation: { findMany({ where }) {
        calls.push(["organisations", where?.id]);
        return shops.filter(shop => !where?.id || shop.id === where.id);
      } },
      rewardShopperSetup: { findMany({ where }) {
        calls.push(["history", where?.organisationId]);
        return shops.filter(shop => !where?.organisationId || shop.id === where.organisationId).map(organisation => ({
          organisation, shopperId: `shopper-${organisation.id}`, emailCanonical: `${organisation.id}@example.invalid`,
          shopper: { displayName: "Test shopper", status: "DISABLED" }
        }));
      } }
    } }
  });
  return { calls, render: async searchParams => renderToStaticMarkup(await page({ searchParams: Promise.resolve(searchParams) })) };
}

test("the disabled shopper form and recent setups are both restricted to the selected free shop", async () => {
  const { render, calls } = shopperPage();
  const html = await render({ organisationId: "other-shop" });
  assert.deepEqual(calls, [["organisations", "other-shop"], ["history", "other-shop"]]);
  assert.match(html, /<option value="other-shop" selected="">Second shop<\/option>/);
  assert.match(html, /other-shop@example.invalid/);
  assert.match(html, /href="\/admin\/retail-rewards\/merchants"/);
  assert.doesNotMatch(html, /First shop|org-one/);
  const missing = await render({ organisationId: "missing-shop" });
  assert.match(missing, /workspace is unavailable/);
  assert.doesNotMatch(missing, /<form|First shop|Second shop|@example.invalid/);
});

test("invalid workspace selection and denied access cannot fall back to listing all shops", async () => {
  const { render, calls } = shopperPage();
  for (const organisationId of ["", null, ".", "org one", ["org-one", "other-shop"], "a".repeat(192)]) {
    await assert.rejects(() => render({ organisationId }), /redirect:\/admin\/retail-rewards\/merchants/);
  }
  for (const query of [{ organisationId: "org-one", extra: "other-shop" }, { extra: "org-one" }])
    await assert.rejects(() => render(query), /redirect:\/admin\/retail-rewards\/merchants/);
  assert.deepEqual(calls, []);
  const denied = shopperPage(false);
  await assert.rejects(() => denied.render({ organisationId: "org-one" }), /redirect:\/admin\/organisations/);
  assert.deepEqual(denied.calls, []);
  const general = await render({});
  assert.match(general, /First shop/);
  assert.match(general, /Second shop/);
  assert.match(general, /href="\/admin\/organisations"/);
});
