import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as ui from "../lib/retail-rewards/unpaid-shopper-preparation-ui.mjs";
import * as contracts from "../lib/retail-rewards/contracts.mjs";
const require = createRequire(import.meta.url), React = require("react"), { renderToStaticMarkup } = require("react-dom/server"), { transformSync } = require("next/dist/build/swc");
const folder = "app/admin/retail-rewards/preparation/unpaid-shopper/";
const css = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
const mocks = { "@/lib/retail-rewards/unpaid-shopper-preparation-ui.mjs": ui, "@/lib/retail-rewards/contracts.mjs": contracts,
  "@/app/admin/organisations/new-client-admin/client-admin.module.css": css };
const compile = file => transformSync(readFileSync(new URL(`../${folder}${file}`, import.meta.url), "utf8"), {
  filename: file, jsc: { parser: { syntax: "ecmascript", jsx: true }, target: "es2022", transform: { react: { runtime: "automatic" } } }, module: { type: "commonjs" }
}).code;
const formCode = compile("UnpaidShopperPreparation.js"), pageCode = compile("page.js");
const inspection = () => ({ ok: true, organisationId: "org-test", mode: "PRIVATE_UNPAID_PREPARATION", rewardsEnabled: false, configurationReady: true,
  organisation: { id: "org-test", name: "Synthetic shop" }, shoppers: [], checkedAt: "2026-12-03T10:00:00.000Z" });
const values = { displayName: "Synthetic applicant", email: "unpaid@example.invalid", customerId: "cus_Synthetic", confirmCreate: "on" };
const prepared = { ok: true, organisationId: "org-test", shopper: { id: "shopper-test", displayName: values.displayName, email: values.email, status: "DISABLED" }, binding: { id: "binding-test", accountId: "acct_Synthetic", customerId: values.customerId } };
const row = { shopperId: prepared.shopper.id, displayName: values.displayName, email: values.email, status: "DISABLED", accountId: prepared.binding.accountId,
  customerId: values.customerId, invitationStatus: "NONE", invitationExpiresAt: null, membershipPresent: false };
