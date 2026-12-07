import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { renderShopperHomepage, SHOPPER_HOMEPAGE_PUBLIC_IMAGES } from "../lib/shopper-homepage.mjs";

test("homepage documents and CSP script bytes are identical across LF and CRLF source checkouts", async () => {
  const source = (await readFile(new URL("../lib/shopper-homepage.mjs", import.meta.url), "utf8")).replace(/\r\n?/g, "\n");
  const sources = [source, source.replace(/\n/g, "\r\n")];
  const [lf, crlf] = await Promise.all(sources.map(content =>
    import(`data:text/javascript;base64,${Buffer.from(content, "utf8").toString("base64")}`)));

  // Function source retains checkout line endings, unlike cooked template
  // literals. This verifies the fixture actually exercises the CSP hash risk.
  assert.doesNotMatch(lf.initialiseShopperHomepage.toString(), /\r/);
  assert.match(crlf.initialiseShopperHomepage.toString(), /\r\n/);
  const images = Object.fromEntries(["hero", "fashion", "dining", "home"].map(name =>
    [name, "data:image/webp;base64,UklGRg=="]));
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
  assert.match(client, /initialiseShopperHomepage\(rootRef\.current\)/);
  assert.match(document, /renderShopperHomepage/);
  assert.doesNotMatch(page + client + document, /prisma|getSession|cookies\(|registrationProducts|fetch\(|\/api\/|process\.env/);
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

test("homepage photography accepts only reviewed WebP data or fixed public copies and cannot inject remote media or markup", () => {
  for (const key of ["hero", "fashion", "dining", "home"]) {
    for (const src of ["https://tracker.invalid/pixel.webp", "/unreviewed.webp", "data:image/svg+xml;base64,PHN2Zz4=", "data:text/html;base64,PHNjcmlwdD4=", 'data:image/webp;base64,eA==" onerror="alert(1)']) {
      assert.throws(() => renderShopperHomepage({ images: { [key]: src } }), /embedded reviewed WebP/);
    }
  }
  assert.doesNotMatch(renderShopperHomepage().html, /<img\b/, "missing assets never fall back to an external source");
  const { body } = renderShopperHomepage({ images: { hero: "data:image/webp;base64,UklGRg==" } });
  assert.match(body, /src="data:image\/webp;base64,UklGRg=="/);
});

test("the React page uses byte-identical fixed public photographs without serializing embedded image payloads", async () => {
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
      `/images/shopper-homepage/${key === "hero" ? "home" : "hero"}.webp`]) {
      assert.throws(() => renderShopperHomepage({ images: { [key]: unsafe } }), /embedded reviewed WebP/);
    }
  }
});

test("sample vouchers explain reuse and keep every claim control disabled", () => {
  const { body } = renderShopperHomepage();
  const dialogs = [...body.matchAll(/<dialog\b[\s\S]*?<\/dialog>/g)].map(match => match[0]);
  assert.equal(dialogs.length, 3);
  for (const dialog of dialogs) {
    assert.match(dialog, /fictional shop and voucher cannot be claimed or redeemed/);
    assert.match(dialog, /<button\b[^>]*\bdisabled[^>]*>Claiming is not open yet<\/button>/);
    assert.doesNotMatch(dialog, /href=|<form\b/);
  }
  assert.match(body, /Reusable · Up to 10 uses/);
  assert.match(body, /Example: 10 of 10 uses remaining/);
  assert.match(body, /An example wallet, not a voucher in your account/);
});
