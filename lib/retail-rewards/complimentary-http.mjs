import { rewardsMutationOriginAllowed } from "./offer-http.mjs";
import { boundedBody } from "./free-merchant-setup-http.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { complimentaryQuery, complimentaryChange, complimentarySnapshotSchema, complimentaryDenied } from "./complimentary-contracts.mjs";

const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie",
  "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const reply = (value, status = 200, extra) => Response.json(value, { status, headers: { ...headers, ...extra } });
function denied(code) { const result = complimentaryDenied(code); return reply(result, result.status); }
const limited = () => reply({ ok: false, code: "RATE_LIMITED", error: "Please wait a minute and try again." }, 429, { "Retry-After": "60" });

export function createComplimentaryHttp({ env = {}, authorize, loadService, rateLimit }) {
  return Object.freeze({ async run(request) {
    try {
      const writing = request.method === "POST";
      if (!writing && request.method !== "GET") return reply({ ok: false, code: "METHOD_NOT_ALLOWED" }, 405, { Allow: "GET, POST" });
      if (request.headers.get("sec-fetch-site") === "cross-site" || writing && !rewardsMutationOriginAllowed(request, env)) return denied("FORBIDDEN");
      const query = new URL(request.url).searchParams;
      if (query.size !== (writing ? 0 : 1)) return denied("INVALID_REQUEST");
      if ((await rateLimit({ request }))?.allowed !== true) return limited();
      const access = await authorize();
      if (access?.ok !== true) return denied(access?.code);
      if (!rewardIdSchema.safeParse(access.userId).success) return denied("UNAVAILABLE");
      if ((await rateLimit({ request, userId: access.userId }))?.allowed !== true) return limited();
      const parsed = writing ? complimentaryChange.safeParse(await boundedBody(request))
        : complimentaryQuery.safeParse(Object.fromEntries(query));
      if (!parsed.success) return denied("INVALID_REQUEST");
      const input = parsed.data, service = await loadService();
      const result = await (writing ? service.change(input) : service.snapshot(input));
      if (result?.ok !== true) return denied(result?.code);
      const safe = complimentarySnapshotSchema.safeParse(result);
      if (!safe.success || safe.data.organisationId !== input.organisationId) return denied("UNAVAILABLE");
      const { slots, invitation } = safe.data, slot = slots[input.slot - 1];
      if (input.operation === "invite" ? invitation?.slot !== input.slot || !slot.invitationId ||
          slot.invitationId === input.expectedInvitationId : invitation !== undefined) return denied("UNAVAILABLE");
      if (input.grantId && slot.grantId !== input.grantId ||
          input.operation === "assign" && slot.email !== input.email ||
          input.operation === "revoke" && slot.status !== "revoked") return denied("UNAVAILABLE");
      return reply(safe.data);
    } catch { return denied("UNAVAILABLE"); }
  } });
}
