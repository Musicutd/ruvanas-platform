import { createHmac } from "node:crypto";
import { authorizeOrdinaryOwnerSession } from "../ordinary-owner-provisioning.mjs";
import { isRetryableTransactionError } from "../transaction-retry.mjs";
import { readShopperPaymentLedgerPolicy } from "./shopper-payment-ledger-contracts.mjs";
import { requireRewardShopperAccess } from "./shopper-access.mjs";
import { rewardsDenied } from "./errors.mjs";

const TOKEN = /^[a-f0-9]{64}$/;
const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const operatorSelect = Object.freeze({
  id: true, userId: true, tokenHash: true, authMethod: true, revokedAt: true,
  expiresAt: true, createdAt: true, lastSeenAt: true,
  user: { select: { id: true, email: true, role: true, privatePreviewAccess: { select: {
    userId: true, enabled: true, passwordEnabled: true, organisationId: true, expiresAt: true, pillars: true
  } } } },
  activeOrganisation: { select: { enterpriseSecurityPolicy: { select: { sessionMaxAgeMinutes: true, idleTimeoutMinutes: true } } } }
});
class Denied extends Error { constructor(code) { super("Payment authority unavailable."); this.code = code; } }
const abort = code => { throw new Denied(code); };
function exact(rows, name, id) {
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.[name] !== id) abort("UNAUTHENTICATED");
}

/** Local integration boundary; no runtime factory or route instantiates it.
 * Tokens come only from server-side cookie extraction, never JSON authority.
 * The ledger calls these loaders with the root client before a transaction and
 * its distinct Prisma transaction client inside it. In-transaction calls lock
 * existing authority rows BEFORE reauthentication. These locks live until that
 * caller's transaction commits/rolls back. Never use a separate root client as
 * the transaction argument, or call the loaders in an autocommit SQL wrapper.
 * No payment, membership, credentials or session lastSeen timestamp is written.
 */
export function createShopperPaymentAccess({ db, env = {}, operatorToken, shopperToken, forSubscription = false,
  clock = () => new Date() } = {}) {
  const enabled = () => readShopperPaymentLedgerPolicy(env).enabled;
  async function load(client, kind, token) {
    if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
    const inTransaction = client !== db;
    try {
      if (typeof token !== "string" || !TOKEN.test(token)) abort("UNAUTHENTICATED");
      const secret = env.SESSION_SECRET;
      if (typeof secret !== "string" || secret.length < 32) abort("UNAVAILABLE");
      let started, previous, operatorMethod;
      const now = () => {
        if (!enabled()) abort("FEATURE_DISABLED");
        if (env.SESSION_SECRET !== secret) abort("UNAUTHENTICATED");
        const at = clock();
        if (!finite(at) || previous && at < previous || started && at - started > 20000) abort("UNAVAILABLE");
        started ||= new Date(at); previous = new Date(at);
        return new Date(at);
      };
      now();
      async function authenticate() {
        now();
        if (kind === "shopper") {
          const value = await requireRewardShopperAccess({ db: client, env, token, clock: now, forSubscription });
          now();
          if (!value.ok) abort(value.code);
          return value;
        }
        const tokenHash = createHmac("sha256", secret).update(token).digest("hex");
        const row = await client.session.findUnique({ where: { tokenHash }, select: operatorSelect });
        const at = now();
        if (!row || row.tokenHash !== tokenHash || row.user?.privatePreviewAccess === undefined) abort("UNAUTHENTICATED");
        const access = authorizeOrdinaryOwnerSession(row, at, env);
        if (!access.ok) abort(access.code === "AUTH_REQUIRED" ? "UNAUTHENTICATED" : access.code);
        if (operatorMethod !== undefined && row.authMethod !== operatorMethod) abort("UNAUTHENTICATED");
        operatorMethod = row.authMethod;
        return Object.freeze({ ok: true, userId: access.userId, sessionId: access.sessionId, role: "SUPER_ADMIN" });
      }
      const initial = await authenticate();
      if (inTransaction) {
        // A root Prisma client is not accepted as an alleged transaction. The
        // real interactive transaction client omits $transaction.
        if (typeof client?.$queryRaw !== "function" || typeof client?.$transaction === "function") abort("UNAVAILABLE");
        if (kind === "operator") {
          exact(await client.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${initial.userId} FOR SHARE`, "id", initial.userId);
          exact(await client.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${initial.sessionId} AND "userId" = ${initial.userId} FOR SHARE`, "id", initial.sessionId);
          await client.$queryRaw`SELECT "userId" FROM "PrivatePreviewAccess" WHERE "userId" = ${initial.userId} FOR SHARE`;
          await client.$queryRaw`SELECT p."id" FROM "EnterpriseSecurityPolicy" p JOIN "Session" s ON s."activeOrganisationId" = p."organisationId"
            WHERE s."id" = ${initial.sessionId} FOR SHARE OF p`;
        } else {
          exact(await client.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${initial.shopperId} FOR SHARE`, "id", initial.shopperId);
          exact(await client.$queryRaw`SELECT "id" FROM "RewardShopperMembership" WHERE "id" = ${initial.membershipId} AND "shopperId" = ${initial.shopperId} FOR SHARE`, "id", initial.membershipId);
          exact(await client.$queryRaw`SELECT "id" FROM "RewardShopperSession" WHERE "id" = ${initial.sessionId} AND "shopperId" = ${initial.shopperId} FOR SHARE`, "id", initial.sessionId);
          // Existing pilot enrollment is immutable in the application. Protect
          // the row as well; absence is not claimed to acquire a gap lock.
          await client.$queryRaw`SELECT "shopperId" FROM "RewardPilotShopperEnrollment" WHERE "shopperId" = ${initial.shopperId} FOR SHARE`;
        }
        now();
        if (!same(initial, await authenticate())) abort("UNAUTHENTICATED");
      }
      now();
      return initial;
    } catch (error) {
      // Preserve serialization/deadlock retry handling in the outer ledger
      // transaction. All final public failures are still redacted there.
      if (inTransaction && isRetryableTransactionError(error)) throw error;
      return rewardsDenied(error instanceof Denied ? error.code : "UNAVAILABLE");
    }
  }
  return Object.freeze({
    loadOperator: (client = db) => load(client, "operator", operatorToken),
    loadShopper: (client = db) => load(client, "shopper", shopperToken)
  });
}
