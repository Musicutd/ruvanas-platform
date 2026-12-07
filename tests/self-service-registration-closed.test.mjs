import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { renderShopperHomepage } from "../lib/shopper-homepage.mjs";
import {
  SELF_SERVICE_REGISTRATION_ENABLED,
  SELF_SERVICE_REGISTRATION_MESSAGE,
  isInternalRegistrationTestRequest
} from "../lib/registration-availability.mjs";

test("paid and trial self-service registration is disabled until payments are ready", async () => {
  const [route, page, login, publicGuide] = await Promise.all([
    readFile(new URL("../app/api/auth/register/route.js", import.meta.url), "utf8"),
    readFile(new URL("../app/register/page.js", import.meta.url), "utf8"),
    readFile(new URL("../app/login/page.js", import.meta.url), "utf8"),
    readFile(new URL("../app/how-it-works/page.js", import.meta.url), "utf8")
  ]);

  assert.equal(SELF_SERVICE_REGISTRATION_ENABLED, false);
  const internalRequest = {
    url: "http://127.0.0.1:3100/api/auth/register",
    headers: { get: () => "a".repeat(32) }
  };
  const safeTestEnvironment = {
    RUN_DATABASE_TESTS: "1",
    INTERNAL_REGISTRATION_TEST_KEY: "a".repeat(32),
    DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/ruvanas"
  };
  assert.equal(isInternalRegistrationTestRequest(internalRequest, safeTestEnvironment), true);
  assert.equal(isInternalRegistrationTestRequest({ ...internalRequest, url: "https://ruvanas.example/api/auth/register" }, safeTestEnvironment), false);
  assert.equal(isInternalRegistrationTestRequest(internalRequest, { ...safeTestEnvironment, DATABASE_URL: "postgresql://db.example/ruvanas" }), false);
  assert.equal(isInternalRegistrationTestRequest({ headers: { get: () => "wrong" } }, safeTestEnvironment), false);
  assert.match(SELF_SERVICE_REGISTRATION_MESSAGE, /payment setup/i);
  assert.match(route, /!SELF_SERVICE_REGISTRATION_ENABLED && !isInternalRegistrationTestRequest\(request\)/);
  assert.match(route, /freeAccessRegistrationRoute: "\/register\/free-access"/);
  assert.match(route, /status: 403/);
  assert.match(page, /Plan registration is temporarily paused/);
  assert.match(page, /All paid and trial tiers remain unavailable/);
  assert.match(page, /\/register\/free-access/);
  const { html: homepage } = renderShopperHomepage();
  assert.match(homepage, /href="#sign-in"/);
  assert.match(homepage, /id="sign-in"/);
  assert.match(homepage, /href="\/login"/);
  assert.match(homepage, /(?:sign.?in|registration|accounts?)[^<.]{0,100}(?:not (?:available|open|live)|unavailable|disabled|paused)|(?:not (?:available|open|live)|unavailable|disabled|paused)[^<.]{0,100}(?:sign.?in|registration|accounts?)/i);
  assert.doesNotMatch(homepage, /href="[^"#]*(?:register|sign-?up)|\/api\/|<form\b/i);
  assert.doesNotMatch(login, /href="\/register"/);
  assert.match(login, /href="\/register\/free-access"/);
  assert.match(publicGuide, /href="\/register\/free-access"/);
});
