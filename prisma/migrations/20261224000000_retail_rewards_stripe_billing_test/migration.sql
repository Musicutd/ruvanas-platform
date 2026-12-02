-- Additive, test-only Checkout intent and signed-event receipt persistence.
-- No accounts, Stripe requests, paid access, feature flags or registration are
-- created. Application rollback leaves these audit-bearing tables intact.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE public."RewardShopperStripeCustomerBinding" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "shopperId" TEXT NOT NULL UNIQUE,
  "accountId" VARCHAR(191) NOT NULL,
  "customerId" VARCHAR(191) NOT NULL,
  "createdByUserId" VARCHAR(191) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RewardStripeCustomer_identifiers_check" CHECK (
    public.ruvanas_rewards_identifier_valid("id") AND public.ruvanas_rewards_identifier_valid("shopperId") AND
    public.ruvanas_rewards_identifier_valid("createdByUserId") AND "accountId" ~ '^acct_[A-Za-z0-9]+$' AND
    "customerId" ~ '^cus_[A-Za-z0-9]+$' AND isfinite("createdAt")),
  CONSTRAINT "RewardShopperStripeCustomerBinding_shopperId_fkey" FOREIGN KEY ("shopperId")
    REFERENCES public."RewardShopper"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "RewardStripeCustomer_id_shopper_key" ON public."RewardShopperStripeCustomerBinding"("id", "shopperId");
CREATE UNIQUE INDEX "RewardStripeCustomer_account_customer_key" ON public."RewardShopperStripeCustomerBinding"("accountId", "customerId");

