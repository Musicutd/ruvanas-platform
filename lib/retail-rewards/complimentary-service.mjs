import { createHash, randomBytes } from "node:crypto";
import { complimentaryAddressInUse } from "./complimentary-identity.mjs";
import { runSerializableTransaction } from "../transaction-retry.mjs";
import { authorizeFreeMerchantSetup } from "./free-merchant-setup-contracts.mjs";
import { PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { projectRewardsMerchantParticipation, rewardMerchantParticipationSelect } from "./merchant-authority.mjs";
import { resolveRewardsEntitlements } from "./entitlements.mjs";
import { readShopperAuthPolicy } from "./shopper-auth-contracts.mjs";
import { hashShopperInvitationToken } from "./shopper-auth-service.mjs";
import { pilotPreviewOrganisationIds } from "./pilot-preview-policy.mjs";
import { rewardsAccessDeadlineMs } from "./feature-policy.mjs";
import { complimentaryQuery, complimentaryChange, complimentarySnapshotSchema, complimentaryDenied } from "./complimentary-contracts.mjs";
import { COMPLIMENTARY_START_MS as START, COMPLIMENTARY_END_MS as END, COMPLIMENTARY_SLOTS as COUNT } from "./complimentary-term.mjs";

class Declined extends Error {}
function decline(code) { throw new Declined(code); }
const active = (shop, now) => resolveRewardsEntitlements({
  organisationId: shop.organisationId, participation: shop.participation, subscription: null,
  program: shop.program, action: "READ", now
}).allowed === true;

// These are ordinary launch members. A temporary pilot window must never
// issue them invitations, and no new registration route is opened.
function invitationsOpen(env, now) {
  return now.getTime() >= START && now.getTime() < END && readShopperAuthPolicy(env).enabled &&
    pilotPreviewOrganisationIds(env) === null && rewardsAccessDeadlineMs(env) === Infinity &&
    typeof env.SESSION_SECRET === "string" && env.SESSION_SECRET.length >= 32;
}

async function shopState(tx, organisationId, writing) {
  if (writing) {
    // Let concurrent voucher inserts acquire their foreign-key reference lock.
    await tx.$queryRaw`SELECT "id" FROM "Organisation" WHERE "id" = ${organisationId} FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "RewardProgram" WHERE "organisationId" = ${organisationId} FOR SHARE`;
    await tx.$queryRaw`SELECT "id" FROM "RewardMerchantParticipation" WHERE "organisationId" = ${organisationId} FOR SHARE`;
  }
  const shop = await tx.rewardMerchantParticipation.findUnique({ where: { organisationId },
    select: { ...rewardMerchantParticipationSelect, organisation: { select: { name: true,
      rewardProgram: { select: { id: true, organisationId: true, status: true } } } } } });
  if (!shop || shop.organisationId !== organisationId || shop.status === "PENDING") decline("NOT_ENTITLED");
  const { organisation, ...record } = shop;
  const participation = projectRewardsMerchantParticipation(record);
  if (!participation) decline("NOT_ENTITLED");
  return { organisationId, name: organisation.name, program: organisation.rewardProgram, participation };
}

const grantSelect = {
  id: true, slot: true, participationId: true, shopperId: true, membershipId: true, revokedAt: true,
  shopper: { select: { status: true, authVersion: true,
    setup: { select: { organisationId: true, emailCanonical: true } },
    invitation: { select: { acceptedAt: true, revokedAt: true, expiresAt: true, emailCanonical: true, tokenHash: true } } } }
};
async function grantsFor(tx, shop) {
  const grants = await tx.rewardComplimentaryMembership.findMany({ where: { organisationId: shop.organisationId },
    select: grantSelect, orderBy: { slot: "asc" }, take: COUNT + 1 });
  if (grants.length > COUNT || grants.some(g => g.participationId !== shop.participation.id ||
      g.shopper.setup?.organisationId !== shop.organisationId ||
      g.shopper.invitation && g.shopper.invitation.emailCanonical !== g.shopper.setup.emailCanonical)) decline("UNAVAILABLE");
  return grants;
}

function statusOf(grant, now) {
  if (grant.revokedAt) return "revoked";
  if (now.getTime() >= END) return "expired";
  if (now.getTime() < START) return "scheduled";
  const invite = grant.shopper.invitation;
  if (invite?.acceptedAt) return "accepted";
  return invite && !invite.revokedAt && now < invite.expiresAt ? "invited" : "assigned";
}

// Reissue updates the same row. A separate opaque revision changes even for
// two writes in the same millisecond, without returning the stored token hash.
function invitationId(grant) {
  const invite = grant.shopper.invitation;
  return invite ? createHash("sha256").update("complimentary-revision:" + invite.tokenHash).digest("base64url") : null;
}

function snapshot(shop, grants, now, env, invitation) {
  const participating = active(shop, now);
  const slots = Array.from({ length: COUNT }, (_, index) => {
    const slot = index + 1, grant = grants.find(g => g.slot === slot);
    return grant ? { slot, status: statusOf(grant, now), grantId: grant.id, email: grant.shopper.setup.emailCanonical,
      invitationId: invitationId(grant) }
      : { slot, status: "empty", grantId: null, email: null, invitationId: null };
  });
  return complimentarySnapshotSchema.parse({
    ok: true, organisationId: shop.organisationId, shopName: shop.name,
    startsAt: new Date(START).toISOString(), expiresAt: new Date(END).toISOString(),
    canAssign: participating && grants.length < COUNT && now.getTime() < END,
    canInvite: participating && invitationsOpen(env, now), slots, ...(invitation ? { invitation } : {})
  });
}

async function checkAddress(tx, email, now, exceptShopperId) {
  const insensitive = { equals: email, mode: "insensitive" };
  const filter = { emailCanonical: insensitive, ...(exceptShopperId ? { shopperId: { not: exceptShopperId } } : {}) };
  const [user, credential, invited, prepared] = await Promise.all([
    complimentaryAddressInUse(tx, email, now),
    tx.rewardShopperCredential.findFirst({ where: { emailCanonical: insensitive }, select: { shopperId: true } }),
    tx.rewardShopperInvitation.findFirst({ where: filter, select: { shopperId: true } }),
    tx.rewardShopperSetup.findFirst({ where: filter, select: { shopperId: true } })
  ]);
  if (user || credential || invited || prepared) decline("EMAIL_EXISTS");
}

// Email reservations share the existing unique shopper setup namespace.
// No existing account is ever adopted, upgraded, or given a second term.
async function assign(tx, shop, input, userId, now) {
  await checkAddress(tx, input.email, now);
  const { id: shopperId } = await tx.rewardShopper.create({ data: { status: "DISABLED", createdAt: now }, select: { id: true } });
  const origin = { organisationId: shop.organisationId, shopperId, createdByUserId: userId, createdAt: now };
  await tx.rewardShopperSetup.create({ data: { ...origin, emailCanonical: input.email } });
  const membership = await tx.rewardShopperMembership.create({ data: { shopperId, source: "COMPLIMENTARY",
    status: "ACTIVE", startsAt: new Date(START), expiresAt: new Date(END), createdAt: now }, select: { id: true } });
  return tx.rewardComplimentaryMembership.create({ data: { ...origin, slot: input.slot,
    membershipId: membership.id, participationId: shop.participation.id }, select: { id: true } });
}

async function issue(tx, grant, now, secret) {
  const { shopperId, shopper } = grant;
  if (shopper.status !== "DISABLED" || shopper.invitation?.acceptedAt ||
      await tx.rewardShopperCredential.findUnique({ where: { shopperId }, select: { shopperId: true } })) decline("INVITATION_UNAVAILABLE");
  const emailCanonical = shopper.setup.emailCanonical;
  await checkAddress(tx, emailCanonical, now, shopperId);
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Math.min(now.getTime() + 30 * 60_000, END));
  const values = { tokenHash: hashShopperInvitationToken(token, secret), authVersion: shopper.authVersion,
    createdAt: now, expiresAt, revokedAt: null };
  await tx.rewardShopperInvitation.upsert({ where: { shopperId },
    create: { shopperId, emailCanonical, ...values }, update: values });
  return { token, expiresAt: expiresAt.toISOString(), slot: grant.slot };
}

