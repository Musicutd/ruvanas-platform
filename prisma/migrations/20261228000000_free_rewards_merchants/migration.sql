-- Additive only: no existing radio, Rewards, shopper or billing row is changed.
-- Migration sequence follows the repository's existing future-dated history.
BEGIN;

CREATE TYPE "RewardMerchantStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'CLOSED');

CREATE TABLE "RewardMerchantParticipation" (
  "id" TEXT NOT NULL,
  "organisationId" TEXT NOT NULL,
  "status" "RewardMerchantStatus" NOT NULL DEFAULT 'PENDING',
  "policyVersion" INTEGER NOT NULL DEFAULT 1,
  "version" INTEGER NOT NULL DEFAULT 1,
  "startsAt" TIMESTAMPTZ(3) NOT NULL,
  "expiresAt" TIMESTAMPTZ(3),
  "revokedAt" TIMESTAMPTZ(3),
  "activeOffers" INTEGER NOT NULL,
  "locations" INTEGER NOT NULL,
  "staffSeats" INTEGER NOT NULL,
  "monthlyRedemptions" INTEGER NOT NULL,
  "analyticsRetentionDays" INTEGER NOT NULL,
  "exportEnabled" BOOLEAN NOT NULL,
  "brandingEnabled" BOOLEAN NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "RewardMerchantParticipation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RewardMerchantParticipation_org_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "RewardMerchantParticipation_valid" CHECK (
    "policyVersion" = 1 AND "version" BETWEEN 1 AND 2147483646 AND
    "activeOffers" BETWEEN 0 AND 1000000000 AND "locations" BETWEEN 0 AND 1000000000 AND
    "staffSeats" BETWEEN 0 AND 1000000000 AND "monthlyRedemptions" BETWEEN 0 AND 1000000000 AND
    "analyticsRetentionDays" BETWEEN 0 AND 1000000000 AND
    isfinite("startsAt") AND ("expiresAt" IS NULL OR (isfinite("expiresAt") AND "expiresAt" > "startsAt")) AND
    ("revokedAt" IS NULL OR isfinite("revokedAt")) AND
    isfinite("createdAt") AND isfinite("updatedAt") AND "updatedAt" >= "createdAt" AND
    (("status" IN ('PENDING', 'ACTIVE') AND "revokedAt" IS NULL) OR
     ("status" IN ('SUSPENDED', 'CLOSED') AND "revokedAt" IS NOT NULL))
  )
);
CREATE UNIQUE INDEX "RewardMerchantParticipation_organisationId_key" ON "RewardMerchantParticipation"("organisationId");
CREATE UNIQUE INDEX "RewardMerchantParticipation_id_organisationId_key" ON "RewardMerchantParticipation"("id", "organisationId");
CREATE INDEX "RewardMerchantParticipation_organisationId_status_idx" ON "RewardMerchantParticipation"("organisationId", "status");

CREATE TABLE "RewardMerchantParticipationAudit" (
  "id" TEXT NOT NULL,
  "organisationId" TEXT NOT NULL,
  "participationId" TEXT NOT NULL,
  "actorUserId" VARCHAR(191) NOT NULL,
  "action" VARCHAR(32) NOT NULL,
  "fromStatus" "RewardMerchantStatus",
  "toStatus" "RewardMerchantStatus" NOT NULL,
  "version" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RewardMerchantParticipationAudit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RewardMerchantAudit_org_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "RewardMerchantAudit_participation_fkey" FOREIGN KEY ("participationId", "organisationId") REFERENCES "RewardMerchantParticipation"("id", "organisationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "RewardMerchantAudit_valid" CHECK (
    "actorUserId" ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$' AND
    "version" BETWEEN 1 AND 2147483646 AND isfinite("createdAt") AND
    (("action" = 'PREPARED' AND "version" = 1 AND "fromStatus" IS NULL AND "toStatus" = 'PENDING') OR
     ("version" > 1 AND "fromStatus" IS NOT NULL AND
      (("action" = 'ACTIVATED' AND "toStatus" = 'ACTIVE' AND "fromStatus" IN ('PENDING', 'SUSPENDED')) OR
       ("action" = 'SUSPENDED' AND "toStatus" = 'SUSPENDED' AND "fromStatus" IN ('PENDING', 'ACTIVE')) OR
       ("action" = 'CLOSED' AND "toStatus" = 'CLOSED' AND "fromStatus" IN ('PENDING', 'ACTIVE', 'SUSPENDED')))))
  )
);
CREATE UNIQUE INDEX "RewardMerchantParticipationAudit_participationId_version_key" ON "RewardMerchantParticipationAudit"("participationId", "version");
CREATE INDEX "RewardMerchantAudit_org_time_idx" ON "RewardMerchantParticipationAudit"("organisationId", "createdAt", "id");

