import { rewardIdSchema } from "./contracts.mjs";
import { rewardsMutationOriginAllowed } from "./offer-http.mjs";
import { pilotCashierInputSchema } from "./pilot-cashier-provisioning.mjs";
import { safePilotCashierCreated, safePilotCashierInspection, pilotCashierMessage } from "./pilot-cashier-ui.mjs";

const MAX_BYTES = 8192;
const HEADERS = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const statuses = { AUTH_REQUIRED: 401, FORBIDDEN: 403, INVALID_REQUEST: 400, PREPARATION_UNAVAILABLE: 409,
  REVIEW_TOO_LARGE: 409, EMAIL_EXISTS: 409, CONFLICT: 409, UNAVAILABLE: 503 };
const reply = (body, status, extra = {}) => Response.json(body, { status, headers: { ...HEADERS, ...extra } });
function denied(code) {
  const key = Object.hasOwn(statuses, code) ? code : "UNAVAILABLE";
  return reply({ ok: false, code: key, error: pilotCashierMessage(key) }, statuses[key]);
}
function throttle(limit) {
  const retry = Number(limit?.retryAfterSeconds), seconds = Number.isFinite(retry) ? Math.min(3600, Math.max(1, Math.ceil(retry))) : 60;
  return reply({ ok: false, code: "RATE_LIMITED", error: pilotCashierMessage("RATE_LIMITED") }, 429, { "Retry-After": String(seconds) });
}
async function boundedJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) return null;
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BYTES)) return null;
  const reader = request.body?.getReader(); if (!reader) return null;
  try {
    const chunks = []; let length = 0;
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      if (!(value instanceof Uint8Array)) { await reader.cancel(); return null; }
      length += value.byteLength; if (length > MAX_BYTES) { await reader.cancel(); return null; } chunks.push(value);
    }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { return null; } finally { reader.releaseLock(); }
}

export function createPilotCashierHttp({ authorize, rateLimit, loadService, env = {} }) {
  async function execute(request, read) {
    try {
      const method = read ? "GET" : "POST";
      if (request.method !== method) return reply({ ok: false, code: "METHOD_NOT_ALLOWED", error: `Use ${method} for this operation.` }, 405, { Allow: method });
      const query = new URL(request.url).searchParams;
      let organisationId;
      if (read) {
        if ([...query.keys()].some(key => key !== "organisationId") || query.getAll("organisationId").length !== 1 ||
            !rewardIdSchema.safeParse(query.get("organisationId")).success) return denied("INVALID_REQUEST");
        organisationId = query.get("organisationId");
        if (request.headers.get("sec-fetch-site") === "cross-site") return denied("FORBIDDEN");
      } else {
        if (query.size) return denied("INVALID_REQUEST");
        if (!rewardsMutationOriginAllowed(request, env)) return denied("FORBIDDEN");
      }
      const operation = read ? "inspectPilotCashier" : "createPilotCashier";
      const ip = await rateLimit({ request, operation }); if (ip?.allowed !== true) return throttle(ip);
      const access = await authorize(); if (access?.ok !== true) return denied(access?.code);
      if (!rewardIdSchema.safeParse(access.userId).success) return denied("UNAVAILABLE");
      const user = await rateLimit({ request, operation, principal: `admin:${access.userId}` }); if (user?.allowed !== true) return throttle(user);
      let input = { organisationId };
      if (!read) {
        const parsed = pilotCashierInputSchema.safeParse(await boundedJson(request));
        if (!parsed.success) return denied("INVALID_REQUEST"); input = parsed.data; organisationId = input.organisationId;
      }
      const service = await loadService(), result = await (read ? service.inspect(input) : service.create(input));
      if (result?.ok !== true) return denied(result?.code);
      const safe = read ? safePilotCashierInspection(result, organisationId) : safePilotCashierCreated(result, organisationId);
      if (!safe || !read && (safe.cashier.email !== input.email || safe.cashier.name !== input.name)) return denied("UNAVAILABLE");
      return reply(safe, read ? 200 : 201);
    } catch { return denied("UNAVAILABLE"); }
  }
  return Object.freeze({ run: request => execute(request, false), read: request => execute(request, true) });
}
