import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import * as contracts from "../lib/retail-rewards/complimentary-contracts.mjs";
import { canonicalEmailSchema } from "../lib/retail-rewards/shopper-auth-contracts.mjs";
import { rewardIdSchema } from "../lib/retail-rewards/contracts.mjs";

const require = createRequire(import.meta.url), React = require("react");
const { renderToStaticMarkup } = require("react-dom/server"), babel = require("next/dist/compiled/babel/core");
const organisationId = "shop-one", email = "shopper@example.invalid", token = "b".repeat(64);
const previousInvitationId = "a".repeat(43), nextInvitationId = "c".repeat(43);
const endpoint = "/api/admin/retail-rewards/merchants/complimentary";
const compiled = new Map();

function component(file, overrides = {}) {
  const filename = file.startsWith("app/") ? file : `app/admin/retail-rewards/merchants/${file}.js`, module = { exports: {} };
  if (!compiled.has(file)) compiled.set(file, babel.transformSync(readFileSync(new URL(`../${filename}`, import.meta.url), "utf8"), {
    filename, babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
  }).code);
  const mocks = {
    "@/lib/retail-rewards/complimentary-contracts.mjs": contracts,
    "@/lib/retail-rewards/shopper-auth-contracts.mjs": { canonicalEmailSchema },
    "@/lib/retail-rewards/contracts.mjs": { rewardIdSchema },
    "next/link": ({ children, ...props }) => React.createElement("a", props, children),
    "next/navigation": { redirect(path) { throw Error(`redirect ${path}`); } },
    ...overrides
  };
  vm.runInNewContext(compiled.get(file), { module, exports: module.exports, AbortController, setTimeout, clearTimeout,
    window: new EventTarget(), require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.endsWith(".module.css")) return { __esModule: true, default: {} };
      if (name === "react" || name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw Error(`Unexpected dependency ${name}`);
    } });
  return module.exports.default;
}

function snapshot(status = "empty", changes = {}) {
  const slots = [1, 2, 3, 4, 5].map(slot => ({ slot, status: "empty", email: null, grantId: null, invitationId: null }));
  if (status !== "empty") slots[0] = { slot: 1, status, email, grantId: "grant-one",
    invitationId: ["invited", "accepted"].includes(status) ? previousInvitationId : null };
  return { ok: true, organisationId, shopName: "One Shop", startsAt: "2027-03-20T23:00:00.000Z",
    expiresAt: "2028-03-20T23:00:00.000Z", canAssign: true, canInvite: false, slots, ...changes };
}
const invitation = { slot: 1, token, expiresAt: "2027-03-22T23:00:00.000Z" };

test("only permitted shops link to their own memberships, independent of cashier and pilot access", () => {
  const Merchant = component("FreeMerchantSetup");
  const list = (status, manageComplimentary) => renderToStaticMarkup(React.createElement(Merchant, {
    initialData: { ok: true, merchants: [{ id: "p", name: "One Shop", organisationId, status, onboarding: { manageComplimentary } }] }
  }));
  for (const status of ["ACTIVE", "SUSPENDED", "CLOSED"]) {
    assert.match(list(status, true), /href="\/admin\/retail-rewards\/merchants\/complimentary\?organisationId=shop-one"/);
    assert.doesNotMatch(list(status, false), /\/complimentary\?organisationId=/);
  }
  assert.match(list("CLOSED", true), /Review complimentary memberships/);
  assert.doesNotMatch(list("PENDING", true), /\/complimentary\?organisationId=/);
});

