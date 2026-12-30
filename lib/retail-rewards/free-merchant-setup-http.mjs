import { z } from "zod";
import { rewardsMutationOriginAllowed } from "./offer-http.mjs";
import { rewardIdSchema, rewardLimitsSchema } from "./contracts.mjs";
import { freeMerchantSetupSchema, freeMerchantSetupDenied, merchantListQuery, merchantStatus, MERCHANT_PAGE_SIZE } from "./free-merchant-setup-contracts.mjs";
import { COMPLIMENTARY_SLOTS } from "./complimentary-term.mjs";

const HEADERS = Object.freeze({ "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
const iso = z.iso.datetime();
const merchant = z.object({ id: rewardIdSchema, organisationId: rewardIdSchema,
  name: z.string().min(2).max(160), slug: z.string().min(1).max(180).regex(/^[a-z0-9-]+$/),
  status: merchantStatus, version: z.number().int().positive(),
  policyVersion: z.literal(1), startsAt: iso, expiresAt: iso.nullable(), limits: rewardLimitsSchema, networkOptIn: z.boolean() }).strict();
const listedMerchant = merchant.extend({
  complimentaryAssigned: z.number().int().min(0).max(COMPLIMENTARY_SLOTS),
  locations: z.array(z.object({ name: z.string(), city: z.string().nullable() }).strict()).max(2),
  onboarding: z.object({
  prepareCashier: z.boolean(), reviewPilot: z.boolean(), prepareShopper: z.boolean(), manageComplimentary: z.boolean()
}).strict() });
const listResult = z.object({ ok: z.literal(true), merchants: z.array(listedMerchant).max(MERCHANT_PAGE_SIZE),
  page: z.number().int().positive(), pageSize: z.literal(MERCHANT_PAGE_SIZE), total: z.number().int().nonnegative(),
  policy: rewardLimitsSchema }).strict();

function directoryQuery(params) {
  const query = {};
  for (const [key, value] of params) {
    if (!["q", "page", "status"].includes(key) || Object.hasOwn(query, key)) return null;
    if (key === "page" && !/^[1-9]\d{0,8}$/.test(value)) return null;
    query[key] = key === "page" ? Number(value) : value;
  }
  const parsed = merchantListQuery.safeParse(query);
  return parsed.success ? parsed.data : null;
}
const mutationResult = z.object({ ok: z.literal(true), merchant, ownerId: rewardIdSchema.nullable(), locationId: rewardIdSchema.nullable() }).strict();
const reply = (value, status, extra = {}) => Response.json(value, { status, headers: { ...HEADERS, ...extra } });
const denied = code => { const result = freeMerchantSetupDenied(code); return reply(result, result.status); };
export async function boundedBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) return null;
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 8192)) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  try {
    const chunks = []; let length = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || (length += value.byteLength) > 8192) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { return null; }
  finally { reader.releaseLock(); }
}
export function createFreeMerchantSetupHttp({ authorize, loadService, rateLimit, env = {} }) {
  return Object.freeze({ async run(request) {
    try {
      if (!["GET", "POST"].includes(request.method)) return reply({ ok: false, code: "METHOD_NOT_ALLOWED" }, 405, { Allow: "GET, POST" });
      const params = new URL(request.url).searchParams;
      const query = request.method === "GET" ? directoryQuery(params) : null;
      if (request.method === "GET" ? !query : params.size) return denied("INVALID_REQUEST");
      if (request.method === "POST" && !rewardsMutationOriginAllowed(request, env)) return denied("FORBIDDEN");
      const ipLimit = await rateLimit({ request });
      if (ipLimit?.allowed !== true) return reply({ ok: false, code: "RATE_LIMITED", error: "Please wait before trying again." }, 429, { "Retry-After": "60" });
      const access = await authorize();
      if (access?.ok !== true) return denied(access?.code);
      if (!rewardIdSchema.safeParse(access.userId).success) return denied("UNAVAILABLE");
      const userLimit = await rateLimit({ request, userId: access.userId });
      if (userLimit?.allowed !== true) return reply({ ok: false, code: "RATE_LIMITED", error: "Please wait before trying again." }, 429, { "Retry-After": "60" });
      let input;
      if (request.method === "POST") {
        const parsed = freeMerchantSetupSchema.safeParse(await boundedBody(request));
        if (!parsed.success) return denied("INVALID_REQUEST");
        input = parsed.data;
      }
      const service = await loadService(), result = request.method === "GET" ? await service.list(query) : await service.run(input);
      if (result?.ok !== true) return denied(result?.code);
      const safe = (request.method === "GET" ? listResult : mutationResult).safeParse(result);
      if (!safe.success) return denied("UNAVAILABLE");
      return reply(safe.data, request.method === "POST" && input.operation === "create" ? 201 : 200);
    } catch { return denied("UNAVAILABLE"); }
  } });
}