CREATE FUNCTION public.ruvanas_guard_reward_merchant_participation() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."version" <> 1 THEN
      RAISE EXCEPTION 'Merchant participation must be prepared before activation' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW."id" <> OLD."id" OR NEW."organisationId" <> OLD."organisationId" OR
       NEW."createdAt" <> OLD."createdAt" OR OLD."status" = 'CLOSED' OR
       NEW."version" <> OLD."version" + 1 OR NEW."status" = OLD."status" OR
       ROW(NEW."policyVersion", NEW."startsAt", NEW."expiresAt", NEW."activeOffers", NEW."locations",
         NEW."staffSeats", NEW."monthlyRedemptions", NEW."analyticsRetentionDays", NEW."exportEnabled", NEW."brandingEnabled")
         IS DISTINCT FROM ROW(OLD."policyVersion", OLD."startsAt", OLD."expiresAt", OLD."activeOffers", OLD."locations",
         OLD."staffSeats", OLD."monthlyRedemptions", OLD."analyticsRetentionDays", OLD."exportEnabled", OLD."brandingEnabled") THEN
      RAISE EXCEPTION 'Invalid merchant participation transition' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardMerchantParticipation_write_guard" BEFORE INSERT OR UPDATE ON "RewardMerchantParticipation"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_reward_merchant_participation();

CREATE FUNCTION public.ruvanas_prevent_reward_merchant_history_mutation() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Merchant participation history is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER "RewardMerchantParticipation_no_delete" BEFORE DELETE ON "RewardMerchantParticipation"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_reward_merchant_history_mutation();
CREATE TRIGGER "RewardMerchantParticipation_no_truncate" BEFORE TRUNCATE ON "RewardMerchantParticipation"
  FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_reward_merchant_history_mutation();
CREATE TRIGGER "RewardMerchantAudit_no_change" BEFORE UPDATE OR DELETE ON "RewardMerchantParticipationAudit"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_reward_merchant_history_mutation();
CREATE TRIGGER "RewardMerchantAudit_no_truncate" BEFORE TRUNCATE ON "RewardMerchantParticipationAudit"
  FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_reward_merchant_history_mutation();

-- Every version must have its exact immutable transition by commit. Existing
-- history stays intact during suspension/resume; no delete/recreate shortcuts.
CREATE FUNCTION public.ruvanas_check_reward_merchant_transition() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE prior_status "RewardMerchantStatus";
BEGIN
  IF TG_OP = 'UPDATE' THEN prior_status := OLD."status"; ELSE prior_status := NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM "RewardMerchantParticipationAudit" a
    WHERE a."participationId" = NEW."id" AND a."organisationId" = NEW."organisationId"
      AND a."version" = NEW."version" AND a."toStatus" = NEW."status"
      AND a."fromStatus" IS NOT DISTINCT FROM prior_status) THEN
    RAISE EXCEPTION 'Merchant participation requires transition evidence' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "RewardMerchantParticipation_evidence_required" AFTER INSERT OR UPDATE ON "RewardMerchantParticipation"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ruvanas_check_reward_merchant_transition();

CREATE FUNCTION public.ruvanas_check_reward_merchant_audit() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "RewardMerchantParticipation" p
    WHERE p."id" = NEW."participationId" AND p."organisationId" = NEW."organisationId"
      AND p."version" >= NEW."version" AND
      (p."version" <> NEW."version" OR p."status" = NEW."toStatus")) THEN
    RAISE EXCEPTION 'Merchant transition evidence cannot precede its decision' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "RewardMerchantAudit_decision_required" AFTER INSERT ON "RewardMerchantParticipationAudit"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ruvanas_check_reward_merchant_audit();

COMMIT;