async function revoke(tx, grant, userId, now) {
  const { shopperId } = grant;
  await tx.rewardComplimentaryMembership.update({ where: { id: grant.id },
    data: { revokedAt: now, revokedByUserId: userId } });
  await tx.rewardShopperMembership.update({ where: { id: grant.membershipId, shopperId, source: "COMPLIMENTARY", revokedAt: null },
    data: { status: "DISABLED", revokedAt: now, version: { increment: 1 } } });
  await tx.rewardShopperInvitation.updateMany({ where: { shopperId, acceptedAt: null, revokedAt: null }, data: { revokedAt: now } });
  await tx.rewardShopperSession.updateMany({ where: { shopperId, revokedAt: null }, data: { revokedAt: now } });
  await tx.rewardShopper.update({ where: { id: shopperId }, data: { status: "DISABLED", authVersion: { increment: 1 } } });
}

async function lockAdmin(tx, access) {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${access.userId} FOR SHARE`;
  await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${access.sessionId} AND "userId" = ${access.userId} FOR SHARE`;
  await tx.$queryRaw`SELECT "userId" FROM "PrivatePreviewAccess" WHERE "userId" = ${access.userId} FOR SHARE`;
  await tx.$queryRaw`SELECT p."id" FROM "EnterpriseSecurityPolicy" p JOIN "Session" s ON s."activeOrganisationId" = p."organisationId" WHERE s."id" = ${access.sessionId} FOR SHARE OF p`;
}

