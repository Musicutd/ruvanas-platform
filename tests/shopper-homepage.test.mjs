import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { initialiseShopperHomepage, renderShopperHomepage, SHOPPER_HOMEPAGE_PUBLIC_IMAGES } from "../lib/shopper-homepage.mjs";

test("homepage documents and CSP script bytes are identical across LF and CRLF source checkouts", async () => {
  const source = (await readFile(new URL("../lib/shopper-homepage.mjs", import.meta.url), "utf8")).replace(/\r\n?/g, "\n");
  const sources = [source, source.replace(/\n/g, "\r\n")];
  const [lf, crlf] = await Promise.all(sources.map(content =>
    import(`data:text/javascript;base64,${Buffer.from(content, "utf8").toString("base64")}`)));

  // Function source retains checkout line endings, unlike cooked template
  // literals. This verifies the fixture actually exercises the CSP hash risk.
  assert.doesNotMatch(lf.initialiseShopperHomepage.toString(), /\r/);
  assert.match(crlf.initialiseShopperHomepage.toString(), /\r\n/);
  const images = { bag: "data:image/webp;base64,UklGRg==" };
  const renderedLF = lf.renderShopperHomepage({ images });
  const renderedCRLF = crlf.renderShopperHomepage({ images });
  for (const part of ["html", "body", "css", "script"]) {
    assert.ok(renderedLF[part] === renderedCRLF[part], `${part} bytes must not depend on checkout line endings`);
    assert.doesNotMatch(renderedCRLF[part], /\r/, `${part} must contain only LF line endings`);
  }
});

test("both preview entry points discourage indexing, link following and archiving", async () => {
  const page = await readFile(new URL("../app/page.js", import.meta.url), "utf8");
  const robots = page.match(/\brobots\s*:\s*\{([^}]*)\}/)?.[1];
  assert.ok(robots, "the React entry must explicitly declare preview robots metadata");
  assert.match(robots, /\bindex\s*:\s*false\b/);
  assert.match(robots, /\bfollow\s*:\s*false\b/);
  assert.match(robots, /\bnoarchive\s*:\s*true\b/);
  const content = renderShopperHomepage().html.match(/<meta\s+name="robots"\s+content="([^"]+)"\s*>/)?.[1];
  assert.ok(content, "the frozen document must declare preview robots metadata");
  assert.deepEqual(content.split(",").map(value => value.trim()).sort(), ["noarchive", "nofollow", "noindex"]);
});

test("the live homepage uses the shared static renderer without a database, session or registration dependency", async () => {
  const [page, client, document] = await Promise.all([
    readFile(new URL("../app/page.js", import.meta.url), "utf8"),
    readFile(new URL("../app/components/ShopperHomepage.js", import.meta.url), "utf8"),
    readFile(new URL("../lib/shopper-homepage-document.mjs", import.meta.url), "utf8")
  ]);
  assert.match(page, /renderShopperHomepage\(\{ images: SHOPPER_HOMEPAGE_PUBLIC_IMAGES \}\)/);
  assert.match(page, /<ShopperHomepage body=\{body\} css=\{css\}/);
  assert.ok(client.includes('const teaser = rootRef.current?.querySelector("[data-shopper-home]")'));
  assert.match(client, /initialiseShopperHomepage\(teaser\)/);
  assert.match(document, /renderShopperHomepage/);
  assert.doesNotMatch(page + client + document, /prisma|getSession|cookies\(|registrationProducts|fetch\(|\/api\/|process\.env/);
});

test("direct links, same-page navigation and cleanup keep only the requested teaser dialog open", () => {
  const view = Object.assign(new EventTarget(), { location: { hash: "#sign-in" } });
  const dialog = () => ({
    open: false,
    showModal() { assert.equal(this.open, false); this.open = true; },
    close() { this.open = false; }
  });
  const signIn = dialog(), peek = dialog(), radio = { open: false };
  const elements = { "#for-businesses details": radio, "#sign-in": signIn, "#how-it-works": peek };
  const flags = new Set();
  const root = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: view },
    querySelector: key => elements[key],
    setAttribute: name => flags.add(name),
    removeAttribute: name => flags.delete(name)
  });
  const navigate = hash => {
    view.location.hash = hash;
    view.dispatchEvent(new Event("hashchange"));
  };
  const cleanup = initialiseShopperHomepage(root);
  assert.ok(flags.has("data-enhanced") && signIn.open);
  navigate("#how-it-works");
  assert.ok(!signIn.open && peek.open);
  navigate("#for-businesses");
  assert.ok(radio.open && !peek.open && !signIn.open);
  navigate("#sign-in");
  assert.ok(signIn.open);
  cleanup();
  assert.ok(!flags.has("data-enhanced") && !signIn.open);
  navigate("#how-it-works");
  assert.equal(peek.open, false);
});

