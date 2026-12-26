import { randomBytes } from "node:crypto";
import { runSerializableTransaction } from "../transaction-retry.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { sameStripeCatalog } from "./shopper-stripe-plans.mjs";
import { PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { loadPreparedPilotScope, loadVerifiedShopperSetups } from "./prepared-pilot-scope.mjs";
import { checkFreePilotScope, loadFreePilotScope, lockFreePilotScope } from "./free-pilot-preparation-scope.mjs";
import { hashShopperInvitationToken } from "./shopper-auth-service.mjs";
import { hasNoCommittedShopperMembership } from "./shopper-checkout-admission.mjs";
import { readUnpaidShopperStripePreparationConfig, validateUnpaidShopperStripePreparationEvidence } from "./unpaid-shopper-stripe-preparation-provider.mjs";
import { unpaidShopperPreparationIsClosed, authorizeUnpaidShopperPreparationSession,
  unpaidShopperPreparationDenied as denied, unpaidShopperStripeConfigSchema,
  unpaidShopperInspectInputSchema, unpaidShopperPrepareInputSchema, unpaidShopperInvitationInputSchema,
  unpaidShopperInspectionSchema, unpaidShopperPreparedSchema, unpaidShopperInvitationResultSchema } from "./unpaid-shopper-preparation-contracts.mjs";

const ACTION = "STRIPE_UNPAID_SHOPPER_PREPARED";
const INVITATION_MS = 30 * 60 * 1000;
const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const id = value => rewardIdSchema.safeParse(value).success;
const setupSelect = { shopperId: true, organisationId: true, emailCanonical: true, createdByUserId: true, createdAt: true };
const bindingSelect = { id: true, shopperId: true, accountId: true, customerId: true, createdByUserId: true, createdAt: true };
class PreparationAbort extends Error { constructor(code) { super("Unpaid shopper preparation declined."); this.code = code; } }
const abort = code => { throw new PreparationAbort(code); };
const failed = error => denied(error instanceof PreparationAbort ? error.code : error?.code === "P2002" ? "CONFLICT" : "UNAVAILABLE");
function bounded(rows) {
  if (!Array.isArray(rows)) abort("UNAVAILABLE");
  if (rows.length > 100) abort("REVIEW_TOO_LARGE");
  return rows;
}
function dto(schema, value) { const result = schema.safeParse(value); if (!result.success) abort("UNAVAILABLE"); return result.data; }

/** Closed-state setup only. A new disabled identity is bound to an independently
 * verified unused Stripe sandbox customer. No payment, membership, credentials,
 * session, staff permission, entitlement or streaming setting is created. */
export function createUnpaidShopperPreparationService({ db, env = {}, loadSession, provider, config,
  clock = () => new Date() } = {}) {
  function nowAt(earliest) {
    if (!unpaidShopperPreparationIsClosed(env)) abort("PREPARATION_UNAVAILABLE");
    const now = clock(); if (!finite(now) || earliest && now < earliest) abort("UNAVAILABLE");
    return new Date(now);
  }
  function configuration() {
    const fromEnvironment = readUnpaidShopperStripePreparationConfig(env);
    const parsed = unpaidShopperStripeConfigSchema.safeParse(config ?? fromEnvironment);
    if (!fromEnvironment || !parsed.success || !sameStripeCatalog(parsed.data, fromEnvironment)) return null;
    return parsed.data;
  }
  function requireConfig() { const current = configuration(); if (!current) abort("STRIPE_PREPARATION_UNAVAILABLE"); return current; }
  async function authority(client, access, authMethod, earliest) {
    const session = await client.session.findUnique({ where: { id: access.sessionId }, select: PILOT_PREPARATION_SESSION_SELECT });
    const again = authorizeUnpaidShopperPreparationSession(session, nowAt(earliest), env);
    if (!again.ok) abort(again.code);
    if (again.userId !== access.userId || again.sessionId !== access.sessionId || session.authMethod !== authMethod) abort("FORBIDDEN");
    if (session.user.privatePreviewAccess === undefined) abort("UNAVAILABLE");
  }
  async function lockAuthority(tx, access) {
    const users = await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${access.userId} FOR SHARE`;
    const sessions = await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${access.sessionId} AND "userId" = ${access.userId} FOR SHARE`;
    if (users.length !== 1 || users[0].id !== access.userId || sessions.length !== 1 || sessions[0].id !== access.sessionId) abort("AUTH_REQUIRED");
    await tx.$queryRaw`SELECT "userId" FROM "PrivatePreviewAccess" WHERE "userId" = ${access.userId} FOR SHARE`;
    await tx.$queryRaw`SELECT p."id" FROM "EnterpriseSecurityPolicy" p JOIN "Session" s ON s."activeOrganisationId" = p."organisationId"
      WHERE s."id" = ${access.sessionId} FOR SHARE OF p`;
  }
  async function lockScope(tx, organisationId, access, free) {
    const rows = await tx.$queryRaw`SELECT "id" FROM "Organisation" WHERE "id" = ${organisationId} FOR UPDATE`;
    if (rows.length !== 1 || rows[0].id !== organisationId) abort("PREPARATION_UNAVAILABLE");
    await lockAuthority(tx, access);
    if (free) await lockFreePilotScope(tx, free, abort);
    else {
      await tx.$queryRaw`SELECT "id" FROM "RewardProgram" WHERE "organisationId" = ${organisationId} FOR SHARE`;
      await tx.$queryRaw`SELECT sub."id" FROM "Subscription" sub JOIN "Plan" p ON p."id" = sub."planId"
        WHERE sub."organisationId" = ${organisationId} FOR SHARE OF sub, p`;
      await tx.$queryRaw`SELECT "id" FROM "RewardEntitlementGrant" WHERE "organisationId" = ${organisationId} FOR SHARE`;
    }
    await tx.$queryRaw`SELECT "id" FROM "OrganisationMember" WHERE "organisationId" = ${organisationId} FOR SHARE`;
    await tx.$queryRaw`SELECT u."id" FROM "User" u JOIN "OrganisationMember" m ON m."userId" = u."id"
      WHERE m."organisationId" = ${organisationId} AND m."role" = 'OWNER' FOR SHARE OF u`;
    await tx.$queryRaw`SELECT p."userId" FROM "PrivatePreviewAccess" p JOIN "OrganisationMember" m ON m."userId" = p."userId"
      WHERE m."organisationId" = ${organisationId} AND m."role" = 'OWNER' FOR SHARE OF p`;
  }
  async function trialScope(client, organisationId, earliest) {
    const { state, setups, ownerUserId } = await loadPreparedPilotScope(client, organisationId, nowAt(earliest), abort);
    if (state.grant.revokedAt !== null) abort("PREPARATION_UNAVAILABLE");
    return { organisation: state.organisation, setups, ownerUserId };
  }
  async function scope(client, organisationId, earliest, expected) {
    const free = await loadFreePilotScope(client, organisationId, env, abort, expected);
    const { organisation, setups, ownerUserId } = free
      ? { ...free, setups: await loadVerifiedShopperSetups(client, organisationId, nowAt(earliest), abort) }
      : await trialScope(client, organisationId, earliest);
    const [owner, enrollments] = await Promise.all([
      client.organisationMember.findFirst({ where: { organisationId, userId: ownerUserId, role: "OWNER" },
        select: { organisationId: true, userId: true, role: true, user: { select: { id: true, role: true, privatePreviewAccess: { select: { userId: true } } } } } }),
      client.rewardPilotShopperEnrollment.findMany({ where: { OR: [{ organisationId }, { shopperId: { in: setups.map(row => row.shopperId) } }] },
        select: { organisationId: true, shopperId: true }, take: 101 })
    ]);
    if (!owner || owner.organisationId !== organisationId || owner.userId !== ownerUserId || owner.role !== "OWNER" ||
        owner.user?.id !== ownerUserId || owner.user.role !== "OWNER" || owner.user.privatePreviewAccess !== null) abort("PREPARATION_UNAVAILABLE");
    if (bounded(enrollments).some(row => row.organisationId !== organisationId || !setups.some(setup => setup.shopperId === row.shopperId)) ||
        new Set(enrollments.map(row => row.shopperId)).size !== enrollments.length) abort("PREPARATION_UNAVAILABLE");
    if (free) checkFreePilotScope(free, env, nowAt(earliest), abort);
    return { organisation: { id: organisation.id, name: organisation.name }, setups, free };
  }
  async function collision(client, email, earliest, shopperId = null) {
    const insensitive = { equals: email, mode: "insensitive" };
    const [user, credential, invitation, setup, pending] = await Promise.all([
      client.user.findFirst({ where: { email: insensitive }, select: { id: true } }),
      client.rewardShopperCredential.findFirst({ where: { emailCanonical: insensitive }, select: { shopperId: true } }),
      client.rewardShopperInvitation.findFirst({ where: { emailCanonical: insensitive }, select: { shopperId: true } }),
      client.rewardShopperSetup.findFirst({ where: { emailCanonical: insensitive }, select: { shopperId: true } }),
      client.organisationInvitation.findFirst({ where: { email: insensitive, acceptedAt: null, revokedAt: null, expiresAt: { gt: nowAt(earliest) } }, select: { id: true } })
    ]);
    if (user || credential || pending || invitation && invitation.shopperId !== shopperId || setup && setup.shopperId !== shopperId) abort("EMAIL_EXISTS");
  }
  async function begin() {
    const started = nowAt(); if (typeof loadSession !== "function") abort("AUTH_REQUIRED");
    const session = await loadSession(), access = authorizeUnpaidShopperPreparationSession(session, nowAt(started), env);
    if (!access.ok) abort(access.code);
    await authority(db, access, session.authMethod, started);
    return { started, access, authMethod: session.authMethod };
  }
  function evidenceValid(evidence, customerId, earliest) {
    const verified = validateUnpaidShopperStripePreparationEvidence(evidence, { env, config: requireConfig(), customerId, now: nowAt(earliest) });
    if (!verified || verified.accountId !== requireConfig().accountId || verified.customerId !== customerId) abort("STRIPE_PREPARATION_UNAVAILABLE");
    return verified;
  }
  async function inspectCustomer(customerId, earliest) {
    requireConfig(); nowAt(earliest);
    if (typeof provider?.inspectCustomer !== "function") abort("STRIPE_PREPARATION_UNAVAILABLE");
    const result = await provider.inspectCustomer({ customerId });
    if (result?.ok !== true) abort("STRIPE_PREPARATION_UNAVAILABLE");
    evidenceValid(result.evidence, customerId, earliest); return result.evidence;
  }
  async function preparedIdentity(client, organisationId, shopperId, now) {
    const [setup, shopper, binding, origins] = await Promise.all([
      client.rewardShopperSetup.findUnique({ where: { shopperId }, select: setupSelect }),
      client.rewardShopper.findUnique({ where: { id: shopperId }, select: { id: true, displayName: true, status: true, authVersion: true } }),
      client.rewardShopperStripeCustomerBinding.findUnique({ where: { shopperId }, select: bindingSelect }),
      client.auditLog.findMany({ where: { organisationId, action: ACTION, entityType: "RewardShopper", entityId: shopperId },
        select: { actorUserId: true, details: true }, take: 2 })
    ]);
    if (!setup || setup.shopperId !== shopperId || setup.organisationId !== organisationId || !id(setup.createdByUserId) ||
        !finite(setup.createdAt) || setup.createdAt > now || !shopper || shopper.id !== shopperId ||
        !binding || binding.shopperId !== shopperId || binding.createdByUserId !== setup.createdByUserId ||
        !finite(binding.createdAt) || binding.createdAt.getTime() !== setup.createdAt.getTime() ||
        origins.length !== 1 || origins[0].actorUserId !== setup.createdByUserId ||
        origins[0].details?.shopperId !== shopperId || origins[0].details.bindingId !== binding.id ||
        origins[0].details.accountId !== binding.accountId || origins[0].details.customerId !== binding.customerId ||
        origins[0].details.membershipGranted !== false || origins[0].details.accessGranted !== false) abort("INVITATION_UNAVAILABLE");
    return { setup, shopper, binding };
  }
  async function roster(client, organisationId, now) {
    const origins = bounded(await client.auditLog.findMany({ where: { organisationId, action: ACTION, entityType: "RewardShopper" },
      select: { entityId: true }, orderBy: { id: "asc" }, take: 101 }));
    if (origins.some(row => !id(row.entityId)) || new Set(origins.map(row => row.entityId)).size !== origins.length) abort("UNAVAILABLE");
    const shoppers = [];
    for (const origin of origins) {
      const { setup, shopper, binding } = await preparedIdentity(client, organisationId, origin.entityId, now);
      const [invitation, membership] = await Promise.all([
        client.rewardShopperInvitation.findUnique({ where: { shopperId: shopper.id }, select: { shopperId: true, expiresAt: true, acceptedAt: true, revokedAt: true } }),
        client.rewardShopperMembership.findUnique({ where: { shopperId: shopper.id }, select: { id: true } })
      ]);
      if (invitation && (invitation.shopperId !== shopper.id || !finite(invitation.expiresAt))) abort("UNAVAILABLE");
      shoppers.push({ shopperId: shopper.id, email: setup.emailCanonical, displayName: shopper.displayName, status: shopper.status,
        accountId: binding.accountId, customerId: binding.customerId,
        invitationStatus: !invitation ? "NONE" : invitation.acceptedAt ? "ACCEPTED" : invitation.revokedAt ? "REVOKED" : invitation.expiresAt <= now ? "EXPIRED" : "PENDING",
        invitationExpiresAt: invitation?.expiresAt.toISOString() ?? null, membershipPresent: Boolean(membership) });
    }
    return shoppers;
  }
  async function invitationEligible(client, values, earliest, expected) {
    const { free } = await scope(client, values.organisationId, earliest, expected);
    const prepared = await preparedIdentity(client, values.organisationId, values.shopperId, nowAt(earliest));
    const { setup, shopper, binding } = prepared;
    if (shopper.status !== "DISABLED" || shopper.authVersion !== 1 || binding.accountId !== requireConfig().accountId) abort("INVITATION_UNAVAILABLE");
    await collision(client, setup.emailCanonical, earliest, shopper.id);
    const [invitation, enrollment, ...counts] = await Promise.all([
      client.rewardShopperInvitation.findUnique({ where: { shopperId: shopper.id } }),
      client.rewardPilotShopperEnrollment.findUnique({ where: { shopperId: shopper.id } }),
      ...["rewardShopperMembership", "rewardShopperCredential", "rewardShopperSession", "rewardClaim", "rewardRedemption", "rewardShopperStripeCheckoutAttempt"]
        .map(model => client[model].count({ where: { shopperId: shopper.id } }))
    ]);
    if (counts.some(count => count !== 0) || invitation && (invitation.acceptedAt !== null || invitation.shopperId !== shopper.id ||
        invitation.emailCanonical !== setup.emailCanonical || invitation.authVersion !== shopper.authVersion || !finite(invitation.expiresAt)) ||
        enrollment && (enrollment.shopperId !== shopper.id || enrollment.organisationId !== values.organisationId) ||
        Boolean(invitation) !== Boolean(enrollment)) abort("INVITATION_UNAVAILABLE");
    return { ...prepared, invitation, enrollment, free };
  }
  return Object.freeze({
    async inspect(input) {
      try {
        const parsed = unpaidShopperInspectInputSchema.safeParse(input); if (!parsed.success) return denied("INVALID_REQUEST");
        const { started, access, authMethod } = await begin(), { organisationId } = parsed.data;
        return await runSerializableTransaction(db, async tx => {
          await lockAuthority(tx, access); await authority(tx, access, authMethod, started);
          const { organisation, free } = await scope(tx, organisationId, started);
          const shoppers = await roster(tx, organisationId, nowAt(started));
          await authority(tx, access, authMethod, started);
          const checkedAt = nowAt(started);
          if (free) checkFreePilotScope(free, env, checkedAt, abort);
          return dto(unpaidShopperInspectionSchema, { ok: true, organisationId, mode: "PRIVATE_UNPAID_PREPARATION", rewardsEnabled: false,
            configurationReady: Boolean(configuration()), organisation, shoppers, checkedAt: checkedAt.toISOString(), ...(free && { freeMerchant: true }) });
        });
      } catch (error) { return failed(error); }
    },
    async prepare(input) {
      try {
        const { started, access, authMethod } = await begin();
        const parsed = unpaidShopperPrepareInputSchema.safeParse(input); if (!parsed.success) return denied("INVALID_REQUEST");
        const values = parsed.data, cfg = requireConfig();
        const target = await scope(db, values.organisationId, started);
        if (target.setups.length >= 100) abort("REVIEW_TOO_LARGE");
        await collision(db, values.email, started);
        const existing = await db.rewardShopperStripeCustomerBinding.findUnique({ where: { accountId_customerId: { accountId: cfg.accountId, customerId: values.customerId } }, select: { id: true } });
        if (existing) abort("CONFLICT");
        await authority(db, access, authMethod, started);
        const evidence = await inspectCustomer(values.customerId, started);
        return await runSerializableTransaction(db, async tx => {
          await lockScope(tx, values.organisationId, access, target.free); await authority(tx, access, authMethod, started);
          const fresh = await scope(tx, values.organisationId, started, target.free); if (fresh.setups.length >= 100) abort("REVIEW_TOO_LARGE");
          await collision(tx, values.email, started);
          if (await tx.rewardShopperStripeCustomerBinding.findUnique({ where: { accountId_customerId: { accountId: cfg.accountId, customerId: values.customerId } }, select: { id: true } })) abort("CONFLICT");
          evidenceValid(evidence, values.customerId, started); const now = nowAt(started);
          const shopper = await tx.rewardShopper.create({ data: { displayName: values.displayName, status: "DISABLED", authVersion: 1 },
            select: { id: true, displayName: true, status: true } });
          if (!id(shopper?.id) || shopper.displayName !== values.displayName || shopper.status !== "DISABLED") abort("UNAVAILABLE");
          await tx.rewardShopperSetup.create({ data: { shopperId: shopper.id, organisationId: values.organisationId, emailCanonical: values.email, createdByUserId: access.userId, createdAt: now } });
          const binding = await tx.rewardShopperStripeCustomerBinding.create({ data: { shopperId: shopper.id, accountId: cfg.accountId,
            customerId: values.customerId, createdByUserId: access.userId, createdAt: now }, select: { id: true, accountId: true, customerId: true } });
          await tx.auditLog.create({ data: { organisationId: values.organisationId, actorUserId: access.userId, action: "DORMANT_SHOPPER_PREPARED",
            entityType: "RewardShopper", entityId: shopper.id, createdAt: now, details: { shopperId: shopper.id, status: "DISABLED", accessGranted: false } } });
          await tx.auditLog.create({ data: { organisationId: values.organisationId, actorUserId: access.userId, action: ACTION,
            entityType: "RewardShopper", entityId: shopper.id, createdAt: now, details: { shopperId: shopper.id, bindingId: binding.id,
              accountId: cfg.accountId, customerId: values.customerId, membershipGranted: false, accessGranted: false } } });
          await scope(tx, values.organisationId, started, target.free); await authority(tx, access, authMethod, started);
          evidenceValid(evidence, values.customerId, started);
          if (target.free) checkFreePilotScope(target.free, env, nowAt(started), abort);
          return dto(unpaidShopperPreparedSchema, { ok: true, organisationId: values.organisationId, shopper: { ...shopper, email: values.email }, binding });
        });
      } catch (error) { return failed(error); }
    },
    async issueInvitation(input) {
      try {
        const { started, access, authMethod } = await begin();
        const parsed = unpaidShopperInvitationInputSchema.safeParse(input); if (!parsed.success) return denied("INVALID_REQUEST");
        const values = parsed.data, secret = env.SESSION_SECRET;
        if (typeof secret !== "string" || secret.length < 32) abort("INVITATION_UNAVAILABLE");
        const initial = await invitationEligible(db, values, started);
        await authority(db, access, authMethod, started);
        const evidence = await inspectCustomer(initial.binding.customerId, started);
        const token = randomBytes(32).toString("hex");
        return await runSerializableTransaction(db, async tx => {
          await lockScope(tx, values.organisationId, access, initial.free); await authority(tx, access, authMethod, started);
          const shoppers = await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${values.shopperId} FOR UPDATE`;
          if (shoppers.length !== 1 || shoppers[0].id !== values.shopperId) abort("INVITATION_UNAVAILABLE");
          await tx.$queryRaw`SELECT "id" FROM "RewardShopperMembership" WHERE "shopperId" = ${values.shopperId} FOR SHARE`;
          await tx.$queryRaw`SELECT "id" FROM "RewardShopperStripeCustomerBinding" WHERE "shopperId" = ${values.shopperId} FOR SHARE`;
          await tx.$queryRaw`SELECT "id" FROM "RewardShopperInvitation" WHERE "shopperId" = ${values.shopperId} FOR UPDATE`;
          const fresh = await invitationEligible(tx, values, started, initial.free);
          if (fresh.binding.id !== initial.binding.id || fresh.binding.customerId !== initial.binding.customerId ||
              fresh.setup.emailCanonical !== initial.setup.emailCanonical || !await hasNoCommittedShopperMembership({ db, shopperId: values.shopperId })) abort("INVITATION_UNAVAILABLE");
          evidenceValid(evidence, fresh.binding.customerId, started);
          const now = nowAt(started), expiresAt = new Date(+now + INVITATION_MS);
          const data = { emailCanonical: fresh.setup.emailCanonical, tokenHash: hashShopperInvitationToken(token, secret),
            authVersion: fresh.shopper.authVersion, createdAt: now, expiresAt, revokedAt: null, acceptedAt: null };
          if (fresh.invitation) await tx.rewardShopperInvitation.update({ where: { id: fresh.invitation.id }, data });
          else {
            await tx.rewardShopperInvitation.create({ data: { shopperId: values.shopperId, ...data } });
            await tx.rewardPilotShopperEnrollment.create({ data: { shopperId: values.shopperId, organisationId: values.organisationId, createdByUserId: access.userId, createdAt: now } });
          }
          await tx.auditLog.create({ data: { organisationId: values.organisationId, actorUserId: access.userId,
            action: fresh.invitation ? "STRIPE_UNPAID_INVITATION_REISSUED" : "STRIPE_UNPAID_INVITATION_ISSUED", entityType: "RewardShopper", entityId: values.shopperId,
            createdAt: now, details: { shopperId: values.shopperId, checkoutOnly: true, membershipGranted: false, expiresAt: expiresAt.toISOString() } } });
          await scope(tx, values.organisationId, started, initial.free); await authority(tx, access, authMethod, started);
          if (env.SESSION_SECRET !== secret || expiresAt <= nowAt(started)) abort("INVITATION_UNAVAILABLE");
          evidenceValid(evidence, fresh.binding.customerId, started);
          if (initial.free) checkFreePilotScope(initial.free, env, nowAt(started), abort);
          return dto(unpaidShopperInvitationResultSchema, { ok: true, organisationId: values.organisationId, shopperId: values.shopperId,
            invitationToken: token, invitationExpiresAt: expiresAt.toISOString(), checkedAt: nowAt(started).toISOString(), checkoutOnly: true });
        });
      } catch (error) { return failed(error); }
    }
  });
}