function evaluate(code, extra = {}, globals = {}) {
  const module = { exports: {} }; vm.runInNewContext(code, { module, exports: module.exports, AbortController, Date, setTimeout, clearTimeout,
    require(name) { if (name in extra) return extra[name]; if (name in mocks) return mocks[name]; if (["react", "react/jsx-runtime", "react/jsx-dev-runtime"].includes(name)) return require(name); throw Error(`Unexpected dependency:${name}`); },
    fetch() { throw Error("No network permitted"); }, ...globals }); return module.exports;
}
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" && tree.props ? [tree, ...nodes(tree.props.children)] : [];
const text = tree => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
function mount({ snapshot = inspection(), handler, clockOffsetMs = 0 } = {}) {
  const cells = [], effects = [], calls = [], timers = new Map(); let cursor = 0, tree, unmounted = false, writesAfterUnmount = 0, nextTimer = 0;
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], value => { if (unmounted) writesAfterUnmount++; cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { current: initial }; return cells[i]; },
    useEffect(fn, deps) { const i = cursor++, previous = cells[i]; if (!previous || deps.some((v, j) => v !== previous.deps[j])) {
      effects.push(() => { previous?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); } }
  };
  let monotonicNow = 0;
  const Component = evaluate(formCode, { react: hooks }, { Date: class extends Date { static now() { return Date.now() + clockOffsetMs; } },
    performance: { now: () => monotonicNow },
    FormData: class { constructor(form) { this.values = { ...form.values }; } get(key) { return this.values[key] ?? null; } },
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); } }).default;
  const props = { organisationId: "org-test", initialSnapshot: snapshot, request: async (path, options) => {
    calls.push({ path, ...options }); return handler ? handler(calls.at(-1)) : Response.json(prepared, { status: 201 });
  } };
  const render = () => { cursor = 0; tree = Component(props); while (effects.length) effects.shift()(); return tree; };
  const submit = async (input = values, index = -1) => { const forms = nodes(tree).filter(n => n.type === "form"), form = { values: { ...input }, reset() { this.values = {}; } };
    const pending = forms.at(index).props.onSubmit({ preventDefault() {}, currentTarget: form }); render(); await pending; render(); };
  render(); return { calls, timers, props, render, submit, advance(ms) { monotonicNow += ms; }, get tree() { return tree; }, get writesAfterUnmount() { return writesAfterUnmount; },
    unmount() { unmounted = true; for (const cell of cells) cell?.cleanup?.(); } };
}
test("unpaid form presents disabled preparation, never password/API key inputs or access promises", () => {
  const Form = evaluate(formCode).default;
  const html = renderToStaticMarkup(React.createElement(Form, { organisationId: "org-test", initialSnapshot: inspection() }));
  assert.match(html, /Prepare an unpaid test shopper/); assert.match(html, /Rewards is off/); assert.match(html, /Separate test email/);
  assert.doesNotMatch(html, /type="password"|checked=|type="hidden"|name=".*[Kk]ey"/); assert.match(html, /no membership/);
  const h = mount({ snapshot: { ...inspection(), configurationReady: false } }); assert.ok(nodes(h.tree).filter(n => n.type === "fieldset").every(n => n.props.disabled));
  assert.match(text(h.tree), /not configured/);
  assert.match(text(h.tree), /monthly price/);
  assert.match(text(h.tree), /yearly billing.*EUR.*price ID.*amount/);
  assert.doesNotMatch(html, /yearly billing/);
});
test("an accepted shopper using one initial keeps the independent shop's applicant list readable", () => {
  const accepted = { ...row, displayName: "J", status: "ACTIVE", invitationStatus: "ACCEPTED",
    invitationExpiresAt: "2026-12-03T10:30:00.000Z" };
  const snapshot = { ...inspection(), freeMerchant: true, shoppers: [accepted] };
  assert.deepEqual(ui.safeUnpaidShopperInspection(snapshot, "org-test"), snapshot);
  assert.match(text(mount({ snapshot }).tree), /unpaid@example\.invalid/);
  for (const displayName of ["", " ", "J\0", "J".repeat(81)]) {
    assert.equal(ui.safeUnpaidShopperInspection({ ...snapshot, shoppers: [{ ...accepted, displayName }] }, "org-test"), null);
  }
  assert.equal(ui.safeUnpaidShopperPrepared({ ...prepared, shopper: { ...prepared.shopper, displayName: "J" } },
    { ...values, organisationId: "org-test", displayName: "J" }), null);
});
test("independent shops can prepare their first Stripe shopper and return to free shops without a radio trial", async () => {
  const snapshot = { ...inspection(), freeMerchant: true };
  const h = mount({ snapshot });
  const links = tree => nodes(tree).filter(n => n.type === "a").map(n => n.props.href);
  assert.deepEqual(links(h.tree), ["/admin/retail-rewards/merchants", "/admin/retail-rewards/preparation/unpaid-shopper?organisationId=org-test"]);
  assert.match(text(h.tree), /shop stays free.*No Retail Radio trial is required/);
  assert.match(text(h.tree), /No unpaid test applicants/);
  await h.submit();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(JSON.parse(h.calls[0].body), { operation: "prepare", organisationId: "org-test", email: values.email,
    displayName: values.displayName, customerId: values.customerId, confirmCreate: true });
  assert.match(text(h.tree), /disabled · invitation none/);
  assert.match(text(h.tree), /No membership/);
  assert.equal(links(h.tree)[0], "/admin/retail-rewards/merchants");
  assert.equal(links(mount().tree)[0], "/admin/retail-rewards/preparation?organisationId=org-test");
  assert.equal(ui.safeUnpaidShopperInspection(snapshot, "another-shop"), null);
  for (const freeMerchant of ["true", false, 1, null])
    assert.equal(ui.safeUnpaidShopperInspection({ ...snapshot, freeMerchant }, "org-test"), null);
});
test("unpaid form sends pinned target and preserves disabled saved status without granting access", async () => {
  const h = mount(); await h.submit({ ...values, email: " UNPAID@example.invalid ", displayName: ` ${values.displayName} ` });
  assert.equal(h.calls.length, 1); const req = h.calls[0]; assert.equal(req.credentials, "same-origin"); assert.equal(req.redirect, "error");
  assert.deepEqual(JSON.parse(req.body), { operation: "prepare", organisationId: "org-test", email: values.email, displayName: values.displayName, customerId: values.customerId, confirmCreate: true });
  assert.match(text(h.tree), /Unpaid shopper prepared/); assert.match(text(h.tree), /disabled · invitation none/); assert.match(text(h.tree), /No membership/);
});
test("unpaid form requires confirmation and suppresses duplicate or uncertain writes", async () => {
  const no = mount(); await no.submit({ ...values, confirmCreate: "" }); assert.equal(no.calls.length, 0);
  let fail; const h = mount({ handler: () => new Promise((_resolve, reject) => { fail = reject; }) });
  const a = h.submit(); const b = h.submit(); assert.equal(h.calls.length, 1); fail(Error("PRIVATE_DETAIL")); await Promise.all([a, b]);
  assert.match(text(h.tree), /interrupted request may have been saved/); assert.doesNotMatch(text(h.tree), /PRIVATE_DETAIL/);
  await h.submit(); assert.equal(h.calls.length, 1); assert.ok(nodes(h.tree).filter(n => n.type === "fieldset").every(n => n.props.disabled));
});
test("unpaid form clears private state on auth denial without reading body", async () => {
  for (const status of [401, 403]) { const res = new Response("PRIVATE_DETAIL", { status }); const h = mount({ handler: () => res });
    await h.submit(); assert.equal(res.bodyUsed, false); assert.doesNotMatch(text(h.tree), /Synthetic shop|PRIVATE_DETAIL/); assert.equal(nodes(h.tree).some(n => n.type === "form"), false); }
});
test("unpaid form cannot display foreign, active or extra-field responses as success", async () => {
  for (const result of [{ ...prepared, organisationId: "foreign" }, { ...prepared, secret: "private" }, { ...prepared, shopper: { ...prepared.shopper, status: "ACTIVE" } },
    { ...prepared, shopper: { ...prepared.shopper, email: "foreign@example.invalid" } }, { ...prepared, binding: { ...prepared.binding, customerId: "cus_Foreign" } }]) {
    const h = mount({ handler: () => Response.json(result) }); await h.submit();
    assert.doesNotMatch(text(h.tree), /Unpaid shopper prepared|foreign@example|cus_Foreign/); assert.ok(nodes(h.tree).filter(n => n.type === "fieldset").every(n => n.props.disabled));
  }
});
test("unpaid invitation is separate, transient, expires and never appears in URLs", async () => {
  const token = "a".repeat(64), reply = { ok: true, organisationId: "org-test", shopperId: row.shopperId, invitationToken: token,
    checkedAt: new Date().toISOString(), invitationExpiresAt: new Date(Date.now() + 60_000).toISOString(), checkoutOnly: true };
  const h = mount({ snapshot: { ...inspection(), shoppers: [row] }, handler: () => Response.json(reply) });
  await h.submit({ confirmIssue: "on" }, 0); assert.deepEqual(JSON.parse(h.calls[0].body), { operation: "issueInvitation", shopperId: row.shopperId, organisationId: "org-test", confirmIssue: true });
  assert.equal(nodes(h.tree).find(n => n.type === "textarea").props.value, token);
  assert.ok(nodes(h.tree).filter(n => n.type === "a").every(n => !n.props.href.includes(token)));
  const expiry = [...h.timers.values()].find(t => t.ms > 45_000); assert.ok(expiry); expiry.fn(); h.render();
  assert.equal(nodes(h.tree).some(n => n.type === "textarea"), false); h.unmount();
});
const fullInvitation = () => ({ ok: true, organisationId: "org-test", shopperId: row.shopperId, invitationToken: "b".repeat(64),
  checkedAt: "2026-12-03T10:00:00.000Z", invitationExpiresAt: "2026-12-03T10:30:00.000Z", checkoutOnly: true });
