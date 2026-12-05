-- Additive audit and guarded recovery. Existing rows/audits remain unchanged.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
CREATE TABLE public."RewardShopperStripeExpiredCheckoutRecovery" (
 "id" TEXT PRIMARY KEY, "attemptId" TEXT NOT NULL UNIQUE,
 "attemptVersion" INTEGER NOT NULL CHECK ("attemptVersion">=0),
 "actorUserId" VARCHAR(191) NOT NULL, "actorSessionId" VARCHAR(191) NOT NULL,
 "organisationId" VARCHAR(191) NOT NULL, "accountId" VARCHAR(191) NOT NULL, "customerId" VARCHAR(191) NOT NULL,
 "providerSessionId" VARCHAR(191) NOT NULL UNIQUE CHECK ("providerSessionId" ~ '^cs_test_[A-Za-z0-9]{1,160}$'),
 "intentDigest" VARCHAR(64) NOT NULL CHECK ("intentDigest" ~ '^[a-f0-9]{64}$'),
 "reasonCode" VARCHAR(64) NOT NULL CHECK ("reasonCode"='VERIFIED_EXPIRED_UNPAID_SESSION'),
 "evidenceDigest" VARCHAR(64) NOT NULL CHECK ("evidenceDigest" ~ '^[a-f0-9]{64}$'),
 "observedAt" TIMESTAMPTZ(3) NOT NULL, "closedAt" TIMESTAMPTZ(3) NOT NULL,
 CHECK (isfinite("observedAt") AND isfinite("closedAt") AND "closedAt">="observedAt" AND "closedAt"<"observedAt"+interval '30 seconds'),
 FOREIGN KEY ("attemptId") REFERENCES public."RewardShopperStripeCheckoutAttempt"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE FUNCTION public.ruvanas_guard_expired_checkout_recovery_insert() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a public."RewardShopperStripeCheckoutAttempt"; b public."RewardShopperStripeCustomerBinding";
BEGIN
 SELECT * INTO a FROM public."RewardShopperStripeCheckoutAttempt" WHERE "id"=NEW."attemptId" FOR UPDATE;
 SELECT * INTO b FROM public."RewardShopperStripeCustomerBinding" WHERE "id"=a."bindingId" FOR UPDATE;
 IF a."id" IS NULL OR a."status" NOT IN ('CREATING','REVIEW_REQUIRED') OR a."version"<>NEW."attemptVersion" OR
    a."providerSessionId" IS NOT NULL OR a."subscriptionId" IS NOT NULL OR a."paymentStatus" IS NOT NULL OR
    NEW."observedAt"<a."expiresAt"+interval '1 hour' OR NEW."closedAt"<a."updatedAt" OR
    b."accountId"<>NEW."accountId" OR b."customerId"<>NEW."customerId" OR
    NOT EXISTS (SELECT 1 FROM public."RewardShopperSetup" s WHERE s."shopperId"=a."shopperId" AND s."organisationId"=NEW."organisationId") OR
    NOT EXISTS (SELECT 1 FROM public."Session" s JOIN public."User" u ON u."id"=s."userId" WHERE s."id"=NEW."actorSessionId" AND
      u."id"=NEW."actorUserId" AND u."role"='SUPER_ADMIN' AND s."revokedAt" IS NULL AND (s."expiresAt" AT TIME ZONE 'UTC')>NEW."closedAt") OR
    EXISTS (SELECT 1 FROM public."RewardShopperMembership" WHERE "shopperId"=a."shopperId") OR
    EXISTS (SELECT 1 FROM public."RewardShopperStripeMembership" WHERE "shopperId"=a."shopperId") OR
    EXISTS (SELECT 1 FROM public."RewardShopperPaymentEvent" WHERE "shopperId"=a."shopperId") OR
    EXISTS (SELECT 1 FROM public."RewardShopperStripeWebhookEvent" WHERE "attemptId"=a."id" OR ("accountId"=b."accountId" AND "customerId"=b."customerId")) THEN
   RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Expired-session recovery preconditions failed';
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER "RewardExpiredCheckoutRecovery_insert_guard" BEFORE INSERT ON public."RewardShopperStripeExpiredCheckoutRecovery"
 FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_expired_checkout_recovery_insert();
CREATE TRIGGER "RewardExpiredCheckoutRecovery_no_change" BEFORE UPDATE OR DELETE ON public."RewardShopperStripeExpiredCheckoutRecovery"
 FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();
CREATE TRIGGER "RewardExpiredCheckoutRecovery_no_truncate" BEFORE TRUNCATE ON public."RewardShopperStripeExpiredCheckoutRecovery"
 FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();

CREATE OR REPLACE FUNCTION public.ruvanas_guard_stripe_checkout_attempt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW."status"<>'CREATING' OR NEW."version"<>0 OR NEW."providerSessionId" IS NOT NULL OR NEW."subscriptionId" IS NOT NULL OR NEW."paymentStatus" IS NOT NULL THEN
     RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Checkout intent must start unsubmitted';
   END IF;
   RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['status','paymentStatus','providerSessionId','subscriptionId','version','updatedAt']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['status','paymentStatus','providerSessionId','subscriptionId','version','updatedAt']) OR
    NEW."version"::bigint<>OLD."version"::bigint+1 OR NEW."updatedAt"<OLD."updatedAt" OR
    (OLD."providerSessionId" IS NOT NULL AND NEW."providerSessionId" IS DISTINCT FROM OLD."providerSessionId") OR
    (OLD."subscriptionId" IS NOT NULL AND NEW."subscriptionId" IS DISTINCT FROM OLD."subscriptionId") OR
    OLD."status"='CLOSED_NO_SESSION' OR
    (OLD."status"='EXPIRED' AND EXISTS (SELECT 1 FROM public."RewardShopperStripeExpiredCheckoutRecovery" r WHERE r."attemptId"=OLD."id")) OR
    (OLD."status"='REVIEW_REQUIRED' AND NEW."status"='EXPIRED' AND NOT EXISTS (
      SELECT 1 FROM public."RewardShopperStripeExpiredCheckoutRecovery" r WHERE r."attemptId"=OLD."id" AND r."attemptVersion"=OLD."version" AND
        r."providerSessionId"=NEW."providerSessionId" AND r."closedAt"=NEW."updatedAt" AND NEW."paymentStatus"='unpaid' AND NEW."subscriptionId" IS NULL)) OR
    (OLD."status"='EXPIRED' AND NEW."status"<>OLD."status") OR
    (OLD."status"='REVIEW_REQUIRED' AND NEW."status" NOT IN ('REVIEW_REQUIRED','CLOSED_NO_SESSION','EXPIRED')) OR
    (OLD."status"='COMPLETE' AND NEW."status" NOT IN ('COMPLETE','REVIEW_REQUIRED')) OR
    (OLD."status"='OPEN' AND NEW."status"='CREATING') OR
    (NEW."status"='CLOSED_NO_SESSION' AND (OLD."status"<>'REVIEW_REQUIRED' OR NOT EXISTS (
      SELECT 1 FROM public."RewardShopperStripeCheckoutReconciliation" r WHERE r."attemptId"=OLD."id" AND r."attemptVersion"=OLD."version" AND r."closedAt"=NEW."updatedAt"))) THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Checkout intent or terminal state cannot be replaced';
 END IF;
 RETURN NEW;
END; $$;

CREATE FUNCTION public.ruvanas_check_expired_checkout_recovery_pair() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a public."RewardShopperStripeCheckoutAttempt"; r public."RewardShopperStripeExpiredCheckoutRecovery";
BEGIN
 SELECT * INTO a FROM public."RewardShopperStripeCheckoutAttempt" WHERE "id"=NEW."attemptId";
 SELECT * INTO r FROM public."RewardShopperStripeExpiredCheckoutRecovery" WHERE "attemptId"=NEW."attemptId";
 IF a."status"<>'EXPIRED' OR a."providerSessionId" IS DISTINCT FROM r."providerSessionId" OR a."subscriptionId" IS NOT NULL OR a."paymentStatus" IS DISTINCT FROM 'unpaid' OR a."version"<>r."attemptVersion"+1 OR a."updatedAt"<>r."closedAt" THEN
   RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Reconciliation and terminal attempt must commit together';
 END IF;
 RETURN NULL;
END; $$;
CREATE CONSTRAINT TRIGGER "RewardExpiredCheckoutRecovery_pair_guard" AFTER INSERT ON public."RewardShopperStripeExpiredCheckoutRecovery"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ruvanas_check_expired_checkout_recovery_pair();
COMMIT;
