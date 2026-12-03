-- Additive sandbox-only membership projection and immutable decision history.
-- No existing manual membership, account, credential, policy or payment is
-- rewritten. Rollback retains these tables and keeps the new policy disabled.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public."RewardShopperMembership"
  DROP CONSTRAINT "RewardShopperMembership_source_check",
  ADD CONSTRAINT "RewardShopperMembership_source_check"
    CHECK ("source" IN ('MANUAL_INTERNAL', 'STRIPE_TEST'));
CREATE UNIQUE INDEX "RewardShopperMembership_id_shopper_key"
  ON public."RewardShopperMembership"("id", "shopperId");
CREATE UNIQUE INDEX "RewardStripeCheckout_membership_scope_key"
  ON public."RewardShopperStripeCheckoutAttempt"("id", "bindingId", "shopperId", "subscriptionId");

CREATE TABLE public."RewardShopperStripeMembership" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "bindingId" TEXT NOT NULL UNIQUE,
  "shopperId" TEXT NOT NULL UNIQUE,
  "attemptId" TEXT NOT NULL UNIQUE,
  "membershipId" TEXT NOT NULL UNIQUE,
  "accountId" VARCHAR(191) NOT NULL,
  "customerId" VARCHAR(191) NOT NULL,
  "subscriptionId" VARCHAR(191) NOT NULL UNIQUE,
  "status" VARCHAR(32) NOT NULL,
  "paidFrom" TIMESTAMPTZ(3) NOT NULL,
  "paidThrough" TIMESTAMPTZ(3) NOT NULL,
  "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
  "cancelAt" TIMESTAMPTZ(3),
  "canceledAt" TIMESTAMPTZ(3),
  "endedAt" TIMESTAMPTZ(3),
  "providerObservedAt" TIMESTAMPTZ(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "RewardStripeMember_identifiers_check" CHECK (
    public.ruvanas_rewards_identifier_valid("id") AND
    public.ruvanas_rewards_identifier_valid("bindingId") AND
    public.ruvanas_rewards_identifier_valid("shopperId") AND
    public.ruvanas_rewards_identifier_valid("attemptId") AND
    public.ruvanas_rewards_identifier_valid("membershipId") AND
    "accountId" ~ '^acct_[A-Za-z0-9]+$' AND "customerId" ~ '^cus_[A-Za-z0-9]+$' AND
    "subscriptionId" ~ '^sub_[A-Za-z0-9]+$'),
  CONSTRAINT "RewardStripeMember_state_check" CHECK (
    "version" >= 0 AND "status" IN
      ('active','past_due','canceled','unpaid','paused','incomplete','incomplete_expired','trialing')),
  CONSTRAINT "RewardStripeMember_time_check" CHECK (
    isfinite("paidFrom") AND isfinite("paidThrough") AND "paidFrom" < "paidThrough" AND
    isfinite("providerObservedAt") AND isfinite("createdAt") AND isfinite("updatedAt") AND
    "providerObservedAt" <= "updatedAt" AND "createdAt" <= "updatedAt" AND
    ("cancelAt" IS NULL OR (isfinite("cancelAt") AND "cancelAt" >= "paidFrom")) AND
    ("canceledAt" IS NULL OR (isfinite("canceledAt") AND "canceledAt" <= "providerObservedAt")) AND
    ("endedAt" IS NULL OR (isfinite("endedAt") AND "endedAt" <= "providerObservedAt"))),
  CONSTRAINT "RewardStripeMember_binding_scope_fkey" FOREIGN KEY ("bindingId", "shopperId")
    REFERENCES public."RewardShopperStripeCustomerBinding"("id", "shopperId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "RewardStripeMember_attempt_scope_fkey" FOREIGN KEY ("attemptId", "bindingId", "shopperId", "subscriptionId")
    REFERENCES public."RewardShopperStripeCheckoutAttempt"("id", "bindingId", "shopperId", "subscriptionId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "RewardStripeMember_membership_scope_fkey" FOREIGN KEY ("membershipId", "shopperId")
    REFERENCES public."RewardShopperMembership"("id", "shopperId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE public."RewardShopperStripeMembershipEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "stateId" TEXT NOT NULL,
  "webhookEventId" TEXT NOT NULL UNIQUE,
  "eventType" VARCHAR(80) NOT NULL,
  "invoiceId" VARCHAR(191),
  "snapshotDigest" VARCHAR(64) NOT NULL,
  "effect" VARCHAR(32) NOT NULL,
  "previousVersion" INTEGER NOT NULL,
  "nextVersion" INTEGER NOT NULL,
  "observedAt" TIMESTAMPTZ(3) NOT NULL,
  "accessStartsAt" TIMESTAMPTZ(3) NOT NULL,
  "accessExpiresAt" TIMESTAMPTZ(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RewardStripeMemberEvent_identifiers_check" CHECK (
    public.ruvanas_rewards_identifier_valid("id") AND public.ruvanas_rewards_identifier_valid("stateId") AND
    public.ruvanas_rewards_identifier_valid("webhookEventId") AND
    "eventType" IN ('invoice.paid','invoice.payment_failed','invoice.payment_action_required',
      'customer.subscription.created','customer.subscription.updated','customer.subscription.deleted',
      'customer.subscription.paused','customer.subscription.resumed') AND
    ("invoiceId" IS NULL OR "invoiceId" ~ '^in_[A-Za-z0-9]+$') AND "snapshotDigest" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "RewardStripeMemberEvent_transition_check" CHECK (
    "previousVersion" >= -1 AND "nextVersion" >= 0 AND "nextVersion"::bigint = "previousVersion"::bigint + 1 AND
    "effect" IN ('ACTIVATED','RENEWED','CANCEL_SCHEDULED','ENDED','NO_CHANGE','PAYMENT_PENDING','TERMINAL_IGNORED') AND
    (("nextVersion" = 0 AND "effect" = 'ACTIVATED') OR ("nextVersion" > 0 AND "effect" <> 'ACTIVATED')) AND
    ("effect" NOT IN ('ACTIVATED','RENEWED') OR "invoiceId" IS NOT NULL)),
  CONSTRAINT "RewardStripeMemberEvent_time_check" CHECK (
    isfinite("observedAt") AND isfinite("createdAt") AND "observedAt" <= "createdAt" AND
    isfinite("accessStartsAt") AND isfinite("accessExpiresAt") AND "accessStartsAt" < "accessExpiresAt"),
  CONSTRAINT "RewardShopperStripeMembershipEvent_stateId_fkey" FOREIGN KEY ("stateId")
    REFERENCES public."RewardShopperStripeMembership"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "RewardShopperStripeMembershipEvent_webhookEventId_fkey" FOREIGN KEY ("webhookEventId")
    REFERENCES public."RewardShopperStripeWebhookEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "RewardStripeMemberEvent_state_version_key"
  ON public."RewardShopperStripeMembershipEvent"("stateId", "nextVersion");
CREATE INDEX "RewardStripeMemberEvent_state_created_idx"
  ON public."RewardShopperStripeMembershipEvent"("stateId", "createdAt");

-- Manual memberships preserve their existing write behaviour. Neither a
-- manually prepared pilot member nor a paid member may change provenance.
CREATE FUNCTION public.ruvanas_guard_stripe_membership_identity()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."source" = 'STRIPE_TEST' THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Paid membership history cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."source" = 'STRIPE_TEST' AND
      (NEW."status" <> 'ACTIVE' OR NEW."revokedAt" IS NOT NULL OR NEW."version" <> 1) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Paid membership must begin with verified active access';
    END IF;
  ELSIF OLD."source" = 'STRIPE_TEST' OR NEW."source" = 'STRIPE_TEST' THEN
    IF OLD."source" IS DISTINCT FROM NEW."source" OR OLD."id" IS DISTINCT FROM NEW."id" OR
       OLD."shopperId" IS DISTINCT FROM NEW."shopperId" OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt" OR
       NEW."version"::bigint <> OLD."version"::bigint + 1 OR NEW."updatedAt" < OLD."updatedAt" THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Paid membership identity or history cannot be replaced';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardStripeMember_identity_guard" BEFORE INSERT OR UPDATE OR DELETE ON public."RewardShopperMembership"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_stripe_membership_identity();

CREATE FUNCTION public.ruvanas_guard_stripe_membership_state()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."version" <> 0 OR NEW."status" <> 'active' OR NEW."endedAt" IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Stripe membership must begin with verified active access';
    END IF;
  ELSE
    IF (to_jsonb(NEW) - ARRAY['status','paidThrough','cancelAtPeriodEnd','cancelAt','canceledAt','endedAt','providerObservedAt','version','updatedAt']) IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['status','paidThrough','cancelAtPeriodEnd','cancelAt','canceledAt','endedAt','providerObservedAt','version','updatedAt']) OR
       NEW."version"::bigint <> OLD."version"::bigint + 1 OR NEW."providerObservedAt" < OLD."providerObservedAt" OR
       NEW."updatedAt" < OLD."updatedAt" OR NEW."paidThrough" < OLD."paidThrough" OR
       (OLD."status" IN ('canceled','incomplete_expired') AND NEW."status" <> OLD."status") OR
       (OLD."endedAt" IS NOT NULL AND NEW."endedAt" IS DISTINCT FROM OLD."endedAt") THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Stripe membership identity, ordering or terminal history cannot be replaced';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardStripeMember_state_guard" BEFORE INSERT OR UPDATE ON public."RewardShopperStripeMembership"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_stripe_membership_state();
CREATE TRIGGER "RewardStripeMember_no_delete" BEFORE DELETE ON public."RewardShopperStripeMembership"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();
CREATE TRIGGER "RewardStripeMember_no_truncate" BEFORE TRUNCATE ON public."RewardShopperStripeMembership"
  FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();
CREATE TRIGGER "RewardStripeMemberEvent_no_change" BEFORE UPDATE OR DELETE ON public."RewardShopperStripeMembershipEvent"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();
CREATE TRIGGER "RewardStripeMemberEvent_no_truncate" BEFORE TRUNCATE ON public."RewardShopperStripeMembershipEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();

-- Deferred checks permit member -> state -> decision -> processed receipt in
-- one transaction. An incomplete transaction cannot commit a paid grant.
CREATE FUNCTION public.ruvanas_check_stripe_membership_provenance()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE m public."RewardShopperMembership"; s public."RewardShopperStripeMembership";
        b public."RewardShopperStripeCustomerBinding"; a public."RewardShopperStripeCheckoutAttempt";
        e public."RewardShopperStripeMembershipEvent";
BEGIN
  SELECT * INTO m FROM public."RewardShopperMembership" WHERE "id" = NEW."id";
  IF NOT FOUND OR m."source" <> 'STRIPE_TEST' THEN RETURN NULL; END IF;
  SELECT * INTO s FROM public."RewardShopperStripeMembership" WHERE "membershipId" = m."id" AND "shopperId" = m."shopperId";
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Paid membership requires its same-shopper Stripe provenance';
  END IF;
  SELECT * INTO b FROM public."RewardShopperStripeCustomerBinding" WHERE "id" = s."bindingId";
  SELECT * INTO a FROM public."RewardShopperStripeCheckoutAttempt" WHERE "id" = s."attemptId";
  SELECT * INTO e FROM public."RewardShopperStripeMembershipEvent" WHERE "stateId" = s."id" AND "nextVersion" = s."version";
  IF e."id" IS NULL OR b."shopperId" IS DISTINCT FROM m."shopperId" OR b."accountId" IS DISTINCT FROM s."accountId" OR
     b."customerId" IS DISTINCT FROM s."customerId" OR a."status" IS DISTINCT FROM 'COMPLETE' OR
     a."subscriptionId" IS DISTINCT FROM s."subscriptionId" OR m."startsAt" < s."paidFrom" OR
     m."expiresAt" > s."paidThrough" OR m."startsAt" IS DISTINCT FROM e."accessStartsAt" OR
     m."expiresAt" IS DISTINCT FROM e."accessExpiresAt" OR
     (s."status" IN ('canceled','unpaid','paused','incomplete_expired') AND m."status" = 'ACTIVE') OR
     (s."status" IN ('canceled','incomplete_expired') AND m."revokedAt" IS NULL) OR
     (m."status" = 'ACTIVE' AND s."cancelAt" IS NOT NULL AND m."expiresAt" > s."cancelAt") THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Paid membership scope, paid bounds or latest decision differs';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "RewardStripeMember_provenance_required"
  AFTER INSERT OR UPDATE ON public."RewardShopperMembership" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_check_stripe_membership_provenance();

CREATE FUNCTION public.ruvanas_check_stripe_membership_decision()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE s public."RewardShopperStripeMembership"; e public."RewardShopperStripeMembershipEvent";
        w public."RewardShopperStripeWebhookEvent"; m public."RewardShopperMembership"; latest_version INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'RewardShopperStripeMembership' THEN
    s := NEW;
    SELECT * INTO e FROM public."RewardShopperStripeMembershipEvent" WHERE "stateId" = s."id" AND "nextVersion" = s."version";
    IF NOT FOUND OR e."observedAt" IS DISTINCT FROM s."providerObservedAt" OR
       e."accessStartsAt" < s."paidFrom" OR e."accessExpiresAt" > s."paidThrough" THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Every Stripe membership version needs its bounded immutable decision';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW."paidThrough" > OLD."paidThrough" AND e."effect" <> 'RENEWED' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'A longer paid period requires a renewal invoice decision';
    END IF;
  ELSE
    e := NEW;
    SELECT * INTO s FROM public."RewardShopperStripeMembership" WHERE "id" = e."stateId";
    IF NOT FOUND OR e."nextVersion" > s."version" OR e."accessStartsAt" < s."paidFrom" OR e."accessExpiresAt" > s."paidThrough" THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Membership decision is outside its saved projection';
    END IF;
  END IF;
  SELECT * INTO w FROM public."RewardShopperStripeWebhookEvent" WHERE "id" = e."webhookEventId";
  IF NOT FOUND OR w."accountId" IS DISTINCT FROM s."accountId" OR w."customerId" IS DISTINCT FROM s."customerId" OR
     w."attemptId" IS DISTINCT FROM s."attemptId" OR w."status" IS DISTINCT FROM 'PROCESSED' OR
     w."eventType" IS DISTINCT FROM e."eventType" OR w."processedAt" IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Membership decision requires its exact processed Stripe receipt';
  END IF;
  IF e."nextVersion" > 0 AND NOT EXISTS (
    SELECT 1 FROM public."RewardShopperStripeMembershipEvent" prior WHERE prior."stateId" = e."stateId" AND prior."nextVersion" = e."previousVersion"
      AND prior."observedAt" <= e."observedAt") THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Membership decision history must be contiguous and ordered';
  END IF;
  SELECT * INTO m FROM public."RewardShopperMembership" WHERE "id" = s."membershipId";
  IF m."source" IS DISTINCT FROM 'STRIPE_TEST' OR m."shopperId" IS DISTINCT FROM s."shopperId" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Stripe membership cannot adopt manual or foreign access';
  END IF;
  SELECT "version" INTO latest_version FROM public."RewardShopperStripeMembership" WHERE "id" = s."id";
  IF e."nextVersion" = latest_version AND (
     m."startsAt" IS DISTINCT FROM e."accessStartsAt" OR m."expiresAt" IS DISTINCT FROM e."accessExpiresAt" OR
     m."startsAt" < s."paidFrom" OR m."expiresAt" > s."paidThrough" OR
     (s."status" IN ('canceled','unpaid','paused','incomplete_expired') AND m."status" = 'ACTIVE') OR
     (s."status" IN ('canceled','incomplete_expired') AND m."revokedAt" IS NULL) OR
     (m."status" = 'ACTIVE' AND s."cancelAt" IS NOT NULL AND m."expiresAt" > s."cancelAt")) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Latest Stripe decision and member access must agree';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "RewardStripeMember_decision_required"
  AFTER INSERT OR UPDATE ON public."RewardShopperStripeMembership" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_check_stripe_membership_decision();
CREATE CONSTRAINT TRIGGER "RewardStripeMemberEvent_scope_required"
  AFTER INSERT ON public."RewardShopperStripeMembershipEvent" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_check_stripe_membership_decision();
COMMIT;
