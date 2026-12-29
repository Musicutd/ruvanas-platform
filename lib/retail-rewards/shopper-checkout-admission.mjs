import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { hashShopperSessionToken } from "./shopper-access.mjs";
import { createShopperPaymentAccess } from "./shopper-payment-access.mjs";
import { readShopperAuthPolicy, canonicalEmailSchema } from "./shopper-auth-contracts.mjs";
import { readShopperStripeBillingPolicy, stripeBillingReference } from "./shopper-stripe-billing-contracts.mjs";
import { pilotPreviewShopperAllowed } from "./pilot-preview-shopper.mjs";
import { isRetryableTransactionError } from "../transaction-retry.mjs";

const DAY = 86_400_000, TOKEN = /^[a-f0-9]{64}$/;
const date = z.date().refine(value => Number.isFinite(value.getTime()));
const version = z.number().int().positive().max(2_147_483_647);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const finite = value => value instanceof Date && Number.isFinite(value.getTime());

// Separate from coupon entitlement and existing member/ledger access. No
// existing pilot membership may be removed, ignored or renewed by this gate.
export function readShopperCheckoutAdmissionPolicy(env = {}) {
  try {
    const billing = readShopperStripeBillingPolicy(env), auth = readShopperAuthPolicy(env);
    const flag = env.RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED;
    const valid = billing.valid && auth.valid && [undefined, "false", "true"].includes(flag);
    return { valid, enabled: valid && billing.enabled && auth.enabled && flag === "true" };
  } catch { return { valid: false, enabled: false }; }
}

export const shopperCheckoutOnlyAccessSchema = z.object({ ok: z.literal(true), shopperId: rewardIdSchema,
  sessionId: rewardIdSchema, scope: z.literal("STRIPE_TEST_CHECKOUT"), bindingId: rewardIdSchema,
  invitationId: rewardIdSchema }).strict();
const bindingSchema = z.object({ id: rewardIdSchema, shopperId: rewardIdSchema,
  accountId: stripeBillingReference("acct"), customerId: stripeBillingReference("cus"),
  createdByUserId: rewardIdSchema, createdAt: date }).strict();
const invitationSchema = z.object({ id: rewardIdSchema, shopperId: rewardIdSchema,
  emailCanonical: canonicalEmailSchema, authVersion: version, createdAt: date, expiresAt: date,
  acceptedAt: date, revokedAt: z.null() }).strict();
const bindingSelect = Object.freeze({ id: true, shopperId: true, accountId: true, customerId: true,
  createdByUserId: true, createdAt: true });
const invitationSelect = Object.freeze({ id: true, shopperId: true, emailCanonical: true, authVersion: true,
  createdAt: true, expiresAt: true, acceptedAt: true, revokedAt: true });

/** Read-only preparation evidence, never authority supplied by the browser.
 * accepted:false is used only while authenticating a still-pending invitation.
 * A consumed invitation remains evidence after its original expiry, but only
 * if acceptance happened inside its original bounded window. */
