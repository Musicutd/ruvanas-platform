-- Local additive shopper-only payment history. No accounts, money, access or
-- registration are provisioned. Roll application code back without dropping
-- these tables: immutable evidence must survive rollback and merchant resets.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE public."RewardShopperBillingBinding" (
  "id" TEXT NOT NULL,
  "shopperId" TEXT NOT NULL,
  "source" VARCHAR(32) NOT NULL,
  "externalAccountRef" VARCHAR(191) NOT NULL,
  "historyStartsAt" TIMESTAMPTZ(3) NOT NULL,
  "ledgerVersion" INTEGER NOT NULL DEFAULT 0,
  "recordedByUserId" VARCHAR(191) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RewardShopperBillingBinding_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RewardShopperBillingBinding_identifiers_check" CHECK (
    public.ruvanas_rewards_identifier_valid("id") AND public.ruvanas_rewards_identifier_valid("shopperId") AND
    char_length("externalAccountRef") BETWEEN 1 AND 191 AND "externalAccountRef" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]*$' AND
    public.ruvanas_rewards_identifier_valid("recordedByUserId") AND "source" ~ '^[A-Z][A-Z0-9_]{1,31}$'),
  CONSTRAINT "RewardShopperBillingBinding_state_check" CHECK (
    "ledgerVersion" >= 0 AND isfinite("historyStartsAt") AND isfinite("createdAt") AND "historyStartsAt" <= "createdAt"),
  CONSTRAINT "RewardShopperBillingBinding_shopperId_fkey" FOREIGN KEY ("shopperId")
    REFERENCES public."RewardShopper"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "RewardShopperBillingBinding_shopperId_key" ON public."RewardShopperBillingBinding"("shopperId");
CREATE UNIQUE INDEX "RewardShopperBillingBinding_id_shopperId_key" ON public."RewardShopperBillingBinding"("id", "shopperId");
CREATE UNIQUE INDEX "RewardShopperBillingBinding_source_account_key" ON public."RewardShopperBillingBinding"("source", "externalAccountRef");