CREATE TABLE public."RewardShopperStripeCheckoutAttempt" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "bindingId" TEXT NOT NULL,
  "shopperId" TEXT NOT NULL,
  "requestKey" VARCHAR(80) NOT NULL,
  "priceId" VARCHAR(191) NOT NULL,
  "productId" VARCHAR(191) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "unitAmountMinor" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "providerSessionId" VARCHAR(191),
  "subscriptionId" VARCHAR(191),
  "status" VARCHAR(32) NOT NULL DEFAULT 'CREATING',
  "paymentStatus" VARCHAR(32),
  "version" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "RewardStripeCheckout_identifiers_check" CHECK (
    public.ruvanas_rewards_identifier_valid("id") AND public.ruvanas_rewards_identifier_valid("bindingId") AND
    public.ruvanas_rewards_identifier_valid("shopperId") AND "requestKey" ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$' AND
    "priceId" ~ '^price_[A-Za-z0-9]+$' AND "productId" ~ '^prod_[A-Za-z0-9]+$' AND
    ("providerSessionId" IS NULL OR "providerSessionId" ~ '^cs_test_[A-Za-z0-9]+$') AND
    ("subscriptionId" IS NULL OR "subscriptionId" ~ '^sub_[A-Za-z0-9]+$')),
  CONSTRAINT "RewardStripeCheckout_value_check" CHECK (
    "unitAmountMinor" BETWEEN 1 AND 100000000 AND "currency" IN ('EUR','USD','GBP') AND "version" >= 0 AND
    "status" IN ('CREATING','OPEN','COMPLETE','EXPIRED','REVIEW_REQUIRED') AND
    ("paymentStatus" IS NULL OR "paymentStatus" IN ('paid','unpaid','no_payment_required'))),
  CONSTRAINT "RewardStripeCheckout_time_check" CHECK (
    isfinite("createdAt") AND isfinite("expiresAt") AND isfinite("updatedAt") AND "expiresAt" > "createdAt" AND "updatedAt" >= "createdAt"),
  CONSTRAINT "RewardStripeCheckout_state_check" CHECK (
    ("status" NOT IN ('OPEN','COMPLETE','EXPIRED') OR "providerSessionId" IS NOT NULL) AND
    ("status" <> 'COMPLETE' OR "subscriptionId" IS NOT NULL)),
  CONSTRAINT "RewardStripeCheckout_binding_shopper_fkey" FOREIGN KEY ("bindingId", "shopperId")
    REFERENCES public."RewardShopperStripeCustomerBinding"("id", "shopperId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "RewardStripeCheckout_binding_request_key" ON public."RewardShopperStripeCheckoutAttempt"("bindingId", "requestKey");
CREATE UNIQUE INDEX "RewardShopperStripeCheckoutAttempt_providerSessionId_key" ON public."RewardShopperStripeCheckoutAttempt"("providerSessionId");
CREATE UNIQUE INDEX "RewardShopperStripeCheckoutAttempt_subscriptionId_key" ON public."RewardShopperStripeCheckoutAttempt"("subscriptionId");
CREATE UNIQUE INDEX "RewardStripeCheckout_single_outstanding_key" ON public."RewardShopperStripeCheckoutAttempt"("bindingId")
  WHERE "status" IN ('CREATING','OPEN','COMPLETE','REVIEW_REQUIRED');
CREATE INDEX "RewardStripeCheckout_binding_created_idx" ON public."RewardShopperStripeCheckoutAttempt"("bindingId", "createdAt");

CREATE TABLE public."RewardShopperStripeWebhookEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "accountId" VARCHAR(191) NOT NULL,
  "eventId" VARCHAR(191) NOT NULL,
  "eventType" VARCHAR(80) NOT NULL,
  "objectId" VARCHAR(191),
  "customerId" VARCHAR(191),
  "payloadDigest" VARCHAR(64) NOT NULL,
  "providerCreatedAt" TIMESTAMPTZ(3) NOT NULL,
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  "attemptId" TEXT,
  "processedAt" TIMESTAMPTZ(3),
  "reasonCode" VARCHAR(64),
  CONSTRAINT "RewardStripeWebhook_identifiers_check" CHECK (
    public.ruvanas_rewards_identifier_valid("id") AND "accountId" ~ '^acct_[A-Za-z0-9]+$' AND
    "eventId" ~ '^evt_[A-Za-z0-9]+$' AND "eventType" ~ '^[a-z][a-z0-9_.]{1,79}$' AND
    ("objectId" IS NULL OR "objectId" ~ '^[A-Za-z][A-Za-z0-9_]{1,190}$') AND
    ("customerId" IS NULL OR "customerId" ~ '^cus_[A-Za-z0-9]+$') AND
    "payloadDigest" ~ '^[a-f0-9]{64}$' AND
    ("attemptId" IS NULL OR public.ruvanas_rewards_identifier_valid("attemptId")) AND
    ("reasonCode" IS NULL OR "reasonCode" ~ '^[A-Z][A-Z0-9_]{0,63}$')),
  CONSTRAINT "RewardStripeWebhook_checkout_envelope_check" CHECK (
    "eventType" NOT IN ('checkout.session.completed','checkout.session.expired','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed') OR
    ("objectId" IS NOT NULL AND "objectId" ~ '^cs_test_[A-Za-z0-9]+$' AND "customerId" IS NOT NULL)),
  CONSTRAINT "RewardStripeWebhook_state_check" CHECK (
    "status" IN ('PENDING','PROCESSED','IGNORED','REVIEW_REQUIRED') AND
    (("status" = 'PENDING' AND "processedAt" IS NULL AND "reasonCode" IS NULL) OR
     ("status" <> 'PENDING' AND "processedAt" IS NOT NULL AND "reasonCode" IS NOT NULL))),
  CONSTRAINT "RewardStripeWebhook_time_check" CHECK (
    isfinite("providerCreatedAt") AND isfinite("receivedAt") AND "providerCreatedAt" <= "receivedAt" AND
    ("processedAt" IS NULL OR (isfinite("processedAt") AND "processedAt" >= "receivedAt"))),
  CONSTRAINT "RewardShopperStripeWebhookEvent_attemptId_fkey" FOREIGN KEY ("attemptId")
    REFERENCES public."RewardShopperStripeCheckoutAttempt"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "RewardStripeWebhook_account_event_key" ON public."RewardShopperStripeWebhookEvent"("accountId", "eventId");
CREATE INDEX "RewardStripeWebhook_status_received_idx" ON public."RewardShopperStripeWebhookEvent"("status", "receivedAt");

CREATE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Stripe billing history is immutable';
END;
$$;
CREATE TRIGGER "RewardStripeCustomer_no_change" BEFORE UPDATE OR DELETE ON public."RewardShopperStripeCustomerBinding"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();
CREATE TRIGGER "RewardStripeCustomer_no_truncate" BEFORE TRUNCATE ON public."RewardShopperStripeCustomerBinding"
  FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();

CREATE FUNCTION public.ruvanas_guard_stripe_checkout_attempt()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'CREATING' OR NEW."version" <> 0 OR NEW."providerSessionId" IS NOT NULL OR
       NEW."subscriptionId" IS NOT NULL OR NEW."paymentStatus" IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Checkout intent must start unsubmitted';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status','paymentStatus','providerSessionId','subscriptionId','version','updatedAt']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status','paymentStatus','providerSessionId','subscriptionId','version','updatedAt']) OR
     NEW."version"::bigint <> OLD."version"::bigint + 1 OR NEW."updatedAt" < OLD."updatedAt" OR
     (OLD."providerSessionId" IS NOT NULL AND NEW."providerSessionId" IS DISTINCT FROM OLD."providerSessionId") OR
     (OLD."subscriptionId" IS NOT NULL AND NEW."subscriptionId" IS DISTINCT FROM OLD."subscriptionId") OR
     (OLD."status" IN ('EXPIRED','REVIEW_REQUIRED') AND NEW."status" <> OLD."status") OR
     (OLD."status" = 'COMPLETE' AND NEW."status" NOT IN ('COMPLETE','REVIEW_REQUIRED')) OR
     (OLD."status" = 'OPEN' AND NEW."status" = 'CREATING') THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Checkout intent or terminal state cannot be replaced';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardStripeCheckout_write_guard" BEFORE INSERT OR UPDATE ON public."RewardShopperStripeCheckoutAttempt"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_stripe_checkout_attempt();
