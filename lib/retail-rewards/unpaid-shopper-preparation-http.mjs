import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsMutationOriginAllowed } from "./offer-http.mjs";
import { unpaidShopperPrepareInputSchema, unpaidShopperInvitationInputSchema } from "./unpaid-shopper-preparation-contracts.mjs";
import { safeUnpaidShopperInspection, safeUnpaidShopperPrepared, safeUnpaidShopperInvitation, unpaidShopperPreparationMessage } from "./unpaid-shopper-preparation-ui.mjs";

const writeSchema = z.discriminatedUnion("operation", [
  unpaidShopperPrepareInputSchema.extend({ operation: z.literal("prepare") }).strict(),
  unpaidShopperInvitationInputSchema.extend({ operation: z.literal("issueInvitation") }).strict()
]);
const HEADERS = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const statuses = { AUTH_REQUIRED: 401, FORBIDDEN: 403, INVALID_REQUEST: 400, PREPARATION_UNAVAILABLE: 409,
  STRIPE_PREPARATION_UNAVAILABLE: 409, REVIEW_TOO_LARGE: 409, EMAIL_EXISTS: 409,
  CONFLICT: 409, INVITATION_UNAVAILABLE: 409, UNAVAILABLE: 503 };
const reply = (value, status, extra = {}) => Response.json(value, { status, headers: { ...HEADERS, ...extra } });
function denied(code) {
  const key = Object.hasOwn(statuses, code) ? code : "UNAVAILABLE";
  return reply({ ok: false, code: key, error: unpaidShopperPreparationMessage(key) }, statuses[key]);
}
async function boundedJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) return null;
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > 8192)) return null;
  const reader = request.body?.getReader(); if (!reader) return null;
  const cancel = () => { try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {} };
  let timer;
  try {
    return await Promise.race([ (async () => {
    const chunks = []; let size = 0;
    while (true) { const { value, done } = await reader.read(); if (done) break;
      if (!(value instanceof Uint8Array) || (size += value.byteLength) > 8192) { cancel(); return null; } chunks.push(value); }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    })(), new Promise(resolve => { timer = setTimeout(() => { cancel(); resolve(null); }, 3000); }) ]);
  } catch { cancel(); return null; } finally { clearTimeout(timer); try { reader.releaseLock(); } catch {} }
}
export function createUnpaidShopperPreparationHttp({ authorize, rateLimit, loadService, env = {} }) {
  async function execute(request, read) {
    try {
      const method = read ? "GET" : "POST";
      if (request.method !== method) return reply({ ok: false, code: "METHOD_NOT_ALLOWED" }, 405, { Allow: method });
      const query = new URL(request.url).searchParams;
      let input, operation = read ? "inspect" : "write";
      if (read) {
        if ([...query.keys()].some(key => key !== "organisationId") || query.getAll("organisationId").length !== 1 ||
          !rewardIdSchema.safeParse(query.get("organisationId")).success) return denied("INVALID_REQUEST");
        if (request.headers.get("sec-fetch-site") === "cross-site") return denied("FORBIDDEN");
        input = { organisationId: query.get("organisationId") };
      } else if (query.size || !rewardsMutationOriginAllowed(request, env)) return denied("FORBIDDEN");
      const limited = async principal => {
        const result = await rateLimit({ request, operation: `unpaidShopper:${operation}`, ...(principal ? { principal } : {}) });
        if (result?.allowed === true) return null;
        const n = Number(result?.retryAfterSeconds), retry = Number.isFinite(n) ? Math.min(3600, Math.max(1, Math.ceil(n))) : 60;
        return reply({ ok: false, code: "RATE_LIMITED", error: unpaidShopperPreparationMessage("RATE_LIMITED") }, 429, { "Retry-After": String(retry) });
      };
      const ip = await limited(); if (ip) return ip;
      const access = await authorize(); if (access?.ok !== true) return denied(access?.code);
      if (!rewardIdSchema.safeParse(access.userId).success) return denied("UNAVAILABLE");
      const principal = await limited(`admin:${access.userId}`); if (principal) return principal;
      if (!read) { const parsed = writeSchema.safeParse(await boundedJson(request)); if (!parsed.success) return denied("INVALID_REQUEST");
        ({ operation, ...input } = parsed.data); }
      const service = await loadService(), result = await service[operation](input);
      if (result?.ok !== true) return denied(result?.code);
      const safe = read ? safeUnpaidShopperInspection(result, input.organisationId) : operation === "prepare"
        ? safeUnpaidShopperPrepared(result, input) : safeUnpaidShopperInvitation(result, input.shopperId, input.organisationId);
      if (!safe) return denied("UNAVAILABLE");
      return reply(safe, read ? 200 : 201);
    } catch { return denied("UNAVAILABLE"); }
  }
  return Object.freeze({ read: request => execute(request, true), write: request => execute(request, false) });
}