test("the older-shop lookup submits only an exact workspace ID to the guarded page", () => {
  const Merchant = component("FreeMerchantSetup");
  const html = renderToStaticMarkup(React.createElement(Merchant, { initialData: { ok: true, merchants: [] } }));
  const form = html.match(/<form\b[^>]*action="\/admin\/retail-rewards\/merchants\/complimentary"[^>]*>[\s\S]*?<\/form>/)?.[0];
  assert.ok(form);
  assert.match(form, /method="get"/);
  assert.deepEqual(form.match(/name="[^"]+"/g), ['name="organisationId"']);
  const pattern = new RegExp("^" + form.match(/pattern="([^"]+)"/)[1] + "$", "v");
  for (const id of ["shop-one", "A_b", "a".repeat(191), "", "-bad", "x/y", "x&email=y", "a".repeat(192)]) {
    assert.equal(pattern.test(id), rewardIdSchema.safeParse(id).success);
  }
});

test("complimentary recipients stay out of both global and workspace rehearsal shopper history", async () => {
  const history = [];
  const page = component("app/admin/shoppers/new/page.js", {
    "./CreateDisabledShopperForm": () => null,
    "@/lib/dormant-shopper-server": { authorizeDormantShopperCreation: async () => ({ ok: true }) },
    "@/lib/prisma": { prisma: {
      organisation: { findMany: async () => [{ id: organisationId }] },
      rewardShopperSetup: { findMany: async ({ where }) => { history.push(structuredClone(where)); return []; } }
    } }
  });
  for (const searchParams of [{}, { organisationId }]) await page({ searchParams });
  const shopper = { complimentaryGrant: { is: null } };
  assert.deepEqual(history, [{ shopper }, { organisationId, shopper }]);
});

test("page validates one organisation and checks Super Admin access before loading saved members", async () => {
  const calls = [];
  let allowed = false;
  const page = component("complimentary/page", {
    "./ComplimentaryMemberships": props => React.createElement("span", null, props.initialSnapshot.shopName),
    "@/lib/retail-rewards/complimentary-server": {
      authorizeComplimentaryPage: async id => { calls.push(["auth", id]); return { ok: allowed }; },
      loadComplimentaryPage: async id => { calls.push(["load", id]); return snapshot(); }
    }
  });
  for (const searchParams of [{}, { organisationId: ["one", "two"] }, { organisationId, token }])
    await assert.rejects(() => page({ searchParams }), /redirect \/admin\/retail-rewards\/merchants/);
  assert.deepEqual(calls, []);
  await assert.rejects(() => page({ searchParams: { organisationId } }), /redirect \/admin\/organisations/);
  assert.deepEqual(calls, [["auth", organisationId]]);
  allowed = true;
  const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve({ organisationId }) }));
  assert.deepEqual(calls.slice(1), [["auth", organisationId], ["load", organisationId]]);
  assert.match(html, /21 March 2027.*20 March 2028 inclusive.*Malta time/);
  assert.match(html, /No card, charge or automatic renewal/);
  assert.match(html, /One Shop/);
});

function nodes(tree) { return Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : []; }
function text(tree) { return Array.isArray(tree) ? tree.map(text).join("") : tree?.props ? text(tree.props.children) : ["string", "number"].includes(typeof tree) ? String(tree) : ""; }

// Same hook harness approach as the renewal UI. No external service or real fetch.
function mount(initialSnapshot, ...replies) {
  const cells = [], effects = [], calls = [];
  let cursor, tree;
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], next => { cells[i] = next; }]; },
    useRef(current) { const i = cursor++; return cells[i] ??= { current }; },
    useEffect(effect, deps) { const i = cursor++, old = cells[i];
      if (!old || deps.some((v, j) => v !== old.deps[j])) effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: effect() }; }); }
  };
  const Client = component("complimentary/ComplimentaryMemberships", { react: hooks });
  async function request(path, options) {
    calls.push({ path, ...options, body: options.body && JSON.parse(options.body) });
    const reply = replies.shift();
    return reply instanceof Response ? reply : Response.json(reply);
  }
  function render() {
    cursor = 0;
    tree = Client({ organisationId, initialSnapshot, request });
    while (effects.length) effects.shift()();
  }
  const find = type => nodes(tree).find(n => n.type === type || n.props.type === type);
  const button = label => nodes(tree).find(n => n.type === "button" && (n.props["aria-label"] || text(n)) === label);
  const click = async label => { const item = button(label); assert.ok(item && !item.props.disabled, label); await item.props.onClick({}); render(); };
  const change = (type, value) => { find(type).props.onChange({ target: { value, checked: value } }); render(); };
  async function submit() { await find("form").props.onSubmit({ preventDefault() {} }); render(); }
  render();
  return { calls, find, button, click, change, submit, text: () => text(tree) };
}

