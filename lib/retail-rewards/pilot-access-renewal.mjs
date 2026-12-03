import { createHash } from "node:crypto";
import { rewardIdSchema, rewardStaffGrantSchema } from "./contracts.mjs";
import { canonicalEmailSchema, readShopperAuthPolicy } from "./shopper-auth-contracts.mjs";
import { readPilotPreviewPolicy } from "./pilot-preview-policy.mjs";
import { resolveRewardsEntitlements } from "./entitlements.mjs";
import { hasPreparedUnpaidShopperProvenance } from "./unpaid-shopper-provenance.mjs";

export const PILOT_RENEWAL_MAX_MS = 2 * 60 * 60 * 1000;
const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const id = value => rewardIdSchema.safeParse(value).success;
const version = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
const credentialHash = /^\$2[ab]\$12\$[./A-Za-z0-9]{53}$/;
const hash = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
function canonical(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
export function requireRenewalPolicy(env, organisationId, abort) {
  const preview = readPilotPreviewPolicy(env);
  if (!readShopperAuthPolicy(env).enabled || !preview.enabled) abort("FEATURE_DISABLED");
  if (!preview.organisationIds.includes(organisationId)) abort("FORBIDDEN");
}

/** Exact existing-record renewal only. No identity, token, credential, quota,
 * programme, plan, audio or device is created or reset here. */
export function createPilotAccessRenewal({ db, env, abort, organisationState, nowAt }) {
  const collateralModels = ["rewardShopperMembership", "rewardShopperCredential", "rewardShopperSession", "rewardClaim", "rewardRedemption", "rewardShopperStripeCheckoutAttempt"];
  async function collateralAbsent(client, shopperId) {
    const counts = await Promise.all(collateralModels.map(model => client[model].count({ where: { shopperId } })));
    return counts.every(count => count === 0);
  }
  async function committedCollateralAbsent(shopperId) {
    let timer;
    try {
      return await Promise.race([collateralAbsent(db, shopperId), new Promise(resolve => { timer = setTimeout(() => resolve(false), 2000); })]);
    } catch { return false; } finally { clearTimeout(timer); }
  }
  async function unpaidCollateral(tx, organisationId, targetShopperId, enrollments, now, lock) {
    if (!Array.isArray(enrollments) || enrollments.length > 100 ||
        new Set(enrollments.map(row => row.shopperId)).size !== enrollments.length ||
        enrollments.some(row => row.organisationId !== organisationId) ||
        enrollments.filter(row => row.shopperId === targetShopperId).length !== 1) abort("INVITATION_UNAVAILABLE");
    const origins = await tx.auditLog.findMany({ where: { organisationId, action: "STRIPE_UNPAID_SHOPPER_PREPARED", entityType: "RewardShopper" },
      select: { entityId: true }, take: 101 });
    if (!Array.isArray(origins) || origins.length > 100 || origins.some(row => !id(row.entityId)) ||
        new Set(origins.map(row => row.entityId)).size !== origins.length) abort("INVITATION_UNAVAILABLE");
    if (origins.length) {
      const actualOrigins = await tx.rewardPilotShopperEnrollment.findMany({ where: { shopperId: { in: origins.map(row => row.entityId) } },
        select: { shopperId: true, organisationId: true }, take: 101 });
      if (!Array.isArray(actualOrigins) || actualOrigins.length > 100 || actualOrigins.some(row => row.organisationId !== organisationId ||
          !enrollments.some(enrollment => enrollment.shopperId === row.shopperId))) abort("INVITATION_UNAVAILABLE");
    }
    const collateral = [];
    for (const enrollment of enrollments.filter(row => row.shopperId !== targetShopperId).sort((a, b) => a.shopperId.localeCompare(b.shopperId))) {
      const shopperId = enrollment.shopperId;
      if (!id(shopperId) || !id(enrollment.createdByUserId) || !finite(enrollment.createdAt) || enrollment.createdAt > now) abort("INVITATION_UNAVAILABLE");
      if (lock) {
        const shoppers = await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${shopperId} FOR UPDATE`;
        if (shoppers.length !== 1 || shoppers[0].id !== shopperId) abort("INVITATION_UNAVAILABLE");
        await tx.$queryRaw`SELECT "shopperId" FROM "RewardShopperSetup" WHERE "shopperId" = ${shopperId} AND "organisationId" = ${organisationId} FOR SHARE`;
        await tx.$queryRaw`SELECT "shopperId" FROM "RewardPilotShopperEnrollment" WHERE "shopperId" = ${shopperId} AND "organisationId" = ${organisationId} FOR SHARE`;
        await tx.$queryRaw`SELECT "id" FROM "RewardShopperStripeCustomerBinding" WHERE "shopperId" = ${shopperId} FOR SHARE`;
        await tx.$queryRaw`SELECT "id" FROM "RewardShopperInvitation" WHERE "shopperId" = ${shopperId} FOR SHARE`;
        await tx.$queryRaw`SELECT "id" FROM "AuditLog" WHERE "organisationId" = ${organisationId} AND "entityId" = ${shopperId}
          AND "entityType" = 'RewardShopper' AND "action" IN ('DORMANT_SHOPPER_PREPARED', 'STRIPE_UNPAID_SHOPPER_PREPARED', 'STRIPE_UNPAID_INVITATION_ISSUED') FOR SHARE`;
        // FK parent lock excludes new inserts; root-client reads detect earlier
        // inserts committed while this Serializable snapshot waited for it.
        if (!await committedCollateralAbsent(shopperId)) abort("INVITATION_UNAVAILABLE");
      }
      if (!await hasPreparedUnpaidShopperProvenance(tx, organisationId, shopperId, now, abort) || !await collateralAbsent(tx, shopperId)) abort("INVITATION_UNAVAILABLE");
      const [shopper, setup, binding, invitation, issued] = await Promise.all([
        tx.rewardShopper.findUnique({ where: { id: shopperId }, select: { id: true, displayName: true, status: true, authVersion: true, updatedAt: true } }),
        tx.rewardShopperSetup.findUnique({ where: { shopperId } }),
        tx.rewardShopperStripeCustomerBinding.findUnique({ where: { shopperId } }),
        tx.rewardShopperInvitation.findUnique({ where: { shopperId } }),
        tx.auditLog.findMany({ where: { organisationId, action: "STRIPE_UNPAID_INVITATION_ISSUED", entityType: "RewardShopper", entityId: shopperId },
          select: { id: true, actorUserId: true, createdAt: true, details: true }, take: 2 })
      ]);
      if (!shopper || shopper.id !== shopperId || shopper.status !== "DISABLED" || shopper.authVersion !== 1 ||
          !finite(shopper.updatedAt) || !setup || setup.organisationId !== organisationId || setup.shopperId !== shopperId ||
          !binding || binding.shopperId !== shopperId || !invitation || invitation.shopperId !== shopperId ||
          invitation.emailCanonical !== setup.emailCanonical || invitation.authVersion !== 1 || invitation.acceptedAt !== null ||
          !finite(invitation.createdAt) || invitation.createdAt < enrollment.createdAt || invitation.createdAt > now ||
          !finite(invitation.expiresAt) || invitation.expiresAt <= invitation.createdAt || invitation.expiresAt - invitation.createdAt > 1800000 ||
          (invitation.revokedAt !== null && (!finite(invitation.revokedAt) || invitation.revokedAt < invitation.createdAt || invitation.revokedAt > now)) ||
          !/^[a-f0-9]{64}$/.test(invitation.tokenHash) || !Array.isArray(issued) || issued.length !== 1 ||
          issued[0].actorUserId !== enrollment.createdByUserId || !finite(issued[0].createdAt) || issued[0].createdAt.getTime() !== enrollment.createdAt.getTime() ||
          issued[0].details?.shopperId !== shopperId || issued[0].details.checkoutOnly !== true || issued[0].details.membershipGranted !== false) abort("INVITATION_UNAVAILABLE");
      collateral.push({ enrollment, shopper, setup, binding, invitation, issued });
    }
    return collateral;
  }
  async function snapshot(tx, organisationId, shopperId, now, lock = false) {
    requireRenewalPolicy(env, organisationId, abort);
    let credentialLocks, staffLocks;
    if (lock) {
      const rows = await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${shopperId} FOR UPDATE`;
      const members = await tx.$queryRaw`SELECT "id" FROM "RewardShopperMembership" WHERE "shopperId" = ${shopperId} FOR UPDATE`;
      const invites = await tx.$queryRaw`SELECT "id" FROM "RewardShopperInvitation" WHERE "shopperId" = ${shopperId} FOR UPDATE`;
      // The same shopper -> membership -> identity order as sign-in and
      // acceptance. Lock an existing credential without changing it.
      credentialLocks = await tx.$queryRaw`SELECT "shopperId" FROM "RewardShopperCredential" WHERE "shopperId" = ${shopperId} FOR SHARE`;
      if (rows.length !== 1 || rows[0].id !== shopperId || members.length !== 1 || invites.length !== 1) abort("INVITATION_UNAVAILABLE");
      // The caller already holds the programme lock shared with staff writes.
      // Exact row locks also force a Serializable retry if existing staff
      // authority changed while this transaction was waiting for that lock.
      staffLocks = await tx.$queryRaw`SELECT "id" FROM "RewardStaffGrant" WHERE "organisationId" = ${organisationId}
        ORDER BY "id" LIMIT 1001 FOR SHARE`;
      if (!Array.isArray(staffLocks) || staffLocks.length > 1000) abort("INVITATION_UNAVAILABLE");
    }
    const state = await organisationState(tx, organisationId);
    const [setup, enrollment, shopper, membership, invitation, grantRow, programRow, credential] = await Promise.all([
      tx.rewardShopperSetup.findUnique({ where: { shopperId } }),
      tx.rewardPilotShopperEnrollment.findUnique({ where: { shopperId } }),
      tx.rewardShopper.findUnique({ where: { id: shopperId } }),
      tx.rewardShopperMembership.findUnique({ where: { shopperId } }),
      tx.rewardShopperInvitation.findUnique({ where: { shopperId } }),
      tx.rewardEntitlementGrant.findUnique({ where: { organisationId } }),
      tx.rewardProgram.findUnique({ where: { organisationId } }),
      tx.rewardShopperCredential.findUnique({ where: { shopperId }, select: {
        shopperId: true, emailCanonical: true, passwordHash: true, createdAt: true, updatedAt: true } })
    ]);
    const { grant, program } = state;
    const email = canonicalEmailSchema.safeParse(setup?.emailCanonical);
    const accepted = shopper?.status === "ACTIVE";
    if (!setup || setup.shopperId !== shopperId || setup.organisationId !== organisationId || !id(setup.createdByUserId) ||
      !finite(setup.createdAt) || setup.createdAt > now || !email.success || email.data !== setup.emailCanonical ||
      !enrollment || enrollment.shopperId !== shopperId || enrollment.organisationId !== organisationId ||
      !id(enrollment.createdByUserId) || !finite(enrollment.createdAt) || enrollment.createdAt < setup.createdAt || enrollment.createdAt > now ||
      !shopper || shopper.id !== shopperId || !["DISABLED", "ACTIVE"].includes(shopper.status) || !version(shopper.authVersion) ||
      (!accepted && shopper.authVersion !== 1) || !finite(shopper.updatedAt) ||
      typeof shopper.displayName !== "string" || !shopper.displayName.trim() || shopper.displayName.length > 80 ||
      !shopper.displayName.isWellFormed() || /[\u0000-\u001f\u007f]/u.test(shopper.displayName) ||
      !membership || !id(membership.id) || membership.shopperId !== shopperId || membership.status !== "ACTIVE" ||
      membership.source !== "MANUAL_INTERNAL" || membership.revokedAt !== null || !finite(membership.startsAt) ||
      !finite(membership.expiresAt) || membership.startsAt >= membership.expiresAt || membership.startsAt > now || !finite(membership.updatedAt) ||
      !Number.isSafeInteger(membership.version) || membership.version < 1 || membership.version > 2147483647 ||
      !invitation || !id(invitation.id) || invitation.shopperId !== shopperId || invitation.emailCanonical !== email.data ||
      invitation.authVersion !== shopper.authVersion ||
      !finite(invitation.createdAt) || !finite(invitation.expiresAt) || invitation.createdAt >= invitation.expiresAt ||
      !/^[a-f0-9]{64}$/.test(invitation.tokenHash) ||
      !grant || !grantRow || grantRow.id !== grant.id || grant.status !== "TRIAL" || grant.source !== "MANUAL_INTERNAL" ||
      grant.revokedAt !== null || grant.startsAt > now || !finite(grantRow.updatedAt) || grantRow.limitsVersion !== 1 ||
      !program || !programRow || programRow.id !== program.id || program.status !== "ACTIVE" || program.networkOptIn !== true || !finite(programRow.updatedAt)) abort("INVITATION_UNAVAILABLE");
    if (accepted) {
      if (invitation.revokedAt !== null || !finite(invitation.acceptedAt) || invitation.acceptedAt < invitation.createdAt ||
        invitation.acceptedAt >= invitation.expiresAt || invitation.acceptedAt > now || !credential || credential.shopperId !== shopperId ||
        credential.emailCanonical !== email.data || !credentialHash.test(credential.passwordHash) ||
        !finite(credential.createdAt) || !finite(credential.updatedAt) || credential.createdAt > credential.updatedAt || credential.updatedAt > now ||
        (lock && (credentialLocks.length !== 1 || credentialLocks[0].shopperId !== shopperId))) abort("INVITATION_UNAVAILABLE");
    } else if (invitation.acceptedAt !== null || !finite(invitation.revokedAt) || invitation.revokedAt > now ||
      invitation.createdAt > invitation.revokedAt || credential || (lock && credentialLocks.length !== 0)) abort("INVITATION_UNAVAILABLE");
    // Extending a tenant grant must not silently revive a different pilot
    // shopper, staff authority or still-live offer outside this reviewed scope.
    const insensitiveEmail = { equals: email.data, mode: "insensitive" };
    const [users, credentials, invitations, setups, provenance, inviteAudit, enrollments, staff, liveOffers, liveSessions, liveClaims, ...counts] = await Promise.all([
      tx.user.findMany({ where: { email: insensitiveEmail }, select: { id: true }, take: 2 }),
      tx.rewardShopperCredential.findMany({ where: { emailCanonical: insensitiveEmail }, select: { shopperId: true }, take: 2 }),
      tx.rewardShopperInvitation.findMany({ where: { emailCanonical: insensitiveEmail }, select: { id: true, shopperId: true }, take: 2 }),
      tx.rewardShopperSetup.findMany({ where: { emailCanonical: insensitiveEmail }, select: { shopperId: true }, take: 2 }),
      tx.auditLog.findMany({ where: { organisationId, action: "DORMANT_SHOPPER_PREPARED", entityType: "RewardShopper", entityId: shopperId }, select: { actorUserId: true, details: true }, take: 2 }),
      tx.rewardPilotAuditEvent.findMany({ where: { organisationId, action: "SHOPPER_INVITED", targetType: "SHOPPER", targetId: shopperId }, select: { actorUserId: true, createdAt: true }, take: 2 }),
      tx.rewardPilotShopperEnrollment.findMany({ where: { organisationId }, select: { shopperId: true, organisationId: true, createdByUserId: true, createdAt: true }, take: 101 }),
      tx.rewardStaffGrant.findMany({ where: { organisationId }, orderBy: { id: "asc" }, take: 1001,
        select: { id: true, organisationId: true, organisationMemberId: true, scope: true, locationId: true,
          capabilities: true, startsAt: true, expiresAt: true, revokedAt: true, createdAt: true, updatedAt: true } }),
      tx.rewardOffer.count({ where: { organisationId, state: "PUBLISHED", publishedEndsAt: { gt: now } } }),
      tx.rewardShopperSession.count({ where: { shopperId, revokedAt: null, expiresAt: { gt: now } } }),
      tx.rewardClaim.count({ where: { shopperId, expiresAt: { gt: now }, redemption: null } }),
      ...["rewardShopperCredential", "rewardShopperSession", "rewardClaim", "rewardRedemption"].map(model => tx[model].count({ where: { shopperId } }))
    ]);
    if (users.length || (accepted ? credentials.length !== 1 || credentials[0].shopperId !== shopperId || counts[0] !== 1 : credentials.length !== 0) ||
      invitations.length !== 1 || invitations[0].id !== invitation.id || invitations[0].shopperId !== shopperId ||
      setups.length !== 1 || setups[0].shopperId !== shopperId || provenance.length !== 1 || provenance[0].actorUserId !== setup.createdByUserId ||
      provenance[0].details?.shopperId !== shopperId || provenance[0].details.status !== "DISABLED" || provenance[0].details.accessGranted !== false ||
      inviteAudit.length !== 1 || inviteAudit[0].actorUserId !== enrollment.createdByUserId || !finite(inviteAudit[0].createdAt) ||
      inviteAudit[0].createdAt.getTime() !== enrollment.createdAt.getTime() ||
      liveOffers !== 0 || (!accepted && counts.some(n => n !== 0))) abort("INVITATION_UNAVAILABLE");
    const collateral = await unpaidCollateral(tx, organisationId, shopperId, enrollments, now, lock);
    if (!Array.isArray(staff) || staff.length > 1000 || new Set(staff.map(row => row.id)).size !== staff.length) abort("INVITATION_UNAVAILABLE");
    for (const row of staff) {
      const { locationId, createdAt, updatedAt, ...authority } = row;
      const parsed = rewardStaffGrantSchema.safeParse({ ...authority, locationIds: locationId === null ? [] : [locationId] });
      if (!parsed.success || row.organisationId !== organisationId ||
        (row.scope === "ALL_LOCATIONS") !== (locationId === null) ||
        !finite(createdAt) || !finite(updatedAt) || createdAt > updatedAt ||
        (row.revokedAt !== null && row.revokedAt > now) ||
        (row.revokedAt === null && row.expiresAt > now)) abort("INVITATION_UNAVAILABLE");
    }
    // Closed staff history is evidence, not renewed authority. Preserve it
    // byte-for-byte and pin it to the review; never clear revocations, extend
    // staff expiry or infer safety from a member role/location being disabled.
    staff.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    if (lock && JSON.stringify(staff.map(row => row.id)) !== JSON.stringify(staffLocks.map(row => row.id).sort())) abort("INVITATION_UNAVAILABLE");
    // Bind the reviewed credential without putting its hash in any DTO or
    // audit field. Historical wallet/activity/session rows are not authority
    // and remain untouched; normal sign-in after a successful renewal must
    // not invalidate an otherwise identical idempotent retry.
    const fingerprint = hash({ organisationId, subscription: state.subscription, program: programRow, grant: grantRow,
      setup, enrollment, shopper, membership, invitation,
      ...(collateral.length ? { unpaidCollateral: collateral } : {}),
      // Preserve prior zero-staff fingerprints for already committed retries.
      ...(staff.length ? { staffGrants: staff } : {}),
      ...(accepted ? { credential: { ...credential, passwordHash: hash(credential.passwordHash) } } : {}) });
    return { state, setup, enrollment, shopper, membership, invitation, fingerprint, accepted, liveSessions, liveClaims };
  }
  function eligible(value, organisationId, now, expiresAt) {
    const projected = { ...value.state.grant, expiresAt };
    const program = value.state.program;
    if (!resolveRewardsEntitlements({ organisationId, subscription: value.state.subscription, grant: projected,
      program: { id: program.id, organisationId, status: program.status }, action: "READ", now }).allowed) abort("NOT_ENTITLED");
  }
  function expired(value, now) {
    if (value.state.grant.expiresAt > now || value.membership.expiresAt > now) abort("CONFLICT");
    // Never revive an old unexpired session or issued checkout claim. Normal
    // sessions and claims were capped by the previous membership expiry.
    if (value.accepted && (value.liveSessions !== 0 || value.liveClaims !== 0)) abort("INVITATION_UNAVAILABLE");
  }
  function result(value, input) {
    return { ok: true, shopperId: input.shopperId, programId: value.state.program.id, grantId: value.state.grant.id,
      membershipId: value.membership.id, expiresAt: input.expiresAt, membershipVersion: value.membership.version, requestId: input.requestId };
  }
  return Object.freeze({
    async review(tx, input, now) {
      const value = await snapshot(tx, input.organisationId, input.shopperId, now);
      expired(value, now); eligible(value, input.organisationId, now, new Date(+now + 1));
      return { ok: true, organisationId: input.organisationId, shopperId: input.shopperId, email: value.setup.emailCanonical,
        displayName: value.shopper.displayName, programId: value.state.program.id,
        grant: { id: value.state.grant.id, tier: value.state.grant.tier, expiresAt: value.state.grant.expiresAt.toISOString(), limits: value.state.grant.limits },
        membership: { id: value.membership.id, expiresAt: value.membership.expiresAt.toISOString(), version: value.membership.version },
        invitation: { id: value.invitation.id, status: value.accepted ? "ACCEPTED" : "REVOKED" }, expectedState: value.fingerprint, checkedAt: now.toISOString() };
    },
    async renew(tx, input, identity, now) {
      const expiresAt = new Date(input.expiresAt);
      if (expiresAt <= now || expiresAt - now > PILOT_RENEWAL_MAX_MS) abort("INVALID_REQUEST");
      let value = await snapshot(tx, input.organisationId, input.shopperId, now, true);
      const requestHash = hash(input);
      const attempts = await tx.rewardPilotAuditEvent.findMany({ where: { organisationId: input.organisationId,
        action: "PILOT_ACCESS_RENEWED", requestId: input.requestId }, take: 2 });
      if (attempts.length) {
        const previous = attempts[0];
        if (attempts.length !== 1 || previous.actorUserId !== identity.userId || previous.targetType !== "PROGRAM" ||
          previous.targetId !== value.state.program.id || previous.metadataJson?.requestHash !== requestHash ||
          previous.metadataJson.afterStateHash !== value.fingerprint || previous.metadataJson.expiresAt !== input.expiresAt ||
          value.state.grant.expiresAt.toISOString() !== input.expiresAt || value.membership.expiresAt.toISOString() !== input.expiresAt) abort("CONFLICT");
        eligible(value, input.organisationId, now, expiresAt);
        return result(value, input);
      }
      expired(value, now);
      if (value.membership.version >= 2147483647) abort("CONFLICT");
      if (value.fingerprint !== input.expectedState) abort("CONFLICT");
      eligible(value, input.organisationId, now, expiresAt);
      const previousGrantExpiry = value.state.grant.expiresAt.toISOString(), previousMembershipExpiry = value.membership.expiresAt.toISOString();
      await tx.rewardEntitlementGrant.update({ where: { id: value.state.grant.id }, data: { expiresAt } });
      await tx.rewardShopperMembership.update({ where: { id: value.membership.id }, data: { expiresAt, version: value.membership.version + 1 } });
      const checked = nowAt(now);
      if (expiresAt <= checked) abort("INVALID_REQUEST");
      value = await snapshot(tx, input.organisationId, input.shopperId, checked);
      eligible(value, input.organisationId, checked, expiresAt);
      await tx.rewardPilotAuditEvent.create({ data: { organisationId: input.organisationId, actorUserId: identity.userId,
        action: "PILOT_ACCESS_RENEWED", targetType: "PROGRAM", targetId: value.state.program.id, requestId: input.requestId,
        metadataJson: { status: "RENEWED", expiresAt: input.expiresAt, previousGrantExpiry, previousMembershipExpiry,
          requestHash, afterStateHash: value.fingerprint, shopperId: input.shopperId, grantId: value.state.grant.id,
          membershipId: value.membership.id, membershipVersion: value.membership.version }, createdAt: checked } });
      return result(value, input);
    }
  });
}