CREATE TABLE public."RewardShopperPaymentEvent" (
  "id" TEXT NOT NULL,
  "bindingId" TEXT NOT NULL,
  "shopperId" TEXT NOT NULL,
  "externalEventId" VARCHAR(191) NOT NULL,
  "paymentRef" VARCHAR(191) NOT NULL,
  "kind" VARCHAR(16) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "settledAt" TIMESTAMPTZ(3) NOT NULL,
  "originalPaymentEventId" TEXT,
  "payloadDigest" VARCHAR(64) NOT NULL,
  "recordedByUserId" VARCHAR(191) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RewardShopperPaymentEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RewardShopperPaymentEvent_identifiers_check" CHECK (
    public.ruvanas_rewards_identifier_valid("id") AND public.ruvanas_rewards_identifier_valid("bindingId") AND
    public.ruvanas_rewards_identifier_valid("shopperId") AND char_length("externalEventId") BETWEEN 1 AND 191 AND
    "externalEventId" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]*$' AND char_length("paymentRef") BETWEEN 1 AND 191 AND
    "paymentRef" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]*$' AND public.ruvanas_rewards_identifier_valid("recordedByUserId") AND
    ("originalPaymentEventId" IS NULL OR public.ruvanas_rewards_identifier_valid("originalPaymentEventId"))),
  CONSTRAINT "RewardShopperPaymentEvent_value_check" CHECK (
    "amountMinor" BETWEEN 1 AND 100000000 AND "currency" IN ('EUR', 'USD', 'GBP', 'CAD') AND "payloadDigest" ~ '^[a-f0-9]{64}$' AND
    (("kind" = 'PAYMENT' AND "originalPaymentEventId" IS NULL) OR ("kind" = 'REFUND' AND "originalPaymentEventId" IS NOT NULL))),
  CONSTRAINT "RewardShopperPaymentEvent_timestamp_check" CHECK (
    isfinite("settledAt") AND isfinite("createdAt") AND "settledAt" <= "createdAt"),
  CONSTRAINT "RewardShopperPaymentEvent_binding_shopper_fkey" FOREIGN KEY ("bindingId", "shopperId")
    REFERENCES public."RewardShopperBillingBinding"("id", "shopperId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "RewardShopperPaymentEvent_id_binding_shopper_key" ON public."RewardShopperPaymentEvent"("id", "bindingId", "shopperId");
CREATE UNIQUE INDEX "RewardShopperPaymentEvent_binding_external_key" ON public."RewardShopperPaymentEvent"("bindingId", "externalEventId");
CREATE UNIQUE INDEX "RewardShopperPaymentEvent_payment_ref_key" ON public."RewardShopperPaymentEvent"("bindingId", "paymentRef") WHERE "kind" = 'PAYMENT';
CREATE INDEX "RewardShopperPaymentEvent_binding_time_idx" ON public."RewardShopperPaymentEvent"("bindingId", "settledAt", "id");
CREATE INDEX "RewardShopperPaymentEvent_original_idx" ON public."RewardShopperPaymentEvent"("originalPaymentEventId", "bindingId", "shopperId");
ALTER TABLE public."RewardShopperPaymentEvent" ADD CONSTRAINT "RewardShopperPaymentEvent_original_scope_fkey"
  FOREIGN KEY ("originalPaymentEventId", "bindingId", "shopperId")
  REFERENCES public."RewardShopperPaymentEvent"("id", "bindingId", "shopperId") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE public."RewardShopperPaymentReconciliation" (
  "id" TEXT NOT NULL,
  "bindingId" TEXT NOT NULL,
  "shopperId" TEXT NOT NULL,
  "ledgerVersion" INTEGER NOT NULL,
  "through" TIMESTAMPTZ(3) NOT NULL,
  "sourceEventCount" INTEGER NOT NULL,
  "sourceDigest" VARCHAR(64) NOT NULL,
  "recordedByUserId" VARCHAR(191) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RewardShopperPaymentReconciliation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RewardShopperReconciliation_identifiers_check" CHECK (
    public.ruvanas_rewards_identifier_valid("id") AND public.ruvanas_rewards_identifier_valid("bindingId") AND
    public.ruvanas_rewards_identifier_valid("shopperId") AND public.ruvanas_rewards_identifier_valid("recordedByUserId")),
  CONSTRAINT "RewardShopperReconciliation_state_check" CHECK (
    "ledgerVersion" >= 0 AND "sourceEventCount" BETWEEN 0 AND 10000 AND "sourceDigest" ~ '^[a-f0-9]{64}$' AND
    isfinite("through") AND isfinite("createdAt") AND "through" <= "createdAt"),
  CONSTRAINT "RewardShopperReconciliation_binding_shopper_fkey" FOREIGN KEY ("bindingId", "shopperId")
    REFERENCES public."RewardShopperBillingBinding"("id", "shopperId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "RewardShopperReconciliation_version_cutoff_key" ON public."RewardShopperPaymentReconciliation"("bindingId", "ledgerVersion", "through");
CREATE INDEX "RewardShopperReconciliation_binding_time_idx" ON public."RewardShopperPaymentReconciliation"("bindingId", "createdAt", "id");

CREATE FUNCTION public.ruvanas_prevent_shopper_payment_evidence_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Shopper payment evidence is immutable';
END;
$$;

CREATE FUNCTION public.ruvanas_guard_shopper_billing_binding()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."ledgerVersion" <> 0 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Shopper ledger must start empty';
    END IF;
    RETURN NEW;
  END IF;
  -- Only the nested AFTER INSERT event trigger advances this projection.
  -- Every identity/provenance field stays immutable, including the creator.
  IF pg_trigger_depth() <> 2 OR (to_jsonb(NEW) - 'ledgerVersion') IS DISTINCT FROM (to_jsonb(OLD) - 'ledgerVersion') OR
     NEW."ledgerVersion"::bigint <> OLD."ledgerVersion"::bigint + 1 THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Shopper billing binding is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardShopperBinding_write_guard" BEFORE INSERT OR UPDATE ON public."RewardShopperBillingBinding"
FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_shopper_billing_binding();
CREATE TRIGGER "RewardShopperBinding_no_delete" BEFORE DELETE ON public."RewardShopperBillingBinding"
FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_shopper_payment_evidence_mutation();
CREATE TRIGGER "RewardShopperBinding_no_truncate" BEFORE TRUNCATE ON public."RewardShopperBillingBinding"
FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_shopper_payment_evidence_mutation();

CREATE FUNCTION public.ruvanas_guard_shopper_payment_insert()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  binding public."RewardShopperBillingBinding"%ROWTYPE;
  original public."RewardShopperPaymentEvent"%ROWTYPE;
  refunded BIGINT;
BEGIN
  SELECT * INTO binding FROM public."RewardShopperBillingBinding"
    WHERE "id" = NEW."bindingId" FOR UPDATE;
  IF NOT FOUND OR binding."shopperId" <> NEW."shopperId" OR NEW."settledAt" < binding."historyStartsAt" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Shopper payment binding or history is invalid';
  END IF;
  IF NEW."kind" = 'REFUND' THEN
    SELECT * INTO original FROM public."RewardShopperPaymentEvent"
      WHERE "id" = NEW."originalPaymentEventId" AND "bindingId" = NEW."bindingId" AND "shopperId" = NEW."shopperId";
    IF NOT FOUND OR original."kind" <> 'PAYMENT' OR original."currency" <> NEW."currency" OR
       original."paymentRef" <> NEW."paymentRef" OR NEW."settledAt" < original."settledAt" THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Shopper refund original is invalid';
    END IF;
    SELECT COALESCE(SUM("amountMinor"), 0) INTO refunded FROM public."RewardShopperPaymentEvent"
      WHERE "bindingId" = NEW."bindingId" AND "shopperId" = NEW."shopperId" AND "originalPaymentEventId" = original."id" AND "kind" = 'REFUND';
    IF refunded + NEW."amountMinor" > original."amountMinor" THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Shopper refund exceeds settled payment';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION public.ruvanas_advance_shopper_payment_ledger()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public."RewardShopperBillingBinding" SET "ledgerVersion" = "ledgerVersion" + 1
    WHERE "id" = NEW."bindingId" AND "shopperId" = NEW."shopperId";
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardShopperPaymentEvent_insert_guard" BEFORE INSERT ON public."RewardShopperPaymentEvent"
FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_shopper_payment_insert();
CREATE TRIGGER "RewardShopperPaymentEvent_advance" AFTER INSERT ON public."RewardShopperPaymentEvent"
FOR EACH ROW EXECUTE FUNCTION public.ruvanas_advance_shopper_payment_ledger();
CREATE TRIGGER "RewardShopperPaymentEvent_no_change" BEFORE UPDATE OR DELETE ON public."RewardShopperPaymentEvent"
FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_shopper_payment_evidence_mutation();
CREATE TRIGGER "RewardShopperPaymentEvent_no_truncate" BEFORE TRUNCATE ON public."RewardShopperPaymentEvent"
FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_shopper_payment_evidence_mutation();

CREATE FUNCTION public.ruvanas_guard_shopper_reconciliation_insert()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  binding public."RewardShopperBillingBinding"%ROWTYPE;
  recorded_count BIGINT;
BEGIN
  SELECT * INTO binding FROM public."RewardShopperBillingBinding"
    WHERE "id" = NEW."bindingId" FOR UPDATE;
  IF NOT FOUND OR binding."shopperId" <> NEW."shopperId" OR binding."ledgerVersion" <> NEW."ledgerVersion" OR
     NEW."through" < binding."historyStartsAt" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Shopper reconciliation is stale or out of scope';
  END IF;
  SELECT COUNT(*) INTO recorded_count FROM public."RewardShopperPaymentEvent"
    WHERE "bindingId" = NEW."bindingId" AND "shopperId" = NEW."shopperId" AND "settledAt" <= NEW."through";
  IF recorded_count <> NEW."sourceEventCount" THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Shopper reconciliation count is incomplete';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardShopperReconciliation_insert_guard" BEFORE INSERT ON public."RewardShopperPaymentReconciliation"
FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_shopper_reconciliation_insert();
CREATE TRIGGER "RewardShopperReconciliation_no_change" BEFORE UPDATE OR DELETE ON public."RewardShopperPaymentReconciliation"
FOR EACH ROW EXECUTE FUNCTION public.ruvanas_prevent_shopper_payment_evidence_mutation();
CREATE TRIGGER "RewardShopperReconciliation_no_truncate" BEFORE TRUNCATE ON public."RewardShopperPaymentReconciliation"
FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_prevent_shopper_payment_evidence_mutation();
COMMIT;
