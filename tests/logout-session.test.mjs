import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { hashSessionToken, SESSION_COOKIE } from "../lib/session-lookup.js";

// Run both real functions together without loading Prisma or a Next request context.
const source = ["lib/auth.js", "app/api/auth/logout/route.js"].map(file =>
  readFileSync(new URL("../" + file, import.meta.url), "utf8")
    .replace(/^import .*;$/gm, "").replace(/^export /gm, "")
).join("\n");
const hash = token => hashSessionToken(token, "synthetic-logout-session-test-key-only");
const current = "a".repeat(64), other = "b".repeat(64), stale = "c".repeat(64);

async function logout(token, fail = false) {
  const sessions = new Set([hash(current), hash(other)]);
  const deletions = [], writes = [];
  const jar = {
    get: name => name === SESSION_COOKIE && token ? { value: token } : undefined,
    set: (name, value, options) => writes.push([name, value, options.path, options.httpOnly, options.expires.getTime()])
  };
  const prisma = { session: { async deleteMany({ where }) {
    deletions.push(where.tokenHash);
    if (fail) throw new Error("Synthetic storage failure");
    return { count: Number(sessions.delete(where.tokenHash)) };
  } } };
  const response = await runInNewContext(source + "\nPOST()", {
    cookies: () => jar, prisma, SESSION_COOKIE, hashSessionToken: hash,
    NextResponse: Response, console: { error() {} }, process: { env: { NODE_ENV: "production" } }
  });
  return { response, sessions, deletions, writes };
}

test("logout revokes only the current session and also clears stale or missing cookies", async () => {
  for (const token of [current, stale, undefined]) {
    const { response, sessions, deletions, writes } = await logout(token);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/login");
    assert.deepEqual(deletions, token ? [hash(token)] : []);
    assert.deepEqual([...sessions], token === current ? [hash(other)] : [hash(current), hash(other)]);
    assert.deepEqual(writes, [[SESSION_COOKIE, "", "/", true, 0]]);
  }
});

test("failed revocation does not clear the cookie or redirect as if signed out", async () => {
  const { response, sessions, deletions, writes } = await logout(current, true);
  assert.deepEqual(deletions, [hash(current)]);
  assert.deepEqual([...sessions], [hash(current), hash(other)]);
  assert.deepEqual(writes, []);
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("location"), null);
  assert.deepEqual(await response.json(), { error: "Unable to sign out. Please try again." });
});
