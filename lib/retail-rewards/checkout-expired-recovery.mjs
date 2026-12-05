import { z } from "zod";
import { createHash } from "node:crypto";
import { rewardIdSchema as id } from "./contracts.mjs";
import { PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { loadPreparedPilotScope } from "./prepared-pilot-scope.mjs";
import { authorizeUnpaidShopperPreparationSession, unpaidShopperPreparationIsClosed } from "./unpaid-shopper-preparation-contracts.mjs";
import { readUnpaidShopperStripePreparationConfig } from "./unpaid-shopper-stripe-preparation-provider.mjs";

import { validateExpiredCheckoutRecoveryEvidence } from "./checkout-expired-recovery-provider.mjs";

export const EXPIRED_SESSION_COOLING_OFF_MS = 60 * 60_000;
export const expiredCheckoutRecoveryInput = z.object({ organisationId: id, shopperId: id, attemptId: id,
  sessionId: z.string().regex(/^cs_test_[A-Za-z0-9]{1,160}$/), expectedVersion: z.number().int().min(0).max(2147483646), confirmClose: z.literal(true) }).strict();
const finite = value => value instanceof Date && Number.isFinite(+value);
class Rejected extends Error { constructor(code) { super("Reconciliation declined."); this.code = code; } }
const deny = code => { throw new Rejected(code); };
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const intent = row => Object.fromEntries(Object.entries(row).filter(([k]) => !["status","updatedAt","version","providerSessionId","paymentStatus"].includes(k)));

// Trusted server/maintenance service only; no public route or gate bypass.
// Provider inspection is outside the serializable write transaction, never retried
// as a write. Any changed authority, intent, policy or expiring proof rolls back.
export function createExpiredCheckoutRecovery({ db, env = {}, loadSession, provider, clock = () => new Date(), loadScope = loadPreparedPilotScope } = {}) {
  function now(earliest) {
    if (!unpaidShopperPreparationIsClosed(env) || env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS !== undefined) deny("NOT_CLOSED");
    const at = clock(); if (!finite(at) || earliest && at < earliest) deny("UNAVAILABLE"); return new Date(at);
  }
  async function authority(client, expected, earliest) {
    const session = expected ? await client.session.findUnique({ where: { id: expected.sessionId }, select: PILOT_PREPARATION_SESSION_SELECT }) : await loadSession();
    const access = authorizeUnpaidShopperPreparationSession(session, now(earliest), env);
    if (!access.ok || expected && !same(access, expected)) deny("AUTH_REQUIRED"); return access;
  }
  async function inspect(client, input, config, at) {
    const row = await client.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: input.attemptId } });
    const binding = row && await client.rewardShopperStripeCustomerBinding.findUnique({ where: { id: row.bindingId } });
    const setup = await client.rewardShopperSetup.findUnique({ where: { shopperId: input.shopperId } });
    if (!row || row.id !== input.attemptId || row.shopperId !== input.shopperId || !binding || binding.id !== row.bindingId || binding.shopperId !== row.shopperId || binding.accountId !== config.accountId ||
        !setup || setup.organisationId !== input.organisationId || row.priceId !== config.priceId || row.productId !== config.productId ||
        row.currency !== config.currency || row.unitAmountMinor !== config.unitAmountMinor) deny("SCOPE_MISMATCH");
    const prepared = await loadScope(client, input.organisationId, at, deny);
    if (prepared?.state?.grant?.revokedAt !== null || !prepared.setups.some(s => s.shopperId === input.shopperId)) deny("SCOPE_MISMATCH");
    if (row.subscriptionId !== null || !finite(row.createdAt) || !finite(row.expiresAt) ||
        (row.status === "EXPIRED" ? row.providerSessionId !== input.sessionId || row.paymentStatus !== "unpaid" : row.providerSessionId !== null || row.paymentStatus !== null) ||
        +at - +row.expiresAt < EXPIRED_SESSION_COOLING_OFF_MS) deny("REVIEW_REQUIRED");
    for (const model of ["rewardShopperMembership", "rewardShopperStripeMembership", "rewardShopperPaymentEvent"]) {
      if (await client[model].count({ where: { shopperId: row.shopperId } }) !== 0) deny("REVIEW_REQUIRED");
    }
    if (await client.rewardShopperStripeWebhookEvent.count({ where: { OR: [{ attemptId: row.id }, { accountId: config.accountId, customerId: binding.customerId }] } }) !== 0) deny("REVIEW_REQUIRED");
    return { row, binding };
  }
  return Object.freeze({ async recoverExpired(input, { dryRun = false } = {}) {
    try {
      const started = now(), access = await authority(db, null, started);
      const parsed = expiredCheckoutRecoveryInput.safeParse(input); if (!parsed.success) deny("INVALID_REQUEST");
      input = parsed.data;
      const config = readUnpaidShopperStripePreparationConfig(env); if (!config) deny("UNAVAILABLE");
      const initial = await inspect(db, input, config, now(started));
      // Replays remain authenticated and scoped, but never re-observe Stripe or
      // update the historical disposition. The old request key stays terminal.
      if (initial.row.status === "EXPIRED") {
        const saved = await db.rewardShopperStripeExpiredCheckoutRecovery.findUnique({ where: { attemptId: input.attemptId } });
        if (!saved || saved.attemptVersion !== input.expectedVersion || initial.row.version !== input.expectedVersion + 1 ||
            saved.providerSessionId !== input.sessionId || saved.accountId !== config.accountId || saved.customerId !== initial.binding.customerId ||
            saved.organisationId !== input.organisationId || saved.reasonCode !== "VERIFIED_EXPIRED_UNPAID_SESSION" ||
            saved.intentDigest !== createHash("sha256").update(JSON.stringify(intent(initial.row))).digest("hex")) deny("CONFLICT");
        await authority(db, access, started);
        return { ok:true, attemptId:input.attemptId, status:"EXPIRED", replayed:true, membershipChanged:false };
      }
      if (!["CREATING","REVIEW_REQUIRED"].includes(initial.row.status) || initial.row.version !== input.expectedVersion) deny("CONFLICT");
      const observed = await provider.inspectExpiredSession({ customerId: initial.binding.customerId, sessionId: input.sessionId, attemptId: input.attemptId, createdAt: initial.row.createdAt, expiresAt: initial.row.expiresAt });
      const evidence = observed?.ok && observed.evidence;
      const proof = () => {
        const current = readUnpaidShopperStripePreparationConfig(env);
        if (!same(current, config)) deny("UNAVAILABLE");
        const value = validateExpiredCheckoutRecoveryEvidence(evidence, { env, config, customerId: initial.binding.customerId, sessionId: input.sessionId, attemptId: input.attemptId, createdAt: initial.row.createdAt, expiresAt: initial.row.expiresAt, now: now(started) });
        if (!value || Date.parse(value.verifiedAt) < +initial.row.expiresAt + EXPIRED_SESSION_COOLING_OFF_MS) deny("EVIDENCE_UNAVAILABLE");
        return value;
      };
      proof(); await authority(db, access, started);
      return await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "Organisation" WHERE "id"=${input.organisationId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id"=${access.userId} FOR SHARE`;
        await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id"=${access.sessionId} FOR SHARE`;
        await tx.$queryRaw`SELECT "userId" FROM "PrivatePreviewAccess" WHERE "userId"=${access.userId} FOR SHARE`;
        await tx.$queryRaw`SELECT p."id" FROM "EnterpriseSecurityPolicy" p JOIN "Session" s ON s."activeOrganisationId"=p."organisationId" WHERE s."id"=${access.sessionId} FOR SHARE OF p`;
        await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id"=${input.shopperId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "shopperId" FROM "RewardShopperSetup" WHERE "shopperId"=${input.shopperId} FOR SHARE`;
        await tx.$queryRaw`SELECT "id" FROM "RewardShopperStripeCustomerBinding" WHERE "id"=${initial.binding.id} FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "RewardShopperStripeCheckoutAttempt" WHERE "id"=${input.attemptId} FOR UPDATE`;
        await authority(tx, access, started);
        const fresh = await inspect(tx, input, config, now(started));
        if (!same(fresh, initial)) deny("CONFLICT");
        const verified = proof(), at = now(started);
        if (dryRun) {
          proof(); await authority(tx, access, started);
          return {ok:true,attemptId:input.attemptId,status:initial.row.status,dryRun:true,membershipChanged:false};
        }
        const details = { attemptId:input.attemptId, attemptVersion:input.expectedVersion, accountId:config.accountId,
          customerId:initial.binding.customerId, organisationId:input.organisationId, observedAt:verified.verifiedAt,
          providerSessionId:input.sessionId, intentDigest:createHash("sha256").update(JSON.stringify(intent(initial.row))).digest("hex"),
          reasonCode:"VERIFIED_EXPIRED_UNPAID_SESSION" };
        await tx.rewardShopperStripeExpiredCheckoutRecovery.create({ data:{ ...details, observedAt:new Date(details.observedAt), closedAt:at,
          actorUserId:access.userId, actorSessionId:access.sessionId, evidenceDigest:createHash("sha256").update(JSON.stringify(details)).digest("hex") } });
        const changed = await tx.rewardShopperStripeCheckoutAttempt.updateMany({ where:{id:input.attemptId,version:input.expectedVersion,status:initial.row.status,
          providerSessionId:null,subscriptionId:null,paymentStatus:null},data:{status:"EXPIRED",providerSessionId:input.sessionId,paymentStatus:"unpaid",version:{increment:1},updatedAt:at} });
        if (changed.count !== 1) deny("CONFLICT");
        const saved = await tx.rewardShopperStripeCheckoutAttempt.findUnique({where:{id:input.attemptId}});
        if (!same(intent(saved),intent(initial.row)) || saved.status !== "EXPIRED" || saved.providerSessionId !== input.sessionId || saved.paymentStatus !== "unpaid" || saved.version !== input.expectedVersion+1) deny("CONFLICT");
        proof(); await authority(tx, access, started);
        return {ok:true,attemptId:input.attemptId,status:"EXPIRED",replayed:false,membershipChanged:false};
      }, {isolationLevel:"Serializable",timeout:10_000});
    } catch (error) { return {ok:false,code:error instanceof Rejected ? error.code : "UNAVAILABLE"}; }
  } });
}
