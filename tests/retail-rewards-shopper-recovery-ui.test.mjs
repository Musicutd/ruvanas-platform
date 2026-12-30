import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { buildAccountRecoveryEmail } from "../lib/account-recovery.mjs";
import { COMPLIMENTARY_START_MS, COMPLIMENTARY_END_MS } from "../lib/retail-rewards/complimentary-term.mjs";
import * as auth from "../lib/retail-rewards/shopper-auth-contracts.mjs";
import * as recoveryPolicy from "../lib/retail-rewards/shopper-recovery-policy.mjs";
import { pilotPreviewEnvironment, pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";

const require = createRequire(import.meta.url);
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const babel = require("next/dist/compiled/babel/core");
const compiled = new Map();
const styles = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
const token = "b1".repeat(32);
const password = "a local test phrase";
const forbidden = () => { throw new Error("UNEXPECTED_SIDE_EFFECT"); };

function load(file, dependencies = {}, globals = {}) {
  if (!compiled.has(file)) {
    const source = readFileSync(new URL(`../app/rewards/${file}`, import.meta.url), "utf8");
    compiled.set(file, babel.transformSync(source, { filename: file, babelrc: false, configFile: false,
      envName: "test", presets: [require.resolve("next/babel")] }).code);
  }
  const modules = { react: React, "./shopper-auth.module.css": styles,
    "@/lib/retail-rewards/shopper-auth-contracts.mjs": auth, ...dependencies };
  const module = { exports: {} };
  vm.runInNewContext(compiled.get(file), {
    module, exports: module.exports, AbortController, setTimeout, clearTimeout, fetch: forbidden,
    console: new Proxy({}, { get: forbidden }), ...globals,
    require(name) {
      if (Object.hasOwn(modules, name)) return modules[name];
      if (name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw new Error(`Unexpected dependency: ${name}`);
    }
  });
  return module.exports;
}

test("only an enabled shopper sign-in offers recovery and both reset pages enforce their server gate", t => {
  let now = COMPLIMENTARY_START_MS;
  t.mock.method(Date, "now", () => now);
  const Auth = load("ShopperAuthClient.js").default;
  const Recovery = load("ShopperRecoveryClient.js").default;
  const link = 'href="/rewards/forgot-password"';
  for (const props of [{}, { mode: "invitation", recoveryEnabled: true }]) {
    assert.equal(renderToStaticMarkup(React.createElement(Auth, props)).includes(link), false);
  }
  const ordinary = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_PUBLIC_URL: "https://rewards.example.invalid",
    RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: "true",
    SESSION_SECRET: "test-".repeat(8), NOTIFICATION_EMAIL_ENDPOINT: "https://mail.example.invalid/endpoint",
    NOTIFICATION_EMAIL_TOKEN: "local-test-".repeat(3), NOTIFICATION_EMAIL_FROM: "rewards@example.invalid" };
  const active = { ...ordinary, ...pilotPreviewEnvironment() };
  for (const [env, canSignIn, enabled, instant = COMPLIMENTARY_START_MS] of [
    [ordinary, true, false, COMPLIMENTARY_START_MS - 1],
    [ordinary, true, true],
    [ordinary, true, true, COMPLIMENTARY_END_MS - 1],
    [ordinary, true, false, COMPLIMENTARY_END_MS],
    [{ ...ordinary, RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: "false" }, true, false],
    [{ ...ordinary, RUVANAS_RETAIL_REWARDS_ENABLED: "false" }, false, false],
    [active, true, true],
    [{ ...active, RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED: "false" }, true, false],
    [{ ...active, NOTIFICATION_EMAIL_TOKEN: "" }, true, false],
    [{ ...active, ...pilotWindowFixture(Date.now() - 180_000, 60_000) }, false, false],
    [{}, false, false]
  ]) {
    now = instant;
    const dependencies = {
      "../ShopperAuthClient": Auth, "../ShopperRecoveryClient": Recovery,
      "next/navigation": { notFound() { throw new Error("NOT_FOUND"); } },
      "@/lib/retail-rewards/shopper-recovery-policy.mjs": recoveryPolicy
    };
    const page = path => load(path + "/page.js", dependencies, { process: { env } });
    if (canSignIn) {
      const login = renderToStaticMarkup(page("sign-in").default());
      assert.equal(login.includes(link), enabled);
      assert.match(login, /email address from your shopper invitation/);
      assert.match(login, /Public registration is closed/);
      assert.doesNotMatch(login, /pilot|complimentary|stripe|radio plan/i);
    } else assert.throws(page("sign-in").default, /NOT_FOUND/);
    for (const [path, mode] of [["forgot-password", "request"], ["reset-password", "reset"]]) {
      const current = page(path);
      assert.equal(current.dynamic, "force-dynamic");
      assert.equal(current.metadata.referrer, "no-referrer");
      assert.equal(current.metadata.robots.index, false);
      if (!enabled) { assert.throws(current.default, /NOT_FOUND/); continue; }
      const element = current.default();
      assert.equal(element.props.mode, mode);
      const html = renderToStaticMarkup(element);
      assert.doesNotMatch(html, /pilot|complimentary|stripe|radio plan/i);
      if (mode === "request") {
        assert.match(html, /email address you used to accept your shopper invitation/);
        assert.match(html, /href="\/rewards\/accept-invitation"/);
        assert.match(html, /does not create an account or extend your membership/);
      } else {
        assert.doesNotMatch(html, /href="\/rewards\/accept-invitation"/);
        assert.match(html, /signs you out on all devices and cancels outstanding checkout codes/);
        assert.match(html, /Your vouchers and membership stay the same/);
      }
      assert.equal(html.includes("<form"), mode === "request");
    }
  }
});

test("shopper mail displays the exact term cutoff without exposing membership or shop details", () => {
  const resetUrl = "https://rewards.example.invalid/rewards/reset-password#token=" + token;
  const mail = buildAccountRecoveryEmail({ shopper: true, recipientEmail: "member@example.invalid",
    from: "recovery@example.invalid", tokenId: "synthetic-only", resetUrl, expiresAt: new Date(COMPLIMENTARY_END_MS) });
  assert.equal(mail.subject, "Reset your Ruvanas shopper password");
  assert.ok(mail.text.includes(new Date(COMPLIMENTARY_END_MS).toUTCString()));
  assert.equal(mail.text.split(resetUrl).length, 2);
  assert.match(mail.text, /works once/);
  assert.doesNotMatch(mail.subject + mail.text, /pilot|complimentary|stripe|radio plan|synthetic-only|within 30 minutes/i);
});

function nodes(tree) {
  return Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
}

// Exercise handlers and Strict Mode replay with no network or persistent browser state.
function mount({ mode = "reset", hash = "#token=" + token, search = "", respond } = {}) {
  const requests = [], replaced = [], cells = [], effects = [];
  const location = { hash, search, pathname: "/rewards/reset-password" };
  let hide, tree, cursor;
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = initial;
      return [cells[i], value => { cells[i] = value; }]; },
    useRef(initial) { const i = cursor++; return cells[i] ??= { current: initial }; },
    useEffect(fn, deps) {
      const i = cursor++, old = cells[i];
      if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) effects.push(() => {
        old?.cleanup?.(); cells[i] = { deps, fn, cleanup: fn() };
      });
    }
  };
  const Component = load("ShopperRecoveryClient.js", { react: hooks }, {
    window: { location, history: { replaceState(...args) { replaced.push(args); location.hash = location.search = ""; } },
      addEventListener(name, fn) { assert.equal(name, "pagehide"); hide = fn; },
      removeEventListener() { hide = null; } },
    fetch(path, options) {
      requests.push({ path, ...options });
      return respond ? respond() : Response.json({ ok: true, next: "https://outside.invalid", detail: "SECRET" });
    }
  }).default;
  function render() { cursor = 0; tree = Component({ mode }); while (effects.length) effects.shift()(); }
  function find(type) { return nodes(tree).filter(element => element.type === type); }
  function fill(...values) {
    for (const [index, value] of values.entries()) {
      find("input")[index].props.onChange({ target: { value } });
      render();
    }
  }
  async function submit() {
    const pending = find("form")[0].props.onSubmit({ preventDefault() {} });
    render(); await pending; render();
  }
  render();
  for (const cell of cells) if (cell?.fn) { cell.cleanup?.(); cell.cleanup = cell.fn(); }
  render();
  return { requests, replaced, find, fill, submit, hide() { hide(); render(); },
    html: () => renderToStaticMarkup(tree), state: () => JSON.stringify(cells) };
}