test("a permanent assignment requires confirmation of the current email and sends only one POST", async () => {
  const h = mount(snapshot(), snapshot("scheduled"));
  assert.match(h.text(), /0 of 5 places used/);
  for (let i = 1; i <= 5; i++) assert.ok(h.button(`Assign place ${i}`));
  assert.equal(h.button("Assign place 6"), undefined);
  await h.click("Assign place 1");
  h.change("email", "wrong@example.invalid");
  h.change("checkbox", true);
  h.change("email", email.toUpperCase());
  assert.equal(h.find("checkbox").props.checked, false);
  await h.submit();
  assert.equal(h.calls.length, 0);
  h.change("checkbox", true);
  await Promise.all([h.submit(), h.submit()]);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].path, endpoint);
  assert.equal(h.calls[0].method, "POST");
  assert.deepEqual(h.calls[0].body, { operation: "assign", organisationId, slot: 1, email, confirm: true });
  assert.match(h.text(), /1 of 5 places used.*No email was sent.*Scheduled/);
  assert.equal(h.button(`Issue code for ${email}`), undefined);
});

test("only assigned or invited members can receive a code when invitations are enabled", async () => {
  for (const status of ["scheduled", "assigned", "invited", "accepted", "revoked", "expired"]) {
    for (const canInvite of [false, true]) {
      const h = mount(snapshot(status, { canInvite, canAssign: false }));
      assert.equal(!!h.button(`Issue code for ${email}`), canInvite && status === "assigned");
      assert.equal(!!h.button(`Reissue code for ${email}`), canInvite && status === "invited");
      assert.equal(!!h.button(`Revoke membership for ${email}`), !["expired", "revoked"].includes(status));
      assert.equal(h.button("Assign place 2"), undefined);
    }
  }
});

test("a code is displayed once apart from the acceptance link and is discarded on dismissal", async () => {
  const issued = snapshot("invited", { canInvite: true, invitation });
  issued.slots[0].invitationId = nextInvitationId;
  const h = mount(snapshot("invited", { canInvite: true }), issued);
  await h.click(`Reissue code for ${email}`);
  assert.match(h.text(), /previous code will stop working/);
  h.change("checkbox", true);
  await h.submit();
  assert.deepEqual(h.calls[0].body, { operation: "invite", organisationId, slot: 1, grantId: "grant-one",
    expectedInvitationId: previousInvitationId, confirm: true });
  assert.equal(h.find("textarea").props.value, token);
  assert.equal(h.find("textarea").props.readOnly, true);
  assert.equal(h.find("a").props.href, "/rewards/accept-invitation");
  assert.equal(h.button("Refresh memberships").props.disabled, true);
  await h.click("Dismiss code");
  assert.equal(h.find("textarea"), undefined);
});

test("a stale first issue requires a fresh read and explicit review before replacing another admin's code", async () => {
  const h = mount(snapshot("assigned", { canInvite: true }),
    Response.json({ code: "CONFLICT", error: token }, { status: 409 }), snapshot("invited", { canInvite: true }));
  await h.click(`Issue code for ${email}`);
  h.change("checkbox", true);
  await h.submit();
  assert.equal(h.calls[0].body.expectedInvitationId, null);
  assert.match(h.text(), /Refresh memberships and check the invitation/);
  assert.ok(!h.text().includes(token));
  assert.equal(h.find("textarea"), undefined);
  assert.equal(h.button(`Issue code for ${email}`), undefined);
  await h.click("Refresh memberships");
  await h.click(`Reissue code for ${email}`);
  assert.match(h.text(), /previous code will stop working/);
  assert.equal(h.find("checkbox").props.checked, false);
  assert.deepEqual(h.calls.map(call => call.method), ["POST", "GET"]);
});

