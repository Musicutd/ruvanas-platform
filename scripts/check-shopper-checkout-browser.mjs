import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const options = { "base-url": "http://127.0.0.1:8792/", output: path.join(repo, ".next", "shopper-checkout-browser-check") };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const key = args[i].replace(/^--/, "");
  if (!["base-url", "playwright-module", "output"].includes(key) || !args[i + 1]) throw new Error("Use --base-url, --playwright-module or --output.");
  options[key] = args[++i];
}
const base = new URL(options["base-url"]);
assert.equal(base.hostname, "127.0.0.1"); assert.equal(base.protocol, "http:");
assert.equal(base.pathname, "/"); assert.equal(base.search + base.hash + base.username + base.password, "");
const require = createRequire(options["playwright-module"] ? path.resolve(options["playwright-module"]) : path.join(repo, "package.json"));
const { chromium } = require("playwright"), output = path.resolve(options.output);
await mkdir(output, { recursive: true });
// Playwright disables BFCache by default; exercise actual browser restoration.
const browser = await chromium.launch({ channel: "chrome", headless: true, ignoreDefaultArgs: ["--disable-back-forward-cache"] });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
const passed = [], errors = [], outside = [], keyboard = [];
await context.addInitScript(() => {
  window.checkoutPageRestored = false;
  window.addEventListener("pageshow", event => { window.checkoutPageRestored = event.persisted; });
});
await context.route("**/*", async route => {
  if (new URL(route.request().url()).origin !== base.origin) { outside.push(route.request().url()); await route.abort(); }
  else await route.continue();
});
const page = await context.newPage(); page.setDefaultTimeout(10000); page.on("pageerror", error => errors.push(error.message));
const button = name => page.getByRole("button", { name, exact: true });
const month = page.getByRole("radio", { name: /Monthly/ }), year = page.getByRole("radio", { name: /Yearly/ });
const inspect = () => page.evaluate(() => window.checkoutPreview.inspect());
const bodyText = () => page.locator("main").innerText();
const overflow = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "No horizontal overflow");
const screenshot = async name => { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true }); };
async function reset(mode = "ready", returnKind = null) {
  await page.evaluate(({ mode, returnKind }) => window.checkoutPreview.reset(mode, returnKind), { mode, returnKind });
  await page.getByRole("heading", { name: ["ready", "yearly-lost"].includes(mode) ? "Choose your billing cycle" : "Your test membership", exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector("main[data-theme]")?.getAttribute("data-theme") === "dark");
}
async function check(name, run) { await run(); passed.push(name); console.log(`PASS ${name}`); }
let failure;
try {
  await page.goto(base.href); await button("Start test checkout").waitFor();
  await check("Initial screen is read-only and explicit about synthetic test payments", async () => {
    const text = await bodyText(); assert.match(text, /LOCAL PREVIEW/); assert.match(text, /€15\.00/); assert.match(text, /€150\.00/); assert.match(text, /No real payment is taken/);
    assert.equal(await month.isChecked(), true); assert.equal(await year.isChecked(), false);
    assert.deepEqual((await inspect()).requests, []); assert.deepEqual((await inspect()).navigations, []);
  });
  await check("Legacy monthly-only checkout still displays its one saved test price", async () => {
    await reset("legacy");
    assert.match(await bodyText(), /€9\.99/); assert.equal(await page.getByRole("radio").count(), 0);
    assert.deepEqual((await inspect()).requests, []); assert.deepEqual((await inspect()).navigations, []);
  });
  for (const size of [{ width: 320, height: 740 }, { width: 390, height: 844 }, { width: 1440, height: 1100 }]) {
    for (const theme of ["dark", "light"]) {
      await check(`Checkout fits ${size.width}px in ${theme} mode with visible keyboard focus`, async () => {
        await page.setViewportSize(size); await reset();
        if (theme === "light") await button("Switch to light mode").click();
        assert.equal(await page.locator("main").getAttribute("data-theme"), theme); await overflow();
        await page.locator("header a").focus(); let reached = false;
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press("Tab");
          const item = await page.evaluate(() => {
            const active = document.activeElement, el = active.closest("label") || active;
            const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
            return { name: el.getAttribute("aria-label") || el.textContent.trim().replace(/\s+/g, " "),
              visible: rect.width > 0 && rect.height > 0 && rect.top >= -1 && rect.bottom <= innerHeight + 1,
              outlined: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 };
          });
          keyboard.push({ width: size.width, theme, ...item }); assert.equal(item.visible, true, JSON.stringify(item)); assert.equal(item.outlined, true, JSON.stringify(item));
          if (item.name === "My savings") { reached = true; break; }
        }
        assert.equal(reached, true); await screenshot(`01-checkout-${size.width}-${theme}`);
        await month.focus(); await page.keyboard.press("ArrowDown");
        assert.equal(await year.isChecked(), true); assert.match(await bodyText(), /€150\.00 each year/);
        await overflow(); await screenshot(`01-yearly-${size.width}-${theme}`);
        assert.equal((await inspect()).requests.length, 0);
      });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const interval of ["month", "year"]) {
    await check(`New ${interval} checkout sends one key and the chosen interval without any price fields`, async () => {
      await reset();
      await (interval === "month" ? month : year).check();
      assert.deepEqual((await inspect()).requests, []);
      await button("Start test checkout").click();
      await page.waitForFunction(() => window.checkoutPreview.inspect().navigations.length === 1);
      const after = await inspect();
      assert.deepEqual(after.requests.map(row => row.method), ["GET", "POST"]);
      assert.deepEqual(after.requests[1].body, { requestKey: after.generatedKeys[0], interval, catalogVersion: after.overview.catalogVersion });
      assert.equal(after.overview.plan.interval, interval);
      assert.equal(after.generatedKeys.length, 1); assert.equal(new URL(page.url()).origin, base.origin);
    });
  }
  await check("A price change between the read and checkout requires a new choice at the revised amount", async () => {
    await reset(); await year.check();
    const before = await inspect();
    await page.evaluate(() => window.checkoutPreview.failNext("reprice"));
    await button("Start test checkout").click();
    await page.getByRole("alert").waitFor();
    assert.match(await bodyText(), /Your checkout changed/);
    const rejected = await inspect();
    assert.equal(rejected.navigations.length, 0);
    assert.equal(rejected.overview.attempt, null);
    assert.equal(rejected.requests[1].body.catalogVersion, before.overview.catalogVersion);
    assert.notEqual(rejected.overview.catalogVersion, before.overview.catalogVersion);
    await button("Refresh status").click(); await year.waitFor();
    assert.equal(await month.isChecked(), false); assert.equal(await year.isChecked(), false);
    assert.equal(await button("Start test checkout").count(), 0);
    assert.match(await bodyText(), /€165\.00/);
    await year.check(); assert.match(await bodyText(), /€165\.00 each year/);
    await button("Start test checkout").click();
    await page.waitForFunction(() => window.checkoutPreview.inspect().navigations.length === 1);
    const after = await inspect();
    assert.deepEqual(after.requests.map(row => row.method), ["GET", "POST", "GET", "GET", "POST"]);
    assert.equal(after.generatedKeys.length, 2);
    assert.deepEqual(after.requests.at(-1).body, { requestKey: after.generatedKeys[1], interval: "year", catalogVersion: rejected.overview.catalogVersion });
  });
  await check("Yearly checkout recovers its saved test amount and key after a lost reply", async () => {
    await reset("yearly-lost"); await year.check(); await button("Start test checkout").click();
    await page.getByRole("alert").waitFor();
    await button("Refresh status").click(); await button("Continue test checkout").waitFor();
    assert.equal(await page.getByRole("radio").count(), 0);
    const text = await bodyText(); assert.match(text, /€150\.00/); assert.match(text, /per year/); assert.doesNotMatch(text, /€15\.00|per month/);
    await screenshot("07-yearly-retry-mobile"); await button("Continue test checkout").click();
    await page.waitForFunction(() => window.checkoutPreview.inspect().navigations.length === 1);
    const after = await inspect();
    assert.deepEqual(after.requests.filter(row => row.method === "POST").map(row => row.body),
      Array(2).fill({ requestKey: after.generatedKeys[0], interval: "year", catalogVersion: after.overview.catalogVersion }));
    assert.equal(after.generatedKeys.length, 1);
  });
  await check("Return and cancel notices never create or confirm a payment", async () => {
    for (const kind of ["return", "cancel"]) {
      await reset("open", kind); await button("Continue test checkout").waitFor();
      assert.match(await bodyText(), kind === "return" ? /Returning from Stripe does not confirm payment/ : /does not cancel a subscription or confirm a payment/);
      assert.equal((await inspect()).requests.length, 0); assert.equal((await inspect()).navigations.length, 0);
    }
    await screenshot("02-return-open-mobile");
  });
  await check("Explicit continue refreshes saved state and reuses only its own request key", async () => {
    await reset("open"); const before = await inspect(); await button("Continue test checkout").click();
    await page.waitForFunction(() => window.checkoutPreview.inspect().navigations.length === 1);
    const after = await inspect(); assert.deepEqual(after.requests.map(row => row.method), ["GET", "POST"]);
    assert.deepEqual(after.requests[1].body, { requestKey: before.overview.attempt.requestKey }); assert.equal(after.generatedKeys.length, 0);
    assert.equal(after.navigations[0], "https://checkout.stripe.com/c/pay/cs_test_SyntheticOnly"); assert.equal(new URL(page.url()).origin, base.origin);
  });
  await check("Lost reply recovers from saved state and retries the same intent", async () => {
    await reset("lost-reply"); await button("Start test checkout").click(); await page.getByRole("alert").waitFor();
    const first = await inspect(); const key = first.requests.find(row => row.method === "POST").body.requestKey;
    assert.doesNotMatch(await bodyText(), /PRIVATE_FIXTURE_DETAIL/); assert.equal(first.navigations.length, 0);
    await button("Refresh status").click(); await button("Continue test checkout").waitFor(); await button("Continue test checkout").click();
    await page.waitForFunction(() => window.checkoutPreview.inspect().navigations.length === 1);
    const after = await inspect(); assert.deepEqual(after.requests.filter(row => row.method === "POST").map(row => row.body), [{ requestKey: key }, { requestKey: key }]);
    assert.equal(after.generatedKeys.length, 1);
  });
  for (const deny of [false, true]) {
    await check(deny ? "Real browser Back rechecks and clears expired shopper access" : "Real browser Back releases redirect state with one read and no payment retry", async () => {
      await reset("open"); await button("Continue test checkout").click();
      await page.waitForFunction(() => window.checkoutPreview.inspect().navigations.length === 1);
      assert.equal(await button("Refresh status").isDisabled(), true);
      if (deny) await page.evaluate(() => window.checkoutPreview.failNext("deny"));
      const before = await inspect(), returnUrl = page.url();
      // Simulate leaving Checkout, remaining entirely on the loopback fixture.
      await page.evaluate(() => location.assign("/rewards"));
      await page.waitForURL(new URL("/rewards", base).href); await button("Start test checkout").waitFor();
      assert.equal((await inspect()).requests.length, 0);
      await page.goBack({ waitUntil: "commit" }); await page.waitForURL(returnUrl, { waitUntil: "commit" });
      await page.waitForFunction(() => window.checkoutPageRestored === true);
      await page.waitForFunction(() => window.checkoutPreview.inspect().requests.length === 3);
      if (deny) await page.getByRole("alert").waitFor();
      else await page.waitForFunction(() => !Array.from(document.querySelectorAll("button")).find(el => el.textContent === "Refresh status").disabled);
      const after = await inspect(); assert.deepEqual(after.requests.map(row => row.method), ["GET", "POST", "GET"]);
      assert.deepEqual(after.navigations, before.navigations); assert.deepEqual(after.generatedKeys, before.generatedKeys);
      assert.doesNotMatch(await bodyText(), /Opening Stripe/);
      assert.equal(await button("Refresh status").isDisabled(), deny);
      if (deny) {
        assert.match(await bodyText(), /sign in again/); assert.doesNotMatch(await bodyText(), /€9\.99/);
        assert.equal(await page.getByRole("button", { name: /^(Start|Continue).*checkout$/ }).count(), 0);
      } else await button("Continue test checkout").waitFor();
      await screenshot(deny ? "06-restored-access-unavailable-mobile" : "05-restored-checkout-mobile");
    });
  }
  await check("Completed status comes from a read and never changes access or savings", async () => {
    await reset("open", "return"); await page.evaluate(() => window.checkoutPreview.complete()); await button("Refresh status").click();
    await page.getByRole("heading", { name: "Your test checkout completed", exact: true }).waitFor();
    const text = await bodyText(); assert.match(text, /Membership access is verified separately from Checkout/); assert.match(text, /does not create a live paid subscription/);
    assert.equal(await page.getByRole("button", { name: /^(Start|Continue).*checkout$/ }).count(), 0);
    assert.deepEqual((await inspect()).requests.map(row => row.method), ["GET"]); assert.equal((await inspect()).navigations.length, 0); await screenshot("03-completed-mobile");
  });
  await check("Access denial clears old data and prevents subsequent payment actions", async () => {
    await reset("open"); await page.evaluate(() => window.checkoutPreview.failNext("deny")); await button("Refresh status").click(); await page.getByRole("alert").waitFor();
    const text = await bodyText(); assert.match(text, /sign in again/); assert.doesNotMatch(text, /€9\.99|PRIVATE_FIXTURE_DETAIL/);
    assert.equal(await button("Refresh status").isDisabled(), true); assert.equal(await page.getByRole("button", { name: /^(Start|Continue).*checkout$/ }).count(), 0);
    assert.equal(await page.getByRole("link", { name: "Shopper sign-in", exact: true }).getAttribute("href"), "/rewards/sign-in");
    assert.equal((await inspect()).navigations.length, 0); await screenshot("04-access-unavailable-mobile");
  });
  await check("Review-required state blocks another checkout; storage and browser remain isolated", async () => {
    await reset("review"); await page.getByRole("heading", { name: "We need to check this checkout", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^(Start|Continue).*checkout$/ }).count(), 0);
    assert.equal((await inspect()).requests.length, 0); assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.equal((await context.cookies()).length, 0); assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  });
} catch (error) { failure = error; await screenshot("failure").catch(() => {}); }
finally {
  await writeFile(path.join(output, "browser-results.json"), JSON.stringify({ passed: passed.length, tests: passed,
    failure: failure ? String(failure.message) : null, browser: "isolated headless Chrome", base: base.href, keyboard, browserErrors: errors,
    externalRequestsBlocked: outside.length, syntheticPaymentsOnly: true, realAccounts: false, realPayments: false, databaseAccess: false,
    flagsChanged: false, encodersTouched: false }, null, 2) + "\n");
  await browser.close();
}
if (failure) throw failure;
console.log(JSON.stringify({ passed: passed.length, output }));