test("request checks the email, sends only its canonical form and makes no delivery or account claim", async () => {
  const page = mount({ mode: "request", hash: "" });
  page.fill("bad email"); await page.submit();
  assert.match(page.html(), /valid shopper email/);
  assert.equal(page.requests.length, 0);
  page.fill(" Person@Example.invalid "); await page.submit();
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0].path, "/api/rewards/auth/password-recovery/request");
  assert.deepEqual(JSON.parse(page.requests[0].body), { email: "person@example.invalid" });
  assert.match(page.html(), /If this email belongs to an eligible shopper/);
  assert.doesNotMatch(page.html(), /outside.invalid|SECRET|example.invalid|<form/);
});

test("incomplete or malformed links never enable submission and secrets are removed from the URL", () => {
  for (const hash of ["", "#token=short", "#token=" + token.toUpperCase(), "#token=" + token + "a",
    "#token=" + token + "&token=" + token, "#other=" + token, "#token=" + token + "&next=/admin"]) {
    const page = mount({ hash, search: "?token=" + token });
    assert.deepEqual(page.replaced, [[null, "", "/rewards/reset-password"]]);
    assert.match(page.html(), /Request another link/);
    assert.doesNotMatch(page.html(), /<form|<input|b1b1b1/);
    assert.equal(page.requests.length, 0);
  }
});

