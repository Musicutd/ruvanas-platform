import { rewardsMutationOriginAllowed } from "./offer-http.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { freeShopperRenewalSchemas, freeShopperRenewalPostSchema, freeShopperRenewalDenied,
  readFreeShopperRenewalPolicy } from "./free-shopper-renewal-contracts.mjs";
import { freeShopperRenewalResultSchemas } from "./free-shopper-renewal-dtos.mjs";

const HEADERS = Object.freeze({ "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
const reply = (value, status = 200, extra = {}) => Response.json(value, { status, headers: { ...HEADERS, ...extra } });
const denied = code => { const result = freeShopperRenewalDenied(code); return reply(result, result.status); };
async function boundedBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) return null;
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 4096)) return null;
  const reader = request.body?.getReader(); if (!reader) return null;
  try {
    const chunks = []; let length = 0;
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      if (!(value instanceof Uint8Array) || (length += value.byteLength) > 4096) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { return null; } finally { reader.releaseLock(); }
}
const throttle = () => reply({ ok: false, code: "RATE_LIMITED", error: "Please wait before trying again." }, 429, { "Retry-After": "60" });
export function createFreeShopperRenewalHttp({ env = {}, authorize, loadService, rateLimit }) {
  return Object.freeze({ async run(request) {
    try {
      if (!["GET", "POST"].includes(request.method)) return reply({ ok: false, code: "METHOD_NOT_ALLOWED" }, 405, { Allow: "GET, POST" });
      if (!readFreeShopperRenewalPolicy(env).available) return denied("FEATURE_DISABLED");
      const query = new URL(request.url).searchParams;
      if (request.headers.get("sec-fetch-site") === "cross-site" || request.method === "POST" && !rewardsMutationOriginAllowed(request, env)) return denied("FORBIDDEN");
      if (request.method === "POST" && query.size || [...query.keys()].some(key => query.getAll(key).length !== 1)) return denied("INVALID_REQUEST");
      if ((await rateLimit({ request }))?.allowed !== true) return throttle();
      const parsed = (request.method === "GET" ? freeShopperRenewalSchemas.snapshot : freeShopperRenewalPostSchema)
        .safeParse(request.method === "GET" ? Object.fromEntries(query) : await boundedBody(request));
      if (!parsed.success) return denied("INVALID_REQUEST");
      const { operation = "snapshot", ...input } = parsed.data;
      const access = await authorize(input.organisationId);
      if (access?.ok !== true) return denied(access?.code);
      if (!rewardIdSchema.safeParse(access.userId).success) return denied("UNAVAILABLE");
      if ((await rateLimit({ request, userId: access.userId }))?.allowed !== true) return throttle();
      const service = await loadService(), result = await service[operation](input);
      if (result?.ok !== true) return denied(result?.code);
      const safe = freeShopperRenewalResultSchemas[operation].safeParse(result);
      if (!safe.success) return denied("UNAVAILABLE");
      // Bind response scope to the requested/reviewed principal, never merely
      // accept a structurally valid but different tenant/shopper response.
      if (operation === "snapshot" && safe.data.organisation.id !== input.organisationId ||
        operation === "review" && (safe.data.organisationId !== input.organisationId || safe.data.shopperId !== input.shopperId || safe.data.expiresAt !== input.expiresAt) ||
        operation === "renew" && (safe.data.shopperId !== input.shopperId || safe.data.expiresAt !== input.expiresAt || safe.data.requestId !== input.requestId)) return denied("UNAVAILABLE");
      return reply(safe.data);
    } catch { return denied("UNAVAILABLE"); }
  } });
}