test("full-duration invitations display independently of browser wall-clock skew", async () => {
  for (const clockOffsetMs of [-2 * 3600_000, -2000, 0, 2000, 2 * 3600_000]) {
    const reply = fullInvitation();
    const h = mount({ snapshot: { ...inspection(), shoppers: [row] }, clockOffsetMs, handler: () => Response.json(reply) });
    await h.submit({ confirmIssue: "on" }, 0);
    assert.equal(nodes(h.tree).find(n => n.type === "textarea")?.props.value, reply.invitationToken);
    assert.match(text(h.tree), /One-time invitation prepared/);
    assert.equal([...h.timers.values()].find(t => t.ms > 45_000)?.ms, 30 * 60_000);
  }
});
test("invitation display subtracts elapsed request time and expires without the wall clock", async () => {
  let resolve;
  const h = mount({ snapshot: { ...inspection(), shoppers: [row] }, handler: () => new Promise(done => { resolve = done; }) });
  const pending = h.submit({ confirmIssue: "on" }, 0);
  h.advance(12_000); resolve(Response.json(fullInvitation())); await pending;
  const expiry = [...h.timers.values()].find(t => t.ms > 45_000);
  assert.equal(expiry.ms, 30 * 60_000 - 12_000);
  h.advance(expiry.ms); expiry.fn(); h.render();
  assert.equal(nodes(h.tree).some(n => n.type === "textarea"), false);
});
test("expired, overlong or malformed server lifetimes cannot display an invitation", async () => {
  for (const patch of [{ checkedAt: undefined }, { checkedAt: "invalid" }, { checkedAt: "2026-12-03T10:30:00.000Z" },
    { checkedAt: "2026-12-03T10:31:00.000Z" }, { invitationExpiresAt: "2026-12-03T10:30:00.001Z" }]) {
    const h = mount({ snapshot: { ...inspection(), shoppers: [row] }, handler: () => Response.json({ ...fullInvitation(), ...patch }) });
    await h.submit({ confirmIssue: "on" }, 0);
    assert.equal(nodes(h.tree).some(n => n.type === "textarea"), false);
    assert.match(text(h.tree), /saved result could not be confirmed/);
  }
  let resolve;
  const h = mount({ snapshot: { ...inspection(), shoppers: [row] }, handler: () => new Promise(done => { resolve = done; }) });
  const pending = h.submit({ confirmIssue: "on" }, 0); h.advance(2000);
  resolve(Response.json({ ...fullInvitation(), invitationExpiresAt: "2026-12-03T10:00:01.000Z" })); await pending;
  assert.equal(nodes(h.tree).some(n => n.type === "textarea"), false);
});
test("a response arriving after timeout cannot reveal a code or trigger an automatic reissue", async () => {
  for (const phase of ["response", "body", "delayed-timer"]) {
    let resolve, bodyStarted;
    const bodyReady = new Promise(done => { bodyStarted = done; });
    const h = mount({ snapshot: { ...inspection(), shoppers: [row] }, handler: () => phase !== "body"
      ? new Promise(done => { resolve = done; })
      : { ok: true, status: 201, json: () => new Promise(done => { resolve = done; bodyStarted(); }) } });
    const pending = h.submit({ confirmIssue: "on" }, 0);
    if (phase === "body") await bodyReady;
    const timeout = [...h.timers.values()].find(t => t.ms === 45_000); h.advance(45_000);
    if (phase !== "delayed-timer") timeout.fn();
    assert.equal(h.calls[0].signal.aborted, phase !== "delayed-timer");
    resolve(phase !== "body" ? Response.json(fullInvitation()) : fullInvitation()); await pending;
    assert.equal(nodes(h.tree).some(n => n.type === "textarea"), false);
    assert.match(text(h.tree), /interrupted request may have been saved/);
    await h.submit({ confirmIssue: "on" }, 0); assert.equal(h.calls.length, 1);
  }
});
test("unpaid invitation cannot be reissued for accepted or member accounts", () => {
  for (const variant of [{ ...row, membershipPresent: true }, { ...row, invitationStatus: "ACCEPTED" }, { ...row, status: "ACTIVE" }]) {
    const h = mount({ snapshot: { ...inspection(), shoppers: [variant] } }); assert.equal(nodes(h.tree).filter(n => n.type === "form").length, 1);
  }
});
test("unpaid unmount aborts without late state changes and changed target cannot receive stale success", async () => {
  for (const unmount of [true, false]) {
    let resolve; const h = mount({ handler: () => new Promise(done => { resolve = done; }) }); const pending = h.submit();
    if (unmount) { h.unmount(); assert.equal(h.calls[0].signal.aborted, true); } else { h.props.organisationId = "foreign"; h.render(); }
    resolve(Response.json(prepared)); await pending;
    assert.equal(h.writesAfterUnmount, 0); if (!unmount) assert.doesNotMatch(text(h.tree), /Unpaid shopper prepared|Synthetic shop/);
  }
});
test("unpaid page validates a single target and guards private page props", async () => {
  let calls = 0; const mod = evaluate(pageCode, { "@/lib/retail-rewards/unpaid-shopper-preparation-server": { loadUnpaidShopperPreparationPage: async () => { calls++; return inspection(); } }, "./UnpaidShopperPreparation": { __esModule: true, default: () => null } });
  for (const query of [{}, { organisationId: ["org-test", "foreign"] }, { organisationId: "../foreign" }, { organisationId: "org-test", token: "private" }]) {
    const invalid = await mod.default({ searchParams: query });
    assert.match(text(invalid), /Choose the prepared test shop/);
    assert.ok(nodes(invalid).some(n => n.props.href === "/admin/retail-rewards/merchants")); }
  assert.equal(calls, 0); const tree = await mod.default({ searchParams: Promise.resolve({ organisationId: "org-test" }) });
  assert.equal(calls, 1); assert.equal(tree.props.organisationId, "org-test"); assert.equal(mod.metadata.referrer, "no-referrer"); assert.equal(mod.metadata.robots.index, false);
});
