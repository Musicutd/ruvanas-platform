import bcrypt from "bcryptjs";
import { z } from "zod";
import { authorizeOrdinaryOwnerSession, ordinaryOwnerInputSchema } from "../ordinary-owner-provisioning.mjs";
import { readPrivatePreviewPolicy } from "../private-preview-policy.mjs";
import { runSerializableTransaction } from "../transaction-retry.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { pilotPreparationIsClosed, PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { loadPreparedPilotScope } from "./prepared-pilot-scope.mjs";
import { checkFreeCashierScope, loadFreeCashierScope, lockFreeCashierScope } from "./pilot-cashier-free-scope.mjs";

const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const id = value => rewardIdSchema.safeParse(value).success;
const nameSchema = ordinaryOwnerInputSchema.shape.ownerName;
const emailSchema = ordinaryOwnerInputSchema.shape.ownerEmail;
const inspectSchema = z.object({ organisationId: rewardIdSchema }).strict();
export const pilotCashierInputSchema = inspectSchema.extend({
  name: nameSchema, email: emailSchema, password: ordinaryOwnerInputSchema.shape.password, confirmCreate: z.literal(true)
}).strict();
const MAX_MEMBERS = 100;
const ACTION = "PILOT_CASHIER_PREPARED";
const failures = Object.freeze({
  AUTH_REQUIRED: [401, "Your session has expired. Sign in again."],
  FORBIDDEN: [403, "Sign in with the established Super Admin account to prepare a pilot cashier."],
  INVALID_REQUEST: [400, "Choose a test shop, enter the cashier details and a valid new password, and confirm creation."],
  PREPARATION_UNAVAILABLE: [409, "Cashier preparation requires a verified internal test shop, Rewards off and public registration closed."],
  REVIEW_TOO_LARGE: [409, "This workspace needs an administrator review before adding another member."],
  EMAIL_EXISTS: [409, "This email already belongs to an account, shopper or pending team invitation. Existing identities cannot be changed here."],
  CONFLICT: [409, "The account may already have been prepared. Refresh the saved cashier list before trying again."],
  UNAVAILABLE: [503, "Cashier setup could not be confirmed. Refresh the saved cashier list before trying again."]
});
function denied(code) {
  const key = Object.hasOwn(failures, code) ? code : "UNAVAILABLE", [status, error] = failures[key];
  return { ok: false, status, code: key, error };
}
class CashierAbort extends Error { constructor(code) { super("Pilot cashier preparation declined."); this.code = code; } }
const abort = code => { throw new CashierAbort(code); };

export function pilotCashierPreparationIsClosed(env = {}) {
  try {
    const preview = readPrivatePreviewPolicy(env);
    return preview.valid && preview.enabled && pilotPreparationIsClosed(env);
  } catch { return false; }
}
export function authorizePilotCashierSession(session, now, env = {}) {
  if (!pilotCashierPreparationIsClosed(env)) return denied("PREPARATION_UNAVAILABLE");
  const access = authorizeOrdinaryOwnerSession(session, now, env);
  return access.ok ? access : denied(access.code);
}

const memberSelect = { id: true, userId: true, organisationId: true, role: true,
  user: { select: { id: true, name: true, email: true, role: true, privatePreviewAccess: { select: { userId: true } } } } };
function bounded(rows) {
  if (!Array.isArray(rows)) abort("UNAVAILABLE");
  if (rows.length > MAX_MEMBERS) abort("REVIEW_TOO_LARGE");
  return rows;
}
function cashierDto(member, organisationId) {
  const user = member?.user;
  if (!id(member?.id) || !id(member.userId) || member.organisationId !== organisationId || member.role !== "VIEWER" ||
      user?.id !== member.userId || user.role !== "VIEWER" || user.privatePreviewAccess !== null ||
      !nameSchema.safeParse(user.name).success || !emailSchema.safeParse(user.email).success || emailSchema.parse(user.email) !== user.email) abort("UNAVAILABLE");
  return { id: member.id, userId: member.userId, name: user.name, email: user.email, role: "VIEWER" };
}

/** Prepare a new ordinary VIEWER in a verified free shop or internal trial. No Rewards
 * grant, invitation, session, shopper, subscription or audio record is created. */