test("reset reads the fragment once, enforces shopper password rules and submits only the token and password", async () => {
  const page = mount();
  assert.deepEqual(page.replaced, [[null, "", "/rewards/reset-password"]]);
  assert.equal(page.requests.length, 0);
  assert.ok(page.find("input").every(input => input.props.autoComplete === "new-password"));
  assert.doesNotMatch(page.html(), /b1b1b1/);
  for (const value of ["a".repeat(14), "é".repeat(37), "a".repeat(16) + "\0"]) {
    page.fill(value, value); await page.submit();
    assert.match(page.html(), /role="alert"/);
  }
  page.fill(password, password + "x"); await page.submit();
  assert.match(page.html(), /same password/);
  assert.equal(page.requests.length, 0);
  page.fill(password, password); await page.submit();
  assert.equal(page.requests.length, 1);
  const request = page.requests[0];
  assert.equal(request.path, "/api/rewards/auth/password-recovery/reset");
  assert.equal(request.method, "POST");
  assert.equal(request.headers["Content-Type"], "application/json");
  assert.equal(request.cache, "no-store");
  assert.equal(request.redirect, "error");
  assert.equal(request.mode, "same-origin");
  assert.equal(request.referrerPolicy, "strict-origin");
  assert.deepEqual(JSON.parse(request.body), { token, password });
  assert.match(page.html(), /Sign in again/);
  assert.match(page.html(), /href="\/rewards\/sign-in"/);
  assert.doesNotMatch(page.html() + page.state(), /<form|b1b1b1|local test phrase|outside.invalid|SECRET/);
});

test("reusing the current password prompts for a different one without discarding the reset link", async () => {
  let first = true;
  const page = mount({ respond: () => first ? Response.json({ ok: false, code: "PASSWORD_UNCHANGED" }, { status: 400 }) : Response.json({ ok: true }) });
  page.fill(password, password); await page.submit();
  assert.match(page.html(), /different from your current password/i);
  assert.doesNotMatch(page.html(), /local test phrase|b1b1b1/);
  first = false;
  page.fill(password + "x", password + "x"); await page.submit();
  assert.match(page.html(), /Password updated/);
});

test("unusable links are discarded, temporary errors permit retries and raw provider details stay private", async () => {
  for (const code of ["RESET_UNAVAILABLE", "RATE_LIMITED", "FEATURE_DISABLED", "INVALID_REQUEST", "UNAVAILABLE", "SECRET"]) {
    const page = mount({ respond: () => Response.json({ ok: false, code, error: "SECRET" }, { status: 400 }) });
    page.fill(password, password); await page.submit();
    assert.match(page.html(), /role="alert"/);
    assert.doesNotMatch(page.html(), /SECRET|b1b1b1|local test phrase/);
    assert.equal(page.find("form").length, code === "RESET_UNAVAILABLE" ? 0 : 1);
    assert.doesNotMatch(page.state(), /local test phrase/);
    if (code === "RESET_UNAVAILABLE") assert.doesNotMatch(page.state(), /b1b1b1/);
  }
});

test("duplicate submission is blocked and leaving the page clears secrets and ignores a late reply", async () => {
  let reply;
  const page = mount({ respond: () => new Promise(resolve => { reply = resolve; }) });
  page.fill(password, password);
  const first = page.submit(); await page.submit();
  assert.equal(page.requests.length, 1);
  assert.equal(page.find("button")[0].props.disabled, true);
  page.hide();
  assert.equal(page.requests[0].signal.aborted, true);
  reply(Response.json({ ok: true })); await first;
  assert.doesNotMatch(page.html() + page.state(), /Password updated|b1b1b1|local test phrase/);
  assert.match(page.html(), /Request another link/);
});
