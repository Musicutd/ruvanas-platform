import { runSerializableTransaction } from "../transaction-retry.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { createRewardsDatabaseAdapter } from "./database-adapter.mjs";
import { resolveRewardsEntitlements } from "./entitlements.mjs";
import { lockRewardsMerchantAuthority } from "./merchant-authority.mjs";
import { PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { createFreeShopperAccessRenewal } from "./free-shopper-access-renewal.mjs";
import { freeShopperRenewalSchemas, freeShopperRenewalDenied, authorizeFreeShopperRenewalSession,
  requireFreeShopperRenewalPolicy } from "./free-shopper-renewal-contracts.mjs";
import { freeShopperRenewalResultSchemas } from "./free-shopper-renewal-dtos.mjs";

const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const id = value => rewardIdSchema.safeParse(value).success;
class Denial extends Error { constructor(code) { super("Shopper renewal declined."); this.code = code; } }
const abort = code => { throw new Denial(code); };

/** Independent, closed preparation. Never creates or renews merchant authority,
 * subscriptions, staff, identities, invitations, claims or sessions. */
export function createFreeShopperRenewalService({ db, env = {}, loadContext, clock = () => new Date() } = {}) {
  function nowAt(earliest) {
    const now = clock(); if (!finite(now) || earliest && now < earliest) abort("UNAVAILABLE"); return new Date(now);
  }
  async function identity(organisationId) {
    const started = nowAt(); requireFreeShopperRenewalPolicy(env, organisationId, abort);
    if (typeof loadContext !== "function") abort("AUTH_REQUIRED");
    const session = await loadContext(db), access = authorizeFreeShopperRenewalSession(session, started, env, organisationId);
    if (!access.ok) abort(access.code);
    return { ...access, organisationId, authMethod: session.authMethod, started };
  }
  async function guard(client, access) {
    const session = await client.session.findUnique({ where: { id: access.sessionId }, select: PILOT_PREPARATION_SESSION_SELECT });
    const result = authorizeFreeShopperRenewalSession(session, nowAt(access.started), env, access.organisationId);
    if (!result.ok) abort(result.code);
    if (result.userId !== access.userId || result.sessionId !== access.sessionId || session.authMethod !== access.authMethod) abort("FORBIDDEN");
    if (session.user.privatePreviewAccess === undefined) abort("UNAVAILABLE");
  }
  async function lockAdmin(tx, access) {
    const users = await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${access.userId} FOR SHARE`;
    const sessions = await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${access.sessionId} AND "userId" = ${access.userId} FOR SHARE`;
    if (users.length !== 1 || users[0].id !== access.userId || sessions.length !== 1 || sessions[0].id !== access.sessionId) abort("AUTH_REQUIRED");
    await tx.$queryRaw`SELECT "userId" FROM "PrivatePreviewAccess" WHERE "userId" = ${access.userId} FOR SHARE`;
    await tx.$queryRaw`SELECT p."id" FROM "EnterpriseSecurityPolicy" p JOIN "Session" s ON s."activeOrganisationId" = p."organisationId" WHERE s."id" = ${access.sessionId} FOR SHARE OF p`;
  }
  async function organisationState(tx, organisationId) {
    const organisation = await tx.organisation.findUnique({ where: { id: organisationId }, select: { id: true, name: true } });
    if (organisation?.id !== organisationId) abort("NOT_ENTITLED");
    // No Subscription, Plan, BillingContract or legacy grant is read or changed.
    const state = await createRewardsDatabaseAdapter(tx).loadRewardsState({ organisationId, subscriptionId: null });
    const program = await tx.rewardProgram.findUnique({ where: { organisationId }, select: {
      id: true, organisationId: true, status: true, timezone: true, networkOptIn: true, updatedAt: true } });
    const owner = await tx.organisationMember.findFirst({ where: { organisationId, role: "OWNER",
      user: { role: "OWNER", privatePreviewAccess: { is: null } } }, select: { id: true, organisationId: true } });
    if (!id(owner?.id) || owner.organisationId !== organisationId || !state.participation || program?.id !== state.program?.id ||
      program.organisationId !== organisationId || typeof program.networkOptIn !== "boolean") abort("NOT_ENTITLED");
    const result = { ...state, organisation, subscription: null, program };
    entitled(result, organisationId, nowAt()); return result;
  }
  function entitled(state, organisationId, now) {
    if (!state.participation || !resolveRewardsEntitlements({ organisationId, subscription: null, participation: state.participation,
      program: { id: state.program.id, organisationId: state.program.organisationId, status: state.program.status }, action: "READ", now }).allowed) abort("NOT_ENTITLED");
  }
  async function lockTarget(tx, organisationId) {
    const organisations = await tx.$queryRaw`SELECT "id" FROM "Organisation" WHERE "id" = ${organisationId} FOR UPDATE`;
    const programs = await tx.$queryRaw`SELECT "id" FROM "RewardProgram" WHERE "organisationId" = ${organisationId} FOR UPDATE`;
    if (organisations.length !== 1 || organisations[0].id !== organisationId || programs.length !== 1 || !id(programs[0].id)) abort("NOT_ENTITLED");
    const participation = await tx.rewardMerchantParticipation.findUnique({ where: { organisationId }, select: { id: true, version: true } });
    if (!participation || !await lockRewardsMerchantAuthority(tx, { organisationId,
      authority: { kind: "FREE_MERCHANT", id: participation.id, version: participation.version, subscriptionId: null } })) abort("NOT_ENTITLED");
    await tx.$queryRaw`SELECT "id" FROM "EnterpriseSecurityPolicy" WHERE "organisationId" = ${organisationId} FOR SHARE`;
    await tx.$queryRaw`SELECT m."id" FROM "OrganisationMember" m JOIN "User" u ON u."id" = m."userId"
      WHERE m."organisationId" = ${organisationId} AND m."role" = 'OWNER' FOR SHARE OF m, u`;
  }
  const core = createFreeShopperAccessRenewal({ db, env, abort, organisationState, nowAt, requirePolicy: requireFreeShopperRenewalPolicy });
  async function run(operation, input, execute) {
    try {
      const parsed = freeShopperRenewalSchemas[operation].safeParse(input);
      if (!parsed.success) return freeShopperRenewalDenied("INVALID_REQUEST");
      const values = parsed.data, access = await identity(values.organisationId); await guard(db, access);
      return await runSerializableTransaction(db, async tx => {
        if (operation === "renew") await lockTarget(tx, values.organisationId);
        await lockAdmin(tx, access); await guard(tx, access);
        const result = await execute(tx, values, access, nowAt(access.started));
        const finalState = await organisationState(tx, values.organisationId);
        await guard(tx, access); const finished = nowAt(access.started);
        entitled(finalState, values.organisationId, finished);
        requireFreeShopperRenewalPolicy(env, values.organisationId, abort);
        if (operation !== "snapshot" && new Date(result.expiresAt) <= finished) abort("INVALID_REQUEST");
        const safe = freeShopperRenewalResultSchemas[operation].safeParse(result);
        if (!safe.success) abort("UNAVAILABLE");
        return safe.data;
      });
    } catch (error) { return freeShopperRenewalDenied(error instanceof Denial ? error.code : error?.code === "P2002" ? "CONFLICT" : "UNAVAILABLE"); }
  }
  return Object.freeze({
    snapshot(input) { return run("snapshot", input, async (tx, values, _access, now) => {
      const state = await organisationState(tx, values.organisationId);
      const rows = await tx.rewardShopperSetup.findMany({ where: { organisationId: values.organisationId, shopper: { complimentaryGrant: { is: null } } }, orderBy: { shopperId: "asc" }, take: 101,
        select: { organisationId: true, shopperId: true, emailCanonical: true, shopper: { select: { id: true, displayName: true, status: true,
          membership: { select: { status: true, source: true, startsAt: true, expiresAt: true, revokedAt: true } },
          invitation: { select: { acceptedAt: true, revokedAt: true } }, pilotEnrollment: { select: { organisationId: true } } } } } });
      if (rows.length > 100) abort("REVIEW_TOO_LARGE");
      const shoppers = rows.map(row => {
        if (row.organisationId !== values.organisationId || row.shopper?.id !== row.shopperId) abort("UNAVAILABLE");
        const shopper = row.shopper, membership = shopper.membership;
        const accepted = finite(shopper.invitation?.acceptedAt) && shopper.invitation.revokedAt === null;
        // Advisory candidate only. Review independently checks full provenance,
        // credentials, collisions, live sessions/claims and the exact deadline.
        const eligible = accepted && shopper.status === "ACTIVE" && shopper.pilotEnrollment?.organisationId === values.organisationId &&
          membership?.status === "ACTIVE" && membership.source === "MANUAL_INTERNAL" && membership.revokedAt === null &&
          finite(membership.startsAt) && finite(membership.expiresAt) && membership.startsAt < membership.expiresAt && membership.expiresAt <= now;
        return { shopperId: row.shopperId, email: row.emailCanonical, displayName: shopper.displayName,
          membershipStatus: membership?.status ?? null, membershipSource: membership?.source ?? null,
          membershipExpiresAt: membership?.expiresAt?.toISOString() ?? null, accepted, eligible };
      });
      return { ok: true, organisation: state.organisation, participation: { id: state.participation.id, status: "ACTIVE",
        version: state.participation.version, expiresAt: state.participation.expiresAt?.toISOString() ?? null }, shoppers,
        rewardsEnabled: false, webhookEnabled: false, endToEndTest: "NOT_VERIFIED" };
    }); },
    review(input) { return run("review", input, (tx, values, _access, now) => core.review(tx, values, now)); },
    renew(input) { return run("renew", input, (tx, values, access, now) => core.renew(tx, values, access, now)); }
  });
}