async function lockRecipient(tx, grant) {
  // Same order as acceptance, sign-in and checkout. A stale snapshot after
  // waiting on an updated row is retried in a fresh Serializable transaction.
  await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${grant.shopperId} FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "RewardShopperMembership" WHERE "id" = ${grant.membershipId} FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "RewardComplimentaryMembership" WHERE "id" = ${grant.id} FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "RewardShopperInvitation" WHERE "shopperId" = ${grant.shopperId} FOR UPDATE`;
}

export function createComplimentaryService({ db, env = {}, loadSession, clock = () => new Date() }) {
  function time(earliest) {
    const now = clock();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || now < earliest) decline("UNAVAILABLE");
    return new Date(now);
  }
  async function recheck(tx, access, earliest) {
    const session = await tx.session.findUnique({ where: { id: access.sessionId }, select: PILOT_PREPARATION_SESSION_SELECT });
    const now = time(earliest);
    const fresh = authorizeFreeMerchantSetup(session, now, env);
    if (!fresh.ok) decline(fresh.code);
    if (fresh.sessionId !== access.sessionId || fresh.userId !== access.userId ||
        session.authMethod !== access.authMethod || session.user.privatePreviewAccess === undefined) decline("FORBIDDEN");
    return now;
  }
  async function run(input, writing) {
    try {
      const session = await loadSession(), started = time();
      const access = authorizeFreeMerchantSetup(session, started, env);
      if (!access.ok) decline(access.code);
      const admin = { ...access, authMethod: session.authMethod };
      const parsed = (writing ? complimentaryChange : complimentaryQuery).safeParse(input);
      if (!parsed.success) decline("INVALID_REQUEST");
      const values = parsed.data;
      const { operation, organisationId, slot } = values;
      return await runSerializableTransaction(db, async tx => {
        if (writing) await lockAdmin(tx, admin);
        await recheck(tx, admin, started);
        const shop = await shopState(tx, organisationId, writing);
        let grants = await grantsFor(tx, shop), invitation;
        const now = time(started), secret = env.SESSION_SECRET;
        if (writing) {
          if (now.getTime() >= END) decline("CONFLICT");
          if (operation !== "revoke" && !active(shop, now)) decline("NOT_ENTITLED");
          let grant = grants.find(entry => entry.slot === slot);
          if (operation === "assign") {
            if (grant) decline("CONFLICT");
            grant = await assign(tx, shop, values, admin.userId, now);
          } else {
            if (!grant || grant.id !== values.grantId || grant.revokedAt) decline("CONFLICT");
            await lockRecipient(tx, grant);
            if (operation === "invite") {
              if (!invitationsOpen(env, now)) decline("FEATURE_DISABLED");
              if (values.expectedInvitationId !== invitationId(grant)) decline("CONFLICT");
              invitation = await issue(tx, grant, now, secret);
            } else {
              await revoke(tx, grant, admin.userId, now);
            }
          }
          await tx.auditLog.create({ data: {
            organisationId, actorUserId: admin.userId, entityType: "RewardComplimentaryMembership", entityId: grant.id,
            action: { assign: "REWARDS_COMPLIMENTARY_ASSIGNED", invite: "REWARDS_COMPLIMENTARY_INVITED",
              revoke: "REWARDS_COMPLIMENTARY_REVOKED" }[operation], details: { slot }, createdAt: now
          } });
          grants = await grantsFor(tx, shop);
        }
        const finished = await recheck(tx, admin, now);
        if (writing && finished.getTime() >= END) decline("CONFLICT");
        if (writing && operation !== "revoke" && !active(shop, finished)) decline("NOT_ENTITLED");
        if (invitation && (!invitationsOpen(env, finished) || secret !== env.SESSION_SECRET ||
            new Date(invitation.expiresAt) <= finished)) decline("FEATURE_DISABLED");
        return snapshot(shop, grants, finished, env, invitation);
      });
    } catch (error) {
      return complimentaryDenied(error instanceof Declined ? error.message :
        ["P2002", "P2025", "P2034"].includes(error?.code) ? "CONFLICT" : "UNAVAILABLE");
    }
  }
  return Object.freeze({ snapshot: input => run(input, false), change: input => run(input, true) });
}