export function createPilotCashierService({ db, loadSession, env = {}, clock = () => new Date(),
  hashPassword = (password, cost) => bcrypt.hash(password, cost) } = {}) {
  function nowAt(earliest) {
    if (!pilotCashierPreparationIsClosed(env)) abort("PREPARATION_UNAVAILABLE");
    const now = clock();
    if (!finite(now) || earliest && now < earliest) abort("UNAVAILABLE");
    return new Date(now);
  }
  async function authority(client, access, authMethod, earliest) {
    const session = await client.session.findUnique({ where: { id: access.sessionId }, select: PILOT_PREPARATION_SESSION_SELECT });
    const again = authorizePilotCashierSession(session, nowAt(earliest), env);
    if (!again.ok) abort(again.code);
    if (again.sessionId !== access.sessionId || again.userId !== access.userId || session.authMethod !== authMethod) abort("FORBIDDEN");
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
  async function trialScope(client, organisationId, earliest) {
    const { state, setups, ownerUserId } = await loadPreparedPilotScope(client, organisationId, nowAt(earliest), abort);
    if (state.grant.revokedAt !== null) abort("PREPARATION_UNAVAILABLE");
    const enrollments = await client.rewardPilotShopperEnrollment.findMany({
      where: { OR: [{ organisationId }, { shopperId: { in: setups.map(row => row.shopperId) } }] },
      select: { shopperId: true, organisationId: true }, take: 101 });
    if (bounded(enrollments).some(row => row.organisationId !== organisationId || !setups.some(setup => setup.shopperId === row.shopperId)) ||
        new Set(enrollments.map(row => row.shopperId)).size !== enrollments.length) abort("PREPARATION_UNAVAILABLE");
    return { organisation: state.organisation, ownerUserId };
  }
  async function scope(client, organisationId, earliest, expected) {
    const free = await loadFreeCashierScope(client, organisationId, env, abort);
    if (expected !== undefined && (free?.participation.id !== expected?.participation.id ||
        free?.participation.version !== expected?.participation.version || free?.ownerUserId !== expected?.ownerUserId ||
        free?.locationId !== expected?.locationId || free?.program?.id !== expected?.program?.id)) abort("PREPARATION_UNAVAILABLE");
    const { organisation, ownerUserId } = free ?? await trialScope(client, organisationId, earliest);
    if (!ordinaryOwnerInputSchema.shape.name.safeParse(organisation.name).success) abort("PREPARATION_UNAVAILABLE");
    const [owner, members] = await Promise.all([
      client.organisationMember.findFirst({ where: { organisationId, userId: ownerUserId, role: "OWNER" }, select: memberSelect }),
      client.organisationMember.count({ where: { organisationId } })
    ]);
    if (!owner || owner.organisationId !== organisationId || owner.userId !== ownerUserId || owner.role !== "OWNER" ||
        owner.user?.id !== ownerUserId || owner.user.role !== "OWNER" || owner.user.privatePreviewAccess !== null) abort("PREPARATION_UNAVAILABLE");
    if (!Number.isSafeInteger(members) || members < 1) abort("UNAVAILABLE");
    if (members > MAX_MEMBERS) abort("REVIEW_TOO_LARGE");
    if (free) checkFreeCashierScope(free, env, nowAt(earliest), abort);
    return { organisation: { id: organisation.id, name: organisation.name }, members, free };
  }
  async function eligibility(client, values, earliest, expected) {
    const target = await scope(client, values.organisationId, earliest, expected);
    if (target.members >= MAX_MEMBERS) abort("REVIEW_TOO_LARGE");
    const email = { equals: values.email, mode: "insensitive" };
    const collisions = await Promise.all([
      client.user.findFirst({ where: { email }, select: { id: true } }),
      client.rewardShopperCredential.findFirst({ where: { emailCanonical: email }, select: { shopperId: true } }),
      client.rewardShopperInvitation.findFirst({ where: { emailCanonical: email }, select: { shopperId: true } }),
      client.rewardShopperSetup.findFirst({ where: { emailCanonical: email }, select: { shopperId: true } }),
      client.organisationInvitation.findFirst({ where: { email, acceptedAt: null, revokedAt: null, expiresAt: { gt: nowAt(earliest) } }, select: { id: true } })
    ]);
    if (collisions.some(Boolean)) abort("EMAIL_EXISTS");
    return target;
  }
  async function roster(client, organisationId) {
    const records = bounded(await client.auditLog.findMany({ where: { organisationId, action: ACTION, entityType: "OrganisationMember" },
      orderBy: { id: "asc" }, take: 101, select: { entityId: true, details: true } }));
    if (!records.length) return [];
    if (new Set(records.map(row => row.entityId)).size !== records.length || records.some(row => !id(row.entityId) ||
        !id(row.details?.userId) || row.details.memberRole !== "VIEWER" || row.details.rewardsAccessGranted !== false)) abort("UNAVAILABLE");
    const members = bounded(await client.organisationMember.findMany({ where: { organisationId, id: { in: records.map(row => row.entityId) } },
      select: memberSelect, orderBy: { id: "asc" }, take: 101 }));
    // A removed or changed prepared member is not silently recreated or relabelled.
    if (members.length !== records.length || members.some(member => records.find(row => row.entityId === member.id)?.details.userId !== member.userId)) abort("PREPARATION_UNAVAILABLE");
    return members.map(member => cashierDto(member, organisationId));
  }
  async function begin() {
    const started = nowAt();
    if (typeof loadSession !== "function") abort("AUTH_REQUIRED");
    const session = await loadSession(), access = authorizePilotCashierSession(session, nowAt(started), env);
    if (!access.ok) abort(access.code);
    await authority(db, access, session.authMethod, started);
    return { started, access, authMethod: session.authMethod };
  }
  return Object.freeze({
    async inspect(input) {
      try {
        const parsed = inspectSchema.safeParse(input); if (!parsed.success) return denied("INVALID_REQUEST");
        const { started, access, authMethod } = await begin();
        return await runSerializableTransaction(db, async tx => {
          await lockAuthority(tx, access); await authority(tx, access, authMethod, started);
          const { organisation, free } = await scope(tx, parsed.data.organisationId, started);
          const cashiers = await roster(tx, organisation.id);
          await authority(tx, access, authMethod, started);
          if (free) checkFreeCashierScope(free, env, nowAt(started), abort);
          return { ok: true, organisation, cashiers, ...(free && { freeMerchant: true }) };
        });
      } catch (error) { return denied(error instanceof CashierAbort ? error.code : "UNAVAILABLE"); }
    },
    async create(input) {
      try {
        const { started, access, authMethod } = await begin();
        const parsed = pilotCashierInputSchema.safeParse(input); if (!parsed.success) return denied("INVALID_REQUEST");
        const values = parsed.data;
        const { free } = await eligibility(db, values, started);
        await authority(db, access, authMethod, started);
        const passwordHash = await hashPassword(values.password, 12);
        if (typeof passwordHash !== "string" || !/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(passwordHash)) abort("UNAVAILABLE");
        const hashedAt = nowAt(started);
        return await runSerializableTransaction(db, async tx => {
          // Same workspace-first ordering as other preparation mutations.
          const organisations = await tx.$queryRaw`SELECT "id" FROM "Organisation" WHERE "id" = ${values.organisationId} FOR UPDATE`;
          if (organisations.length !== 1 || organisations[0].id !== values.organisationId) abort("PREPARATION_UNAVAILABLE");
          await lockAuthority(tx, access); await authority(tx, access, authMethod, hashedAt);
          if (free) await lockFreeCashierScope(tx, free, abort);
          else {
            await tx.$queryRaw`SELECT "id" FROM "Subscription" WHERE "organisationId" = ${values.organisationId} FOR SHARE`;
            await tx.$queryRaw`SELECT "id" FROM "RewardEntitlementGrant" WHERE "organisationId" = ${values.organisationId} FOR SHARE`;
            await tx.$queryRaw`SELECT "id" FROM "RewardProgram" WHERE "organisationId" = ${values.organisationId} FOR SHARE`;
          }
          await tx.$queryRaw`SELECT "id" FROM "OrganisationMember" WHERE "organisationId" = ${values.organisationId} FOR SHARE`;
          const { organisation } = await eligibility(tx, values, hashedAt, free);
          const user = await tx.user.create({ data: { name: values.name, email: values.email, passwordHash, role: "VIEWER" },
            select: { id: true, name: true, email: true, role: true } });
          if (!id(user?.id) || user.name !== values.name || user.email !== values.email || user.role !== "VIEWER") abort("UNAVAILABLE");
          const member = await tx.organisationMember.create({ data: { organisationId: organisation.id, userId: user.id, role: "VIEWER" },
            select: { id: true, organisationId: true, userId: true, role: true } });
          if (!id(member?.id) || member.organisationId !== organisation.id || member.userId !== user.id || member.role !== "VIEWER") abort("UNAVAILABLE");
          await tx.auditLog.create({ data: { organisationId: organisation.id, actorUserId: access.userId, action: ACTION,
            entityType: "OrganisationMember", entityId: member.id,
            details: { userId: user.id, memberRole: "VIEWER", rewardsAccessGranted: false } } });
          const finalState = await scope(tx, organisation.id, hashedAt, free);
          await authority(tx, access, authMethod, hashedAt);
          if (free) checkFreeCashierScope(finalState.free, env, nowAt(hashedAt), abort);
          return { ok: true, organisation, cashier: { id: member.id, userId: user.id, name: user.name, email: user.email, role: "VIEWER" }, accessGranted: false };
        });
      } catch (error) {
        return denied(error instanceof CashierAbort ? error.code : error?.code === "P2002" ? "CONFLICT" : "UNAVAILABLE");
      }
    }
  });
}