export async function readPreparedShopperCheckoutAdmission({ db, env = {}, shopperId, authVersion,
  clock = () => new Date(), accepted = true, emailCanonical } = {}) {
  if (!readShopperCheckoutAdmissionPolicy(env).enabled) return null;
  if (!rewardIdSchema.safeParse(shopperId).success || !version.safeParse(authVersion).success) return null;
  const accountId = env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID;
  if (!stripeBillingReference("acct").safeParse(accountId).success) return null;
  const started = clock(); if (!finite(started)) return null;
  const row = await db.rewardShopper.findUnique({ where: { id: shopperId }, select: {
    id: true, status: true, authVersion: true, membership: { select: { id: true } },
    stripeCustomerBinding: { select: bindingSelect },
    ...(accepted ? { invitation: { select: invitationSelect }, credential: { select: { shopperId: true, emailCanonical: true } } } : {})
  } });
  if (!row || row.id !== shopperId || row.authVersion !== authVersion || row.membership !== null ||
    !(accepted ? row.status === "ACTIVE" : ["DISABLED", "ACTIVE"].includes(row.status))) return null;
  const binding = bindingSchema.safeParse(row.stripeCustomerBinding);
  if (!binding.success || binding.data.shopperId !== shopperId || binding.data.accountId !== accountId || binding.data.createdAt > started) return null;
  let invitationId;
  if (accepted) {
    const invitation = invitationSchema.safeParse(row.invitation);
    if (!invitation.success) return null;
    const value = invitation.data;
    if (value.shopperId !== shopperId || value.authVersion !== authVersion || value.emailCanonical !== row.invitation.emailCanonical ||
      row.credential?.shopperId !== shopperId || row.credential.emailCanonical !== value.emailCanonical ||
      (emailCanonical !== undefined && emailCanonical !== value.emailCanonical) ||
      value.createdAt > value.acceptedAt || value.acceptedAt >= value.expiresAt || value.acceptedAt > started ||
      value.expiresAt - value.createdAt > DAY) return null;
    invitationId = value.id;
  }
  if (!await pilotPreviewShopperAllowed({ db, env, shopperId })) return null;
  const end = clock();
  if (!finite(end) || end < started || end - started > 20_000 ||
    env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID !== accountId || !readShopperCheckoutAdmissionPolicy(env).enabled) return null;
  return Object.freeze({ bindingId: binding.data.id, accountId, ...(accepted ? { invitationId } : {}) });
}

const sessionSchema = z.object({ id: rewardIdSchema, shopperId: rewardIdSchema, tokenHash: z.string().regex(TOKEN),
  authVersion: version, createdAt: date, expiresAt: date, revokedAt: z.null(),
  shopper: z.object({ id: rewardIdSchema, authVersion: version, status: z.literal("ACTIVE") }).strict() }).strict();
class Denied extends Error { constructor(code) { super("Checkout access unavailable."); this.code = code; } }
const deny = code => { throw new Denied(code); };
function exact(rows, key, value) {
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.[key] !== value) deny("UNAUTHENTICATED");
}

/** Deny-only fresh committed read, called with the ROOT client after the
 * transaction locks the shopper parent FOR UPDATE. An earlier membership
 * insert may be invisible to its SERIALIZABLE snapshot. The FK parent lock
 * waits for earlier inserts and blocks later ones; this separate read catches
 * the earlier commit. It never substitutes for transaction authentication.
 * Bound pool waits; a late read has no writes or authority-bearing callback. */
export async function hasNoCommittedShopperMembership({ db, shopperId } = {}) {
  if (!rewardIdSchema.safeParse(shopperId).success) return false;
  let timer;
  try {
    const row = await Promise.race([
      Promise.resolve().then(() => db.rewardShopperMembership.findUnique({ where: { shopperId }, select: { id: true } })),
      new Promise(resolve => { timer = setTimeout(() => resolve(undefined), 2000); })
    ]);
    return row === null;
  } catch { return false; }
  finally { clearTimeout(timer); }
}

/** Billing-only loader. The existing member loader and all coupon/ledger
 * guards retain their existing membership requirement. Call with the real
 * SERIALIZABLE transaction client so locks survive through the billing write. */
