import { createHmac, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { ACCOUNT_RECOVERY_TTL_MINUTES } from "../account-recovery.mjs";
import { readPrivatePreviewPolicy } from "../private-preview-policy.mjs";
import { rewardsAccessDeadlineMs } from "./feature-policy.mjs";
import { readPilotPreviewPolicy } from "./pilot-preview-policy.mjs";
import { canonicalEmailSchema, shopperPasswordSchema } from "./shopper-auth-contracts.mjs";
import { shopperRecoveryEnabled } from "./shopper-recovery-policy.mjs";

export const recoveryRequest = z.object({ email: canonicalEmailSchema }).strict();
export const recoveryReset = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/), password: shopperPasswordSchema
}).strict();
const ttl = ACCOUNT_RECOVERY_TTL_MINUTES * 60_000;
const storedPassword = /^\$2[ab]\$12\$[./A-Za-z0-9]{53}$/;
const digest = (secret, purpose, value) => createHmac("sha256", secret)
  .update(`ruvanas-shopper-recovery:v1:${purpose}:${value}`).digest("hex");

class InvalidReset extends Error {}
function requireValid(value) {
  if (!value) throw new InvalidReset();
}

function scope(env) {
  requireValid(shopperRecoveryEnabled(env));
  return JSON.stringify([readPrivatePreviewPolicy(env).previewOrigin, env.RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT,
    rewardsAccessDeadlineMs(env), readPilotPreviewPolicy(env).organisationIds]);
}