test("a successful-looking reissue with a stale invitation ID never displays a code", async () => {
  const h = mount(snapshot("invited", { canInvite: true }), snapshot("invited", { canInvite: true, invitation }));
  await h.click(`Reissue code for ${email}`);
  h.change("checkbox", true);
  await h.submit();
  assert.equal(h.find("textarea"), undefined);
  assert.match(h.text(), /change may have saved/);
});

test("revoking an accepted membership does not release its place", async () => {
  const h = mount(snapshot("accepted"), snapshot("revoked"));
  await h.click(`Revoke membership for ${email}`);
  assert.match(h.text(), /cannot be reused/);
  await h.submit();
  assert.equal(h.calls.length, 0);
  h.change("checkbox", true);
  await h.submit();
  assert.deepEqual(h.calls[0].body, { operation: "revoke", organisationId, slot: 1, grantId: "grant-one", confirm: true });
  assert.match(h.text(), /1 of 5 places used.*Revoked/);
  assert.equal(h.button("Assign place 1"), undefined);
  assert.equal(h.button(`Revoke membership for ${email}`), undefined);
});

test("a revoked place and its email remain used and a full shop has no assignment controls", async () => {
  const h = mount(snapshot("revoked"));
  await h.click("Assign place 2");
  h.change("email", email.toUpperCase());
  assert.equal(h.find("checkbox").props.disabled, true);
  assert.match(h.text(), /already in use/);
  await h.click("Cancel");
  assert.equal(h.calls.length, 0);
  const full = snapshot();
  full.slots = full.slots.map(({ slot }) => ({ slot, grantId: `grant-${slot}`, invitationId: null, status: "revoked", email: `shopper${slot}@example.invalid` }));
  const occupied = mount(full);
  assert.match(occupied.text(), /5 of 5 places used/);
  for (let i = 1; i <= 5; i++) assert.equal(occupied.button(`Assign place ${i}`), undefined);
});

test("ambiguous saves require a fresh read before another change", async () => {
  const h = mount(snapshot(), { ok: true }, snapshot("scheduled"));
  await h.click("Assign place 1");
  h.change("email", email);
  h.change("checkbox", true);
  await h.submit();
  assert.match(h.text(), /change may have saved/);
  assert.equal(h.button("Assign place 1"), undefined);
  await h.click("Refresh memberships");
  assert.match(h.text(), /1 of 5 places used.*Scheduled/);
  assert.deepEqual(h.calls.map(call => call.method), ["POST", "GET"]);
});

test("wrong shop, unsolicited codes, authority loss and mismatched recipients fail closed", async () => {
  for (const initial of [snapshot("assigned", { organisationId: "other-shop" }), snapshot("invited", { invitation })]) {
    const h = mount(initial);
    assert.doesNotMatch(h.text(), /One Shop|shopper@example/);
    assert.equal(h.find("textarea"), undefined);
  }
  const result = snapshot("invited", { canInvite: true, invitation });
  result.slots[0].email = "another@example.invalid";
  const h = mount(snapshot("assigned", { canInvite: true }), result, Response.json({ code: "FORBIDDEN", error: token }, { status: 403 }));
  await h.click(`Issue code for ${email}`);
  h.change("checkbox", true);
  await h.submit();
  assert.equal(h.find("textarea"), undefined);
  assert.doesNotMatch(h.text(), /One Shop|another@example/);
  await h.click("Refresh memberships");
  assert.equal(h.calls[1].path, `${endpoint}?organisationId=${organisationId}`);
  assert.equal(h.calls[1].cache, "no-store");
  assert.equal(h.calls[1].method, "GET");
  assert.match(h.text(), /Super Admin/);
  assert.ok(!h.text().includes(token));
});