CREATE TRIGGER "RewardStripeCheckout_no_delete" BEFORE DELETE ON public."RewardShopperStripeCheckoutAttempt"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();
CREATE TRIGGER "RewardStripeCheckout_no_truncate" BEFORE TRUNCATE ON public."RewardShopperStripeCheckoutAttempt"
  FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();

CREATE FUNCTION public.ruvanas_guard_stripe_webhook_event()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE binding_account TEXT; binding_customer TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' OR NEW."attemptId" IS NOT NULL OR NEW."processedAt" IS NOT NULL OR NEW."reasonCode" IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Webhook receipt must start pending';
    END IF;
  ELSE
    IF (to_jsonb(NEW) - ARRAY['status','attemptId','processedAt','reasonCode']) IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['status','attemptId','processedAt','reasonCode']) OR OLD."status" <> 'PENDING' OR
       NEW."status" = 'PENDING' THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Webhook envelope and completed outcome are immutable';
    END IF;
  END IF;
  IF NEW."attemptId" IS NOT NULL THEN
    SELECT b."accountId", b."customerId" INTO binding_account, binding_customer
      FROM public."RewardShopperStripeCheckoutAttempt" a
      JOIN public."RewardShopperStripeCustomerBinding" b ON b."id" = a."bindingId" AND b."shopperId" = a."shopperId"
      WHERE a."id" = NEW."attemptId";
    IF NOT FOUND OR binding_account IS DISTINCT FROM NEW."accountId" OR binding_customer IS DISTINCT FROM NEW."customerId" THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Webhook attempt account or customer differs';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardStripeWebhook_write_guard" BEFORE INSERT OR UPDATE ON public."RewardShopperStripeWebhookEvent"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_stripe_webhook_event();
CREATE TRIGGER "RewardStripeWebhook_no_delete" BEFORE DELETE ON public."RewardShopperStripeWebhookEvent"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();
CREATE TRIGGER "RewardStripeWebhook_no_truncate" BEFORE TRUNCATE ON public."RewardShopperStripeWebhookEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_stripe_billing_history_mutation();
COMMIT;