// Use fresh reads after acquiring the same shopper lock as login. A login that
// won the lock must have its newly committed session revoked too.
async function lockedIdentity(tx, shopperId, env) {
  const parent = await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${shopperId} FOR UPDATE`;
  requireValid(parent.length === 1 && parent[0].id === shopperId);
  await tx.$queryRaw`SELECT "id" FROM "RewardShopperInvitation" WHERE "shopperId" = ${shopperId} FOR SHARE`;
  await tx.$queryRaw`SELECT "shopperId" FROM "RewardShopperCredential" WHERE "shopperId" = ${shopperId} FOR UPDATE`;
  const shopper = await tx.rewardShopper.findUnique({ where: { id: shopperId }, select: {
    status: true, authVersion: true,
    pilotEnrollment: { select: { organisationId: true, createdAt: true } },
    invitation: { select: { id: true, authVersion: true, emailCanonical: true, createdAt: true,
      acceptedAt: true, expiresAt: true, revokedAt: true } },
    credential: { select: { emailCanonical: true, passwordHash: true, updatedAt: true } }
  } });
  const { invitation: invite, credential, pilotEnrollment: enrollment } = shopper || {};
  requireValid(shopper?.status === "ACTIVE" && enrollment &&
    readPilotPreviewPolicy(env).organisationIds.includes(enrollment.organisationId) &&
    invite?.acceptedAt && invite.revokedAt === null && invite.authVersion === shopper.authVersion &&
    enrollment.createdAt <= invite.createdAt && invite.createdAt <= invite.acceptedAt &&
    invite.acceptedAt < invite.expiresAt && invite.expiresAt - invite.createdAt <= 86_400_000 &&
    credential && credential.emailCanonical === invite.emailCanonical &&
    storedPassword.test(credential.passwordHash));
  return { email: credential.emailCanonical, changedAt: credential.updatedAt, acceptedAt: invite.acceptedAt,
    snapshot: JSON.stringify([shopperId, enrollment.organisationId, invite.id, invite.acceptedAt, invite.authVersion,
      credential.emailCanonical, credential.passwordHash, credential.updatedAt]) };
}

export function createShopperRecoveryService({ db, env, sendEmail, clock = () => new Date() }) {
  // A link belongs to the exact pilot window, credential and accepted invitation.
  // Never send a message or start a bcrypt operation inside a locked transaction.
  function context() {
    const start = clock(), secret = env.SESSION_SECRET, initial = scope(env);
    return {
      origin: readPrivatePreviewPolicy(env).previewOrigin,
      hash: token => digest(secret, "token", token),
      bind: (identity, row) => digest(secret, "binding", JSON.stringify([
        initial, identity.snapshot, row.tokenHash, row.createdAt, row.expiresAt
      ])),
      now(earliest = start, expires = rewardsAccessDeadlineMs(env)) {
        const now = clock();
        requireValid(now instanceof Date && now >= start && now >= earliest && now < expires &&
          now < rewardsAccessDeadlineMs(env) && initial === scope(env) && env.SESSION_SECRET === secret);
        return now;
      }
    };
  }

  return {
    async request(input) {
      const parsed = recoveryRequest.safeParse(input);
      if (!parsed.success || !shopperRecoveryEnabled(env)) return;
      const ctx = context(), { email } = parsed.data;
      const candidate = await db.rewardShopperCredential.findUnique({
        where: { emailCanonical: email }, select: { shopperId: true }
      });
      if (!candidate) return;
      const { shopperId } = candidate;
      const token = randomBytes(32).toString("hex"), tokenHash = ctx.hash(token);
      try {
        const row = await db.$transaction(async tx => {
          const identity = await lockedIdentity(tx, shopperId, env);
          const createdAt = ctx.now();
          requireValid(identity.email === email && identity.acceptedAt <= createdAt && identity.changedAt <= createdAt);
          const expiresAt = new Date(Math.min(+createdAt + ttl, rewardsAccessDeadlineMs(env)));
          const fields = { tokenHash, createdAt, expiresAt };
          const data = { ...fields, binding: ctx.bind(identity, fields) };
          await tx.rewardShopperPasswordReset.upsert({ where: { shopperId }, create: { shopperId, ...data }, update: data });
          ctx.now(createdAt, expiresAt);
          return fields;
        }, { isolationLevel: "ReadCommitted" });
        let delivered = false;
        try {
          ctx.now(row.createdAt, row.expiresAt);
          const result = await sendEmail({ env, recovery: { shopper: true, recipientEmail: email,
            resetUrl: `${ctx.origin}/rewards/reset-password#token=${token}`,
            tokenId: `shopper-${tokenHash}`, expiresAt: row.expiresAt } });
          delivered = result?.delivered === true;
        } finally {
          // A slow failure cannot invalidate a newer request.
          if (!delivered) await db.rewardShopperPasswordReset.deleteMany({ where: { shopperId, tokenHash } });
        }
      } catch (error) { if (!(error instanceof InvalidReset)) throw error; }
    },

    async reset(input) {
      const parsed = recoveryReset.safeParse(input);
      if (!parsed.success || !shopperRecoveryEnabled(env)) return false;
      try {
        const ctx = context(), tokenHash = ctx.hash(parsed.data.token);
        const row = await db.rewardShopperPasswordReset.findUnique({ where: { tokenHash },
          include: { credential: { select: { passwordHash: true } } } });
        requireValid(row && row.tokenHash === tokenHash && row.expiresAt - row.createdAt <= ttl &&
          storedPassword.test(row.credential?.passwordHash));
        ctx.now(row.createdAt, row.expiresAt);
        const reused = await bcrypt.compare(parsed.data.password, row.credential.passwordHash);
        const passwordHash = reused ? null : await bcrypt.hash(parsed.data.password, 12);
        const { shopperId } = row;
        return await db.$transaction(async tx => {
          const identity = await lockedIdentity(tx, shopperId, env);
          requireValid(identity.acceptedAt <= row.createdAt && identity.changedAt <= row.createdAt &&
            row.binding === ctx.bind(identity, row));
          if (reused) {
            // Preserve a valid link for another try. A superseded or stale
            // request must receive the ordinary expired-link response.
            const current = await tx.rewardShopperPasswordReset.findUnique({ where: { shopperId }, select: { binding: true } });
            requireValid(current?.binding === row.binding);
            ctx.now(row.createdAt, row.expiresAt);
            return "PASSWORD_UNCHANGED";
          }
          const now = ctx.now(row.createdAt, row.expiresAt);
          const spent = await tx.rewardShopperPasswordReset.deleteMany({ where: {
            shopperId, tokenHash, binding: row.binding, createdAt: row.createdAt, expiresAt: row.expiresAt
          } });
          requireValid(spent.count === 1);
          await tx.rewardShopperCredential.update({ where: { shopperId }, data: { passwordHash, updatedAt: now } });
          // Raising authVersion would also invalidate accepted invitations and
          // claims. Revoke active sessions directly and preserve expired history.
          await tx.rewardShopperSession.updateMany({ where: { shopperId, revokedAt: null, expiresAt: { gt: now } },
            data: { revokedAt: now } });
          // Issuance and redemption use the same shopper lock. Withdraw only
          // outstanding bearer codes. Claims and completed receipts survive.
          await tx.rewardClaimToken.deleteMany({ where: {
            expiresAt: { gt: now }, claim: { shopperId, redemption: null }
          } });
          ctx.now(now, row.expiresAt);
          return true;
        }, { isolationLevel: "ReadCommitted" });
      } catch (error) {
        if (error instanceof InvalidReset) return false;
        throw error;
      }
    }
  };
}
