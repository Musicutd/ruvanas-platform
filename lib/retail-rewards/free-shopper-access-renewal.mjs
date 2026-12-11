import { createHash } from "node:crypto";
import { rewardIdSchema } from "./contracts.mjs";
import { canonicalEmailSchema } from "./shopper-auth-contracts.mjs";
import { rewardMerchantParticipationSchema } from "./merchant-authority.mjs";
import { resolveRewardsEntitlements } from "./entitlements.mjs";

export const FREE_SHOPPER_RENEWAL_MAX_MS = 2 * 60 * 60 * 1000;
const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const id = value => rewardIdSchema.safeParse(value).success;
const version = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
const digest = /^[a-f0-9]{64}$/;
const passwordHash = /^\$2[ab]\$12\$[./A-Za-z0-9]{53}$/;
const exactIso = value => typeof value === "string" && finite(new Date(value)) && new Date(value).toISOString() === value;
function canonical(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const hash = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const identitySelect = { shopperId: true, organisationId: true, createdByUserId: true, createdAt: true };
const paymentModels = ["rewardShopperStripeCustomerBinding", "rewardShopperStripeCheckoutAttempt",
  "rewardShopperStripeMembership", "rewardShopperBillingBinding", "rewardShopperPaymentEvent"];

/** Membership-only transaction helper. Its authenticated closed-policy adapter
 * owns Serializable retries and locks organisation -> programme -> participation
 * -> administrator before calling this helper. It must recheck the administrator,
 * policy and merchant authority immediately before commit. No legacy grant is
 * projected, created or extended, and no operational endpoint is opened here. */
export function createFreeShopperAccessRenewal({ db, env, abort, organisationState, nowAt, requirePolicy }) {
  function policy(organisationId) {
    if (typeof requirePolicy !== "function") abort("UNAVAILABLE");
    requirePolicy(env, organisationId, abort);
  }
  function deadline(input, now, participation) {
    if (!finite(now) || !exactIso(input.expiresAt)) abort("INVALID_REQUEST");
    const expiresAt = new Date(input.expiresAt);
    if (expiresAt <= now || expiresAt - now > FREE_SHOPPER_RENEWAL_MAX_MS ||
        (participation?.expiresAt !== null && participation?.expiresAt !== undefined && expiresAt > participation.expiresAt)) abort("INVALID_REQUEST");
    return expiresAt;
  }
  function entitled(state, organisationId, now) {
    const participation = rewardMerchantParticipationSchema.safeParse(state?.participation);
    const program = state?.program;
    if (!participation.success || participation.data.organisationId !== organisationId || !program ||
        !resolveRewardsEntitlements({ organisationId, subscription: null, participation: participation.data,
          program: { id: program.id, organisationId: program.organisationId, status: program.status }, action: "READ", now }).allowed) abort("NOT_ENTITLED");
    return participation.data;
  }
  async function liveAuthority(client, shopperId, now) {
    const counts = await Promise.all([
      client.rewardShopperSession.count({ where: { shopperId, revokedAt: null, expiresAt: { gt: now } } }),
      client.rewardClaim.count({ where: { shopperId, expiresAt: { gt: now }, redemption: null } })
    ]);
    return counts.every(count => count === 0);
  }
  async function committedVeto(read) {
    // The parent FOR UPDATE blocks later FK inserts. A root-client veto also
    // catches rows committed before that lock while this transaction was still
    // using an earlier Serializable snapshot. This is never a grant.
    let timer;
    try {
      return await Promise.race([read(),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 2000); })]);
    } catch { return false; } finally { clearTimeout(timer); }
  }
  async function noCommittedPaymentAuthority(shopperId) {
    return committedVeto(async () => {
      const counts = await Promise.all(paymentModels.map(model => db[model].count({ where: { shopperId } })));
      return counts.every(count => count === 0);
    });
  }
  async function lockShopper(tx, organisationId, shopperId, now) {
    const shoppers = await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${shopperId} FOR UPDATE`;
    const memberships = await tx.$queryRaw`SELECT "id" FROM "RewardShopperMembership" WHERE "shopperId" = ${shopperId} FOR UPDATE`;
    const invitations = await tx.$queryRaw`SELECT "id" FROM "RewardShopperInvitation" WHERE "shopperId" = ${shopperId} FOR SHARE`;
    const credentials = await tx.$queryRaw`SELECT "shopperId" FROM "RewardShopperCredential" WHERE "shopperId" = ${shopperId} FOR SHARE`;
    if (!Array.isArray(shoppers) || shoppers.length !== 1 || shoppers[0].id !== shopperId ||
        !Array.isArray(memberships) || memberships.length !== 1 || !Array.isArray(invitations) || invitations.length !== 1 ||
        !Array.isArray(credentials) || credentials.length !== 1 || credentials[0].shopperId !== shopperId) abort("INVITATION_UNAVAILABLE");
    const setups = await tx.$queryRaw`SELECT "shopperId" FROM "RewardShopperSetup"
      WHERE "shopperId" = ${shopperId} AND "organisationId" = ${organisationId} FOR SHARE`;
    const enrollments = await tx.$queryRaw`SELECT "shopperId" FROM "RewardPilotShopperEnrollment"
      WHERE "shopperId" = ${shopperId} AND "organisationId" = ${organisationId} FOR SHARE`;
    if (setups.length !== 1 || setups[0].shopperId !== shopperId || enrollments.length !== 1 || enrollments[0].shopperId !== shopperId) abort("INVITATION_UNAVAILABLE");
    await tx.$queryRaw`SELECT "id" FROM "AuditLog" WHERE "organisationId" = ${organisationId} AND "entityId" = ${shopperId}
      AND "entityType" = 'RewardShopper' AND "action" = 'DORMANT_SHOPPER_PREPARED' FOR SHARE`;
    // Lock bounded, potentially revivable sessions after identity/credential,
    // matching ordinary shopper authentication. Expired history is untouched.
    const sessions = await tx.$queryRaw`SELECT "id" FROM "RewardShopperSession" WHERE "shopperId" = ${shopperId}
      AND "revokedAt" IS NULL AND "expiresAt" > ${now} ORDER BY "id" LIMIT 1001 FOR SHARE`;
    if (!Array.isArray(sessions) || sessions.length > 1000) abort("REVIEW_TOO_LARGE");
    return { membershipId: memberships[0].id, invitationId: invitations[0].id };
  }
  async function snapshot(tx, organisationId, shopperId, now, lock = false) {
    if (!id(organisationId) || !id(shopperId) || !finite(now)) abort("INVALID_REQUEST");
    policy(organisationId);
    const locked = lock ? await lockShopper(tx, organisationId, shopperId, now) : null;
    const state = await organisationState(tx, organisationId, { allowFree: true });
    const participation = entitled(state, organisationId, now);
    const [setup, enrollment, shopper, membership, invitation, credential, program] = await Promise.all([
      tx.rewardShopperSetup.findUnique({ where: { shopperId }, select: { ...identitySelect, emailCanonical: true } }),
      tx.rewardPilotShopperEnrollment.findUnique({ where: { shopperId }, select: identitySelect }),
      tx.rewardShopper.findUnique({ where: { id: shopperId }, select: { id: true, displayName: true, status: true, authVersion: true, updatedAt: true } }),
      tx.rewardShopperMembership.findUnique({ where: { shopperId }, select: { id: true, shopperId: true, status: true, source: true,
        startsAt: true, expiresAt: true, revokedAt: true, version: true, updatedAt: true } }),
      tx.rewardShopperInvitation.findUnique({ where: { shopperId } }),
      tx.rewardShopperCredential.findUnique({ where: { shopperId }, select: {
        shopperId: true, emailCanonical: true, passwordHash: true, createdAt: true, updatedAt: true } }),
      tx.rewardProgram.findUnique({ where: { organisationId }, select: {
        id: true, organisationId: true, status: true, timezone: true, networkOptIn: true, updatedAt: true } })
    ]);
    const email = canonicalEmailSchema.safeParse(setup?.emailCanonical);
    if (!setup || setup.shopperId !== shopperId || setup.organisationId !== organisationId || !id(setup.createdByUserId) ||
        !finite(setup.createdAt) || setup.createdAt > now || !email.success || email.data !== setup.emailCanonical ||
        !enrollment || enrollment.shopperId !== shopperId || enrollment.organisationId !== organisationId || !id(enrollment.createdByUserId) ||
        !finite(enrollment.createdAt) || enrollment.createdAt < setup.createdAt || enrollment.createdAt > now ||
        !shopper || shopper.id !== shopperId || shopper.status !== "ACTIVE" || !version(shopper.authVersion) ||
        !finite(shopper.updatedAt) || shopper.updatedAt > now || typeof shopper.displayName !== "string" ||
        !shopper.displayName.trim() || shopper.displayName.length > 80 || !shopper.displayName.isWellFormed() || /[\u0000-\u001f\u007f]/u.test(shopper.displayName) ||
        !membership || !id(membership.id) || membership.shopperId !== shopperId || membership.status !== "ACTIVE" ||
        membership.source !== "MANUAL_INTERNAL" || membership.revokedAt !== null || !finite(membership.startsAt) ||
        !finite(membership.expiresAt) || membership.startsAt >= membership.expiresAt || membership.startsAt > now ||
        !version(membership.version) || !finite(membership.updatedAt) || membership.updatedAt > now ||
        !invitation || !id(invitation.id) || invitation.shopperId !== shopperId || invitation.emailCanonical !== email.data ||
        invitation.authVersion !== shopper.authVersion || invitation.revokedAt !== null || !digest.test(invitation.tokenHash) ||
        !finite(invitation.createdAt) || invitation.createdAt < enrollment.createdAt || invitation.createdAt > now ||
        !finite(invitation.expiresAt) || invitation.expiresAt <= invitation.createdAt || invitation.expiresAt - invitation.createdAt > 86400000 ||
        !finite(invitation.acceptedAt) || invitation.acceptedAt < invitation.createdAt || invitation.acceptedAt >= invitation.expiresAt || invitation.acceptedAt > now ||
        !credential || credential.shopperId !== shopperId || credential.emailCanonical !== email.data || !passwordHash.test(credential.passwordHash) ||
        !finite(credential.createdAt) || !finite(credential.updatedAt) || credential.createdAt > credential.updatedAt || credential.updatedAt > now ||
        !program || program.id !== state.program.id || program.organisationId !== organisationId || program.status !== "ACTIVE" ||
        typeof program.networkOptIn !== "boolean" || !finite(program.updatedAt) || program.updatedAt > now ||
        (locked && (locked.membershipId !== membership.id || locked.invitationId !== invitation.id))) abort("INVITATION_UNAVAILABLE");
    try { new Intl.DateTimeFormat("en", { timeZone: program.timezone }).format(now); } catch { abort("INVITATION_UNAVAILABLE"); }
    const insensitiveEmail = { equals: email.data, mode: "insensitive" };
    const [users, credentials, invitations, setups, provenance, invited, unpaid, noLiveAuthority, ...payments] = await Promise.all([
      tx.user.findMany({ where: { email: insensitiveEmail }, select: { id: true }, take: 2 }),
      tx.rewardShopperCredential.findMany({ where: { emailCanonical: insensitiveEmail }, select: { shopperId: true }, take: 2 }),
      tx.rewardShopperInvitation.findMany({ where: { emailCanonical: insensitiveEmail }, select: { id: true, shopperId: true }, take: 2 }),
      tx.rewardShopperSetup.findMany({ where: { emailCanonical: insensitiveEmail }, select: { shopperId: true }, take: 2 }),
      tx.auditLog.findMany({ where: { organisationId, action: "DORMANT_SHOPPER_PREPARED", entityType: "RewardShopper", entityId: shopperId },
        select: { id: true, actorUserId: true, createdAt: true, details: true }, take: 2 }),
      tx.rewardPilotAuditEvent.findMany({ where: { organisationId, action: "SHOPPER_INVITED", targetType: "SHOPPER", targetId: shopperId },
        select: { id: true, actorUserId: true, createdAt: true, metadataJson: true }, take: 2 }),
      tx.auditLog.count({ where: { entityType: "RewardShopper", entityId: shopperId,
        action: { in: ["STRIPE_UNPAID_SHOPPER_PREPARED", "STRIPE_UNPAID_INVITATION_ISSUED"] } } }),
      liveAuthority(tx, shopperId, now),
      ...paymentModels.map(model => tx[model].count({ where: { shopperId } }))
    ]);
    if (users.length || credentials.length !== 1 || credentials[0].shopperId !== shopperId ||
        invitations.length !== 1 || invitations[0].id !== invitation.id || invitations[0].shopperId !== shopperId ||
        setups.length !== 1 || setups[0].shopperId !== shopperId || provenance.length !== 1 || !id(provenance[0].id) ||
        provenance[0].actorUserId !== setup.createdByUserId || !finite(provenance[0].createdAt) || provenance[0].createdAt > now ||
        provenance[0].details?.shopperId !== shopperId || provenance[0].details.status !== "DISABLED" || provenance[0].details.accessGranted !== false ||
        invited.length !== 1 || !id(invited[0].id) || invited[0].actorUserId !== enrollment.createdByUserId ||
        !finite(invited[0].createdAt) || invited[0].createdAt.getTime() !== enrollment.createdAt.getTime() ||
        invited[0].metadataJson?.status !== "INVITED" || !exactIso(invited[0].metadataJson.expiresAt) ||
        new Date(invited[0].metadataJson.expiresAt) <= invited[0].createdAt || unpaid !== 0 || payments.some(count => count !== 0)) abort("INVITATION_UNAVAILABLE");
    // History and newly created sessions/claims are deliberately excluded: an
    // identical successful request remains retryable after ordinary sign-in.
    const scope = { organisationId, participation, program, setup, enrollment, shopper, invitation,
      provenance, invited, credential: { ...credential, passwordHash: hash(credential.passwordHash) } };
    const { expiresAt: _expiresAt, version: _version, updatedAt: _updatedAt, ...membershipIdentity } = membership;
    const fingerprint = hash({ ...scope, membership });
    const unchangedState = hash({ ...scope, membership: membershipIdentity });
    return { participation, program, setup, shopper, membership, invitation, fingerprint, unchangedState, noLiveAuthority };
  }
  function expired(value, now) {
    if (value.membership.expiresAt > now) abort("CONFLICT");
    if (!value.noLiveAuthority) abort("INVITATION_UNAVAILABLE");
  }
  function result(value, input) {
    return { ok: true, shopperId: input.shopperId, programId: value.program.id,
      participationId: value.participation.id, participationVersion: value.participation.version,
      membershipId: value.membership.id, membershipVersion: value.membership.version, expiresAt: input.expiresAt, requestId: input.requestId };
  }
  return Object.freeze({
    async review(tx, input, now) {
      deadline(input, now);
      const value = await snapshot(tx, input.organisationId, input.shopperId, now);
      deadline(input, now, value.participation); expired(value, now);
      if (value.membership.version >= 2147483647) abort("CONFLICT");
      return { ok: true, organisationId: input.organisationId, shopperId: input.shopperId, email: value.setup.emailCanonical,
        displayName: value.shopper.displayName, programId: value.program.id,
        participation: { id: value.participation.id, version: value.participation.version, expiresAt: value.participation.expiresAt?.toISOString() ?? null },
        membership: { id: value.membership.id, expiresAt: value.membership.expiresAt.toISOString(), version: value.membership.version },
        invitation: { id: value.invitation.id, status: "ACCEPTED" }, expiresAt: input.expiresAt,
        expectedState: hash({ state: value.fingerprint, expiresAt: input.expiresAt }), checkedAt: now.toISOString() };
    },
    async renew(tx, input, identity, now) {
      const expiresAt = deadline(input, now);
      if (!id(identity?.userId) || input.confirm !== true || !digest.test(input.expectedState) ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.requestId)) abort("INVALID_REQUEST");
      let value = await snapshot(tx, input.organisationId, input.shopperId, now, true);
      deadline(input, now, value.participation);
      // Payment bindings committed while waiting for the shopper lock must veto
      // both a new renewal and a replay. Normal post-renewal sessions/claims may
      // still replay the same successful request without another extension.
      if (!await noCommittedPaymentAuthority(input.shopperId)) abort("INVITATION_UNAVAILABLE");
      const requestHash = hash(input);
      const attempts = await tx.rewardPilotAuditEvent.findMany({ where: { organisationId: input.organisationId,
        action: "FREE_SHOPPER_ACCESS_RENEWED", requestId: input.requestId }, take: 2 });
      if (attempts.length) {
        const previous = attempts[0], metadata = previous.metadataJson;
        if (attempts.length !== 1 || previous.actorUserId !== identity.userId || previous.targetType !== "SHOPPER" ||
            previous.targetId !== input.shopperId || metadata?.requestHash !== requestHash || metadata.afterStateHash !== value.fingerprint ||
            metadata.status !== "RENEWED" || metadata.shopperId !== input.shopperId || metadata.membershipId !== value.membership.id ||
            metadata.membershipVersion !== value.membership.version || metadata.participationId !== value.participation.id ||
            metadata.participationVersion !== value.participation.version || metadata.expiresAt !== input.expiresAt ||
            value.membership.expiresAt.toISOString() !== input.expiresAt) abort("CONFLICT");
        return result(value, input);
      }
      expired(value, now);
      if (value.membership.version >= 2147483647 || hash({ state: value.fingerprint, expiresAt: input.expiresAt }) !== input.expectedState) abort("CONFLICT");
      if (!await committedVeto(() => liveAuthority(db, input.shopperId, now))) abort("INVITATION_UNAVAILABLE");
      const previousMembershipExpiry = value.membership.expiresAt.toISOString(), previousVersion = value.membership.version,
        unchangedState = value.unchangedState;
      await tx.rewardShopperMembership.update({ where: { id: value.membership.id },
        data: { expiresAt, version: value.membership.version + 1 } });
      const checked = nowAt(now);
      deadline(input, checked, value.participation);
      value = await snapshot(tx, input.organisationId, input.shopperId, checked);
      deadline(input, checked, value.participation);
      if (value.unchangedState !== unchangedState || value.membership.version !== previousVersion + 1 ||
          value.membership.expiresAt.toISOString() !== input.expiresAt) abort("CONFLICT");
      await tx.rewardPilotAuditEvent.create({ data: { organisationId: input.organisationId, actorUserId: identity.userId,
        action: "FREE_SHOPPER_ACCESS_RENEWED", targetType: "SHOPPER", targetId: input.shopperId, requestId: input.requestId,
        metadataJson: { status: "RENEWED", shopperId: input.shopperId, membershipId: value.membership.id,
          participationId: value.participation.id, participationVersion: value.participation.version, membershipVersion: value.membership.version,
          previousMembershipExpiry, expiresAt: input.expiresAt, requestHash, afterStateHash: value.fingerprint }, createdAt: checked } });
      return result(value, input);
    }
  });
}