test("shopper preview navigation stays within document anchors and the existing business destinations", () => {
  const { body } = renderShopperHomepage();
  const links = [...body.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map(match => match[1]);
  assert.ok(links.length > 0);
  for (const href of links) {
    assert.ok(href.startsWith("#") || ["/", "/login"].includes(href), href);
    if (href.startsWith("#") && href.length > 1) assert.ok(body.includes(`id="${href.slice(1)}"`), `anchor ${href} exists`);
  }
  assert.doesNotMatch(body, /href="[^"#]*(?:register|claim|redeem)|\/api\/|<form\b/i);
});

test("teaser art accepts only reviewed WebP data or its fixed public copy and cannot inject remote media or markup", () => {
  for (const src of ["https://tracker.invalid/pixel.webp", "/unreviewed.webp", "data:image/svg+xml;base64,PHN2Zz4=", "data:text/html;base64,PHNjcmlwdD4=", 'data:image/webp;base64,eA==" onerror="alert(1)']) {
    assert.throws(() => renderShopperHomepage({ images: { bag: src } }), /embedded reviewed WebP/);
  }
  assert.doesNotMatch(renderShopperHomepage().html, /<img\b/, "missing assets never fall back to an external source");
  const { body } = renderShopperHomepage({ images: { bag: "data:image/webp;base64,UklGRg==" } });
  assert.match(body, /src="data:image\/webp;base64,UklGRg=="/);
});

test("the React page uses the byte-identical teaser art without serializing embedded image payloads", async () => {
  assert.deepEqual(Object.keys(SHOPPER_HOMEPAGE_PUBLIC_IMAGES), ["bag"]);
  const { body } = renderShopperHomepage({ images: SHOPPER_HOMEPAGE_PUBLIC_IMAGES });
  assert.doesNotMatch(body, /data:image/);
  assert.ok(Buffer.byteLength(body) < 40_000, "image bytes must not be copied into Next's serialized component properties");
  for (const [key, src] of Object.entries(SHOPPER_HOMEPAGE_PUBLIC_IMAGES)) {
    assert.equal(src, `/images/shopper-homepage/${key}.webp`);
    const [original, copy] = await Promise.all([
      readFile(new URL(`../assets/shopper-homepage/${key}.webp`, import.meta.url)),
      readFile(new URL(`../public${src}`, import.meta.url))
    ]);
    assert.deepEqual(copy, original, `${key} keeps the reviewed image bytes`);
    assert.ok(body.includes(`src="${src}"`));
    for (const unsafe of [`${src}?tracking=1`, `${src}#fragment`, `https://ruvanas.com${src}`,
      "/images/shopper-homepage/hero.webp"]) {
      assert.throws(() => renderShopperHomepage({ images: { [key]: unsafe } }), /embedded reviewed WebP/);
    }
  }
});

test("the teaser leads with Ruvanas Rewards and keeps Retail Radio secondary", () => {
  const { body } = renderShopperHomepage();
  const headings = [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  assert.equal(headings.length, 1);
  const headline = headings[0][1].replace(/<[^>]+>/g, " ").replace(/&#(?:33|x21);/gi, "!")
    .replace(/\s+/g, " ").replace(/ ([,!])/g, "$1").trim();
  assert.equal(headline, "Shop, Save, Repeat!");
  assert.match(body, /Ruvanas/);
  assert.match(body, /\bMalta\b/);
  assert.match(body, /<p class="rt-line">The Future of rewards is almost here\.<\/p>/);
  assert.ok(body.indexOf("The Future of rewards is almost here.") < body.indexOf('id="for-businesses"'));
  assert.match(body, /<summary>About Retail Radio<\/summary>/);
});

test("the teaser provides no example offers, signup or redemption controls", () => {
  const { body } = renderShopperHomepage();
  assert.doesNotMatch(body, /FORMA\b|TABLE &amp; CO\.|CASA LOCAL|\d+% OFF|\bfictional shop\b|\bexample wallet\b/i);
  assert.doesNotMatch(body, /<(?:form|input|select|textarea)\b|href="[^"]*(?:checkout|register|sign-?up|redeem|claim)/i);
  for (const [, label] of body.matchAll(/<(?:a|button)\b[^>]*>([\s\S]*?)<\/(?:a|button)>/gi)) {
    assert.doesNotMatch(label.replace(/<[^>]+>/g, " "), /\b(?:redeem|claim|register|sign up|checkout)\b/i);
  }
});