export function createShopperCheckoutAccess({ db, env = {}, shopperToken, clock = () => new Date() } = {}) {
  const member = createShopperPaymentAccess({ db, env, shopperToken, clock, forSubscription: true });
  async function loadShopper(client = db) {
    const existing = await member.loadShopper(client);
    if (existing.ok || existing.code !== "FORBIDDEN" || !readShopperCheckoutAdmissionPolicy(env).enabled) return existing;
    const transaction = client !== db;
    try {
      const secret = env.SESSION_SECRET, accountId = env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID;
      const hash = hashShopperSessionToken(shopperToken, secret);
      let start, previous;
      const now = () => {
        if (!readShopperCheckoutAdmissionPolicy(env).enabled) deny("FEATURE_DISABLED");
        if (env.SESSION_SECRET !== secret || env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID !== accountId) deny("UNAUTHENTICATED");
        const at = clock();
        if (!finite(at) || previous && at < previous || start && at - start > 20_000) deny("UNAVAILABLE");
        start ||= new Date(at); previous = new Date(at); return new Date(at);
      };
      async function authenticate() {
        now();
        const parsed = sessionSchema.safeParse(await client.rewardShopperSession.findUnique({ where: { tokenHash: hash }, select: {
          id: true, shopperId: true, tokenHash: true, authVersion: true, createdAt: true, expiresAt: true, revokedAt: true,
          shopper: { select: { id: true, authVersion: true, status: true } }
        } }));
        if (!parsed.success) deny("UNAUTHENTICATED");
        const row = parsed.data, at = now();
        if (row.tokenHash !== hash || row.shopper.id !== row.shopperId || row.authVersion !== row.shopper.authVersion ||
          row.createdAt > at || row.expiresAt <= at || row.expiresAt <= row.createdAt || row.expiresAt - row.createdAt > DAY) deny("UNAUTHENTICATED");
        const admission = await readPreparedShopperCheckoutAdmission({ db: client, env, shopperId: row.shopperId,
          authVersion: row.authVersion, clock: now });
        if (!admission) deny("FORBIDDEN");
        if (row.expiresAt <= now()) deny("UNAUTHENTICATED");
        return Object.freeze({ ok: true, shopperId: row.shopperId, sessionId: row.id,
          scope: "STRIPE_TEST_CHECKOUT", bindingId: admission.bindingId, invitationId: admission.invitationId });
      }
      const initial = await authenticate();
      if (transaction) {
        if (typeof client?.$queryRaw !== "function" || typeof client?.$transaction === "function") deny("UNAVAILABLE");
        // The parent UPDATE lock conflicts with first-membership FK inserts.
        // A fresh committed veto additionally catches inserts that committed
        // after this transaction's snapshot but before it acquired that lock.
        exact(await client.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${initial.shopperId} FOR UPDATE`, "id", initial.shopperId);
        if (!await hasNoCommittedShopperMembership({ db, shopperId: initial.shopperId })) deny("FORBIDDEN");
        await client.$queryRaw`SELECT "id" FROM "RewardShopperMembership" WHERE "shopperId" = ${initial.shopperId} FOR SHARE`;
        exact(await client.$queryRaw`SELECT "id" FROM "RewardShopperStripeCustomerBinding" WHERE "id" = ${initial.bindingId} AND "shopperId" = ${initial.shopperId} FOR SHARE`, "id", initial.bindingId);
        exact(await client.$queryRaw`SELECT "id" FROM "RewardShopperInvitation" WHERE "id" = ${initial.invitationId} AND "shopperId" = ${initial.shopperId} FOR SHARE`, "id", initial.invitationId);
        exact(await client.$queryRaw`SELECT "shopperId" FROM "RewardShopperCredential" WHERE "shopperId" = ${initial.shopperId} FOR SHARE`, "shopperId", initial.shopperId);
        exact(await client.$queryRaw`SELECT "id" FROM "RewardShopperSession" WHERE "id" = ${initial.sessionId} AND "shopperId" = ${initial.shopperId} FOR SHARE`, "id", initial.sessionId);
        await client.$queryRaw`SELECT "shopperId" FROM "RewardPilotShopperEnrollment" WHERE "shopperId" = ${initial.shopperId} FOR SHARE`;
        if (!same(initial, await authenticate())) deny("UNAUTHENTICATED");
      }
      now(); return initial;
    } catch (error) {
      if (transaction && isRetryableTransactionError(error)) throw error;
      return rewardsDenied(error instanceof Denied ? error.code : "UNAVAILABLE");
    }
  }
  return Object.freeze({ loadShopper });
}
