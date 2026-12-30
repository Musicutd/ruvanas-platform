import bcrypt from "bcryptjs";
import { runSerializableTransaction } from "../transaction-retry.mjs";
import { rewardIdSchema, rewardLimitsSchema } from "./contracts.mjs";
import { PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { readFreeShopperRenewalPolicy } from "./free-shopper-renewal-contracts.mjs";
import { readPilotAdminPolicy } from "./pilot-admin-contracts.mjs";
import { readPilotPreviewPolicy } from "./pilot-preview-policy.mjs";
import { COMPLIMENTARY_SLOTS } from "./complimentary-term.mjs";
import { FREE_MERCHANT_SETUP_LIMITS, MERCHANT_PAGE_SIZE, merchantListQuery, freeMerchantSetupSchema, freeMerchantSetupDenied,
  authorizeFreeMerchantSetup } from "./free-merchant-setup-contracts.mjs";

const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const validId = value => rewardIdSchema.safeParse(value).success;
const slugOf = value => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
class Denial extends Error { constructor(code) { super("Merchant preparation declined."); this.code = code; } }
const abort = code => { throw new Denial(code); };
const limitsOf = row => Object.fromEntries(Object.keys(FREE_MERCHANT_SETUP_LIMITS).map(key => [key, row[key]]));
export const freeMerchantSetupSelect = Object.freeze({ id: true, organisationId: true, status: true,
  policyVersion: true, version: true, startsAt: true, expiresAt: true, revokedAt: true,
  ...Object.fromEntries(Object.keys(FREE_MERCHANT_SETUP_LIMITS).map(key => [key, true])) });
function safeParticipation(row) {
  if (!validId(row?.id) || !validId(row?.organisationId) || row.policyVersion !== 1 ||
    !Number.isInteger(row.version) || row.version < 1 || row.version > 2_147_483_646 || !["PENDING", "ACTIVE", "SUSPENDED", "CLOSED"].includes(row.status) ||
    !finite(row.startsAt) || row.expiresAt !== null && (!finite(row.expiresAt) || row.expiresAt <= row.startsAt) ||
    row.revokedAt !== null && !finite(row.revokedAt) ||
    ["PENDING", "ACTIVE"].includes(row.status) !== (row.revokedAt === null) ||
    !rewardLimitsSchema.safeParse(limitsOf(row)).success) abort("UNAVAILABLE");
  return { id: row.id, organisationId: row.organisationId, status: row.status, version: row.version,
    policyVersion: row.policyVersion, startsAt: row.startsAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null, limits: limitsOf(row) };
}

async function readMerchantPage(db, { q, status, page: requested }) {
  // Prisma's PostgreSQL contains filter uses ILIKE. Treat the admin's text literally.
  const text = { contains: q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" };
  const locations = { status: { in: ["ACTIVE", "PAUSED"] }, correctionsFacility: { is: null },
    ...(q && { OR: [{ name: text }, { city: text }] }) };
  const where = {
    ...(status && { status }),
    ...(q && { OR: [{ organisationId: q }, { organisation: { name: text } },
      { organisation: { locations: { some: locations } } }] })
  };
  // Count and page share a snapshot. A status change can remove the last match on a page.
  return db.$transaction(async tx => {
    const total = await tx.rewardMerchantParticipation.count({ where });
    const page = Math.min(requested, Math.max(1, Math.ceil(total / MERCHANT_PAGE_SIZE)));
    const rows = await tx.rewardMerchantParticipation.findMany({
      where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * MERCHANT_PAGE_SIZE, take: MERCHANT_PAGE_SIZE,
      select: { ...freeMerchantSetupSelect,
        // A revoked place stays allocated. Never load member identities in this list.
        _count: { select: { complimentaryMemberships: true } },
        organisation: { select: { name: true, slug: true, rewardProgram: { select: { status: true, networkOptIn: true } },
          locations: { where: locations, orderBy: { id: "asc" }, take: 2, select: { name: true, city: true } }
        } }
      }
    });
    return { rows, page, total };
  }, { isolationLevel: "RepeatableRead" });
}

/** Platform preparation only. No global flag, radio subscription, billing,
 * zone, player, channel, shopper or invitation is created or modified. */
export function createFreeMerchantSetupService({ db, loadSession, env = {}, clock = () => new Date(),
  hashPassword = (password, cost) => bcrypt.hash(password, cost) } = {}) {
  function nowAt(earliest) {
    const now = clock();
    if (!finite(now) || earliest && now < earliest) abort("UNAVAILABLE");
    return new Date(now);
  }
  async function identity() {
    const started = nowAt(), session = await loadSession();
    const access = authorizeFreeMerchantSetup(session, started, env);
    if (!access.ok) abort(access.code);
    return { ...access, authMethod: session.authMethod, started };
  }
  async function authorize(client, access) {
    const session = await client.session.findUnique({ where: { id: access.sessionId }, select: PILOT_PREPARATION_SESSION_SELECT });
    const result = authorizeFreeMerchantSetup(session, nowAt(access.started), env);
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
    await authorize(tx, access);
  }
  async function lockProgram(tx, organisationId, timezone) {
    const organisations = await tx.$queryRaw`SELECT "id" FROM "Organisation" WHERE "id" = ${organisationId} FOR UPDATE`;
    if (organisations.length !== 1 || organisations[0].id !== organisationId) abort("LOCATION_UNAVAILABLE");
    // The program row is the common serialization lock for every Rewards
    // mutation, including the first participation insert and suspension.
    if (timezone) await tx.rewardProgram.upsert({ where: { organisationId }, update: {},
      create: { organisationId, status: "DISABLED", timezone }, select: { id: true } });
    const programs = await tx.$queryRaw`SELECT "id" FROM "RewardProgram" WHERE "organisationId" = ${organisationId} FOR UPDATE`;
    if (programs.length !== 1 || !validId(programs[0].id)) abort("CONFLICT");
    return programs[0].id;
  }
  async function uniqueIdentity(client, values, slug) {
    const email = { equals: values.ownerEmail, mode: "insensitive" };
    const [user, credential, invitation, shopperSetup, organisation] = await Promise.all([
      client.user.findFirst({ where: { email }, select: { id: true } }),
      client.rewardShopperCredential.findFirst({ where: { emailCanonical: email }, select: { shopperId: true } }),
      client.rewardShopperInvitation.findFirst({ where: { emailCanonical: email }, select: { shopperId: true } }),
      client.rewardShopperSetup.findFirst({ where: { emailCanonical: email }, select: { shopperId: true } }),
      client.organisation.findFirst({ where: { slug: { equals: slug, mode: "insensitive" } }, select: { id: true } })
    ]);
    if (user || credential || invitation || shopperSetup) abort("EMAIL_EXISTS");
    if (organisation) abort("SLUG_EXISTS");
  }
  async function audit(tx, row, access, action, fromStatus) {
    await tx.rewardMerchantParticipationAudit.create({ data: { organisationId: row.organisationId,
      participationId: row.id, actorUserId: access.userId, action, fromStatus,
      toStatus: row.status, version: row.version, createdAt: nowAt(access.started) } });
  }
  async function prepare(tx, organisationId, access) {
    if (await tx.rewardMerchantParticipation.findUnique({ where: { organisationId }, select: { id: true } })) abort("CONFLICT");
    // Row locks alone do not refresh a waiting Serializable transaction's
    // snapshot. Advance both existing lock tuples without changing any saved
    // value: queued legacy device/Rewards operations then retry after 40001
    // and observe this first participation instead of stale legacy authority.
    const organisations = await tx.$queryRaw`UPDATE "Organisation" SET "updatedAt" = "updatedAt"
      WHERE "id" = ${organisationId} RETURNING "id"`;
    const programs = await tx.$queryRaw`UPDATE "RewardProgram" SET "updatedAt" = "updatedAt"
      WHERE "organisationId" = ${organisationId} RETURNING "id"`;
    if (organisations.length !== 1 || organisations[0].id !== organisationId || programs.length !== 1 || !validId(programs[0].id)) abort("CONFLICT");
    const row = await tx.rewardMerchantParticipation.create({ data: { organisationId,
      status: "PENDING", policyVersion: 1, version: 1, startsAt: nowAt(access.started), expiresAt: null,
      revokedAt: null, ...FREE_MERCHANT_SETUP_LIMITS }, select: freeMerchantSetupSelect });
    if (row.organisationId !== organisationId || row.status !== "PENDING" || row.version !== 1) abort("UNAVAILABLE");
    safeParticipation(row);
    await audit(tx, row, access, "PREPARED", null);
    return row;
  }
  async function programState(client, organisationId) {
    const program = await client.rewardProgram.findUnique({ where: { organisationId }, select: { id: true, organisationId: true, status: true, networkOptIn: true } });
    if (!validId(program?.id) || program.organisationId !== organisationId || typeof program.networkOptIn !== "boolean") abort("UNAVAILABLE");
    return program;
  }
  async function eligibleExistingOwner(tx, organisationId) {
    await tx.$queryRaw`SELECT m."id" FROM "OrganisationMember" m JOIN "User" u ON u."id" = m."userId"
      WHERE m."organisationId" = ${organisationId} AND m."role" = 'OWNER' FOR SHARE OF m, u`;
    const owner = await tx.organisationMember.findFirst({ where: { organisationId, role: "OWNER",
      user: { role: "OWNER", privatePreviewAccess: { is: null } } }, select: { id: true, organisationId: true } });
    if (!owner || !validId(owner.id) || owner.organisationId !== organisationId) abort("OWNER_UNAVAILABLE");
  }
  async function activationCapacity(tx, row, now) {
    const [locations, activeLocation, offers, staff] = await Promise.all([
      tx.location.count({ where: { organisationId: row.organisationId, status: { in: ["ACTIVE", "PAUSED"] }, correctionsFacility: { is: null } } }),
      tx.location.findFirst({ where: { organisationId: row.organisationId, status: "ACTIVE", correctionsFacility: { is: null } }, select: { id: true } }),
      tx.rewardOffer.count({ where: { organisationId: row.organisationId, state: { in: ["PUBLISHED", "PAUSED"] }, publishedEndsAt: { gt: now } } }),
      tx.rewardStaffGrant.findMany({ where: { organisationId: row.organisationId, revokedAt: null, expiresAt: { gt: now } },
        select: { organisationMemberId: true }, distinct: ["organisationMemberId"], take: Math.min(row.staffSeats, 1000) + 1 })
    ]);
    if (![locations, offers].every(value => Number.isSafeInteger(value) && value >= 0) || !Array.isArray(staff)) abort("UNAVAILABLE");
    if (locations < 1 || !validId(activeLocation?.id)) abort("LOCATION_UNAVAILABLE");
    if (locations > row.locations || offers > row.activeOffers || staff.length > row.staffSeats || staff.length > 1000) abort("LIMIT_REACHED");
  }
  return Object.freeze({
    async list(query = {}) {
      try {
        const access = await identity(); await authorize(db, access);
        const parsed = merchantListQuery.safeParse(query);
        if (!parsed.success) abort("INVALID_REQUEST");
        const { rows, page, total } = await readMerchantPage(db, parsed.data);
        // Navigation hints only. Cashier setup and publication independently
        // recheck the selected shop and current authority on each request.
        const closed = readFreeShopperRenewalPolicy(env);
        const pilot = access.authMethod === "PREVIEW_PASSWORD" ? readPilotPreviewPolicy(env) : readPilotAdminPolicy(env);
        const candidates = rows.filter(row => row.status === "ACTIVE" && closed.organisationIds.includes(row.organisationId));
        const origins = candidates.length ? await db.auditLog.findMany({
          where: { organisationId: { in: candidates.map(row => row.organisationId) },
            action: "FREE_REWARDS_MERCHANT_PREPARED", entityType: "Organisation" },
          select: { organisationId: true, entityId: true, details: true }, take: candidates.length + 1
        }) : [];
        const now = nowAt(access.started);
        const merchants = rows.map(row => {
          const program = row.organisation?.rewardProgram;
          const complimentaryAssigned = row._count.complimentaryMemberships;
          if (typeof program?.networkOptIn !== "boolean" || !Number.isInteger(complimentaryAssigned) ||
            complimentaryAssigned < 0 || complimentaryAssigned > COMPLIMENTARY_SLOTS) abort("UNAVAILABLE");
          const active = row.status === "ACTIVE" && program.status === "ACTIVE" && row.startsAt <= now && (!row.expiresAt || row.expiresAt > now);
          const preparation = active && closed.organisationIds.includes(row.organisationId);
          const matched = origins.filter(entry => entry.organisationId === row.organisationId);
          const origin = matched[0];
          return { ...safeParticipation(row), name: row.organisation.name, slug: row.organisation.slug, networkOptIn: program.networkOptIn,
            complimentaryAssigned, locations: row.organisation.locations.map(({ name, city }) => ({ name, city })),
            onboarding: {
              prepareCashier: preparation && matched.length === 1 && origin.entityId === row.organisationId &&
                origin.details?.participationId === row.id && origin.details.audioChanged === false,
              reviewPilot: active && pilot.enabled && pilot.organisationIds.includes(row.organisationId),
              prepareShopper: preparation,
              manageComplimentary: row.status !== "PENDING"
            } };
        });
        await authorize(db, access);
        return { ok: true, merchants, page, pageSize: MERCHANT_PAGE_SIZE, total, policy: FREE_MERCHANT_SETUP_LIMITS };
      } catch (error) { return freeMerchantSetupDenied(error instanceof Denial ? error.code : "UNAVAILABLE"); }
    },
    async run(input) {
      try {
        const access = await identity(); await authorize(db, access);
        const parsed = freeMerchantSetupSchema.safeParse(input);
        if (!parsed.success) abort("INVALID_REQUEST");
        const values = parsed.data;
        let passwordHash, slug;
        if (values.operation === "create") {
          slug = values.slug ?? slugOf(values.name);
          if (!slug || !slugOf(values.locationName)) abort("INVALID_REQUEST");
          await uniqueIdentity(db, values, slug); await authorize(db, access);
          passwordHash = await hashPassword(values.password, 12);
          if (typeof passwordHash !== "string" || !/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(passwordHash)) abort("UNAVAILABLE");
        }
        return await runSerializableTransaction(db, async tx => {
          await lockAdmin(tx, access);
          let organisation, row, owner, location;
          if (values.operation === "create") {
            await uniqueIdentity(tx, values, slug);
            owner = await tx.user.create({ data: { name: values.ownerName, email: values.ownerEmail, passwordHash, role: "OWNER" }, select: { id: true } });
            organisation = await tx.organisation.create({ data: { name: values.name, slug }, select: { id: true, name: true, slug: true } });
            if (!validId(owner?.id) || !validId(organisation?.id)) abort("UNAVAILABLE");
            await tx.organisationMember.create({ data: { userId: owner.id, organisationId: organisation.id, role: "OWNER" } });
            await lockProgram(tx, organisation.id, values.timezone);
            row = await prepare(tx, organisation.id, access);
            location = await tx.location.create({ data: { organisationId: organisation.id, name: values.locationName,
              slug: slugOf(values.locationName), timezone: values.timezone, city: values.city, countryCode: values.countryCode,
              status: "ACTIVE" }, select: { id: true } });
            if (!validId(location?.id)) abort("UNAVAILABLE");
            await tx.auditLog.create({ data: { organisationId: organisation.id, actorUserId: access.userId,
              action: "FREE_REWARDS_MERCHANT_PREPARED", entityType: "Organisation", entityId: organisation.id,
              details: { ownerUserId: owner.id, locationId: location.id, participationId: row.id, audioChanged: false } } });
          } else {
            if (values.operation === "prepareExisting") {
              location = await tx.location.findFirst({ where: { id: values.locationId, organisationId: values.organisationId,
                status: "ACTIVE", correctionsFacility: { is: null } }, select: { id: true, timezone: true } });
              if (!location || location.id !== values.locationId) abort("LOCATION_UNAVAILABLE");
              await lockProgram(tx, values.organisationId, location.timezone);
              const locations = await tx.$queryRaw`SELECT "id" FROM "Location" WHERE "id" = ${values.locationId}
                AND "organisationId" = ${values.organisationId} AND "status" = 'ACTIVE' FOR SHARE`;
              if (locations.length !== 1 || locations[0].id !== values.locationId) abort("LOCATION_UNAVAILABLE");
              await eligibleExistingOwner(tx, values.organisationId);
              row = await prepare(tx, values.organisationId, access);
            } else {
              const programId = await lockProgram(tx, values.organisationId);
              await tx.$queryRaw`SELECT "id" FROM "RewardMerchantParticipation" WHERE "organisationId" = ${values.organisationId} FOR UPDATE`;
              row = await tx.rewardMerchantParticipation.findUnique({ where: { organisationId: values.organisationId }, select: freeMerchantSetupSelect });
              safeParticipation(row);
              if (values.operation === "setDiscoveryConsent") {
                const now = nowAt(access.started), program = await programState(tx, values.organisationId);
                if (row.organisationId !== values.organisationId || row.version !== values.expectedVersion || row.status !== "ACTIVE" ||
                  row.revokedAt !== null || row.startsAt > now || row.expiresAt !== null && row.expiresAt <= now || program.status !== "ACTIVE" ||
                  program.networkOptIn !== values.expectedNetworkOptIn || program.networkOptIn === values.networkOptIn) abort("CONFLICT");
                await eligibleExistingOwner(tx, row.organisationId);
                await tx.rewardProgram.update({ where: { id: programId }, data: { networkOptIn: values.networkOptIn } });
                await tx.auditLog.create({ data: { organisationId: row.organisationId, actorUserId: access.userId,
                  action: "FREE_REWARDS_DISCOVERY_CONSENT_CHANGED", entityType: "RewardProgram", entityId: programId,
                  details: { participationId: row.id, participationVersion: row.version, previousNetworkOptIn: program.networkOptIn,
                    networkOptIn: values.networkOptIn, publishesShop: false } } });
              } else {
              if (row.organisationId !== values.organisationId || row.version !== values.expectedVersion || row.status === "CLOSED" || row.status === values.status ||
                values.status === "SUSPENDED" && row.status !== "ACTIVE") abort("CONFLICT");
              const previous = row.status, now = nowAt(access.started);
              if (values.status === "ACTIVE") {
                if (!["PENDING", "SUSPENDED"].includes(previous) || row.startsAt > now || row.expiresAt !== null && row.expiresAt <= now) abort("CONFLICT");
                await eligibleExistingOwner(tx, row.organisationId);
                await activationCapacity(tx, row, now);
              }
              const updated = await tx.rewardMerchantParticipation.updateMany({ where: { id: row.id, organisationId: row.organisationId,
                version: row.version, status: previous }, data: { status: values.status, version: { increment: 1 },
                revokedAt: values.status === "ACTIVE" ? null : now } });
              if (updated.count !== 1) abort("CONFLICT");
              await tx.rewardProgram.update({ where: { id: programId }, data: {
                status: values.status === "ACTIVE" ? "ACTIVE" : values.status === "CLOSED" ? "DISABLED" : "PAUSED" } });
              row = { ...row, status: values.status, version: row.version + 1, revokedAt: values.status === "ACTIVE" ? null : now };
              await audit(tx, row, access, values.status === "ACTIVE" ? "ACTIVATED" : values.status, previous);
              }
            }
            organisation = await tx.organisation.findUnique({ where: { id: values.organisationId }, select: { id: true, name: true, slug: true } });
            if (organisation?.id !== values.organisationId) abort("UNAVAILABLE");
          }
          const program = await programState(tx, row.organisationId);
          await authorize(tx, access);
          return { ok: true, merchant: { ...safeParticipation(row), name: organisation.name, slug: organisation.slug, networkOptIn: program.networkOptIn },
            ownerId: owner?.id ?? null, locationId: location?.id ?? null };
        });
      } catch (error) { return freeMerchantSetupDenied(error instanceof Denial ? error.code : error?.code === "P2002" ? "CONFLICT" : "UNAVAILABLE"); }
    }
  });
}
