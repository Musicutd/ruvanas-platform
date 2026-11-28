import { createRequire } from "node:module";
import { Readable } from "node:stream";

const require = createRequire(import.meta.url);
const { NodeNextRequest } = require("next/dist/server/base-http/node.js");
const { NextRequestAdapter } = require("next/dist/server/web/spec-extension/adapters/next-request.js");

export const SAVED_WALLET_TEST_ORIGIN = "https://example.invalid";

// Adapt the actual fetch options emitted by the UI. Node supplies a request
// stream even when a DELETE sends no bytes; a native Request omits that stream.
// No socket, server, credentials or database is involved in this fixture.
export function savedWalletNextRequest(path, options = {}) {
  const bytes = options.body === undefined ? null : Buffer.from(options.body);
  // An empty HTTP body ends without a data chunk. In Node 20, yielding a
  // zero-length Buffer here can leave the adapted web reader waiting forever.
  const incoming = Readable.from(bytes?.length ? [bytes] : []);
  const headers = new Headers(options.headers);
  if (!headers.has("origin")) headers.set("origin", SAVED_WALLET_TEST_ORIGIN);
  if (!headers.has("sec-fetch-site")) headers.set("sec-fetch-site", "same-origin");
  if (!headers.has("content-length")) headers.set("content-length", String(bytes?.length ?? 0));
  incoming.method = options.method || "GET";
  incoming.url = new URL(path, SAVED_WALLET_TEST_ORIGIN).href;
  incoming.headers = Object.fromEntries(headers);
  return NextRequestAdapter.fromNodeNextRequest(new NodeNextRequest(incoming),
    options.signal || new AbortController().signal);
}
