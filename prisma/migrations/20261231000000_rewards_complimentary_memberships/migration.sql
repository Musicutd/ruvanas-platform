-- Launch grants are opt-in. Existing shopper, merchant and payment rows stay intact.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- shopperId is already the setup primary key. This composite key lets grants
-- retain the original shop's immutable email reservation, even after revocation.
CREATE UNIQUE INDEX "RewardShopperSetup_shopperId_organisationId_key"
  ON public."RewardShopperSetup"("shopperId", "organisationId");

-- Midnight Europe/Malta on each 21 March, with an exclusive end.
ALTER TABLE public."RewardShopperMembership"
  DROP CONSTRAINT "RewardShopperMembership_source_check",
  ADD CONSTRAINT "RewardShopperMembership_source_check"
    CHECK ("source" IN ('MANUAL_INTERNAL', 'STRIPE_TEST', 'COMPLIMENTARY')),
  ADD CONSTRAINT "RewardShopperMembership_complimentary_term_check" CHECK (
    "source" <> 'COMPLIMENTARY' OR (
      "startsAt" = TIMESTAMPTZ '2027-03-20 23:00:00+00' AND
      "expiresAt" = TIMESTAMPTZ '2028-03-20 23:00:00+00' AND
      (("version" = 1 AND "status" = 'ACTIVE' AND "revokedAt" IS NULL) OR
       ("version" = 2 AND "status" = 'DISABLED' AND "revokedAt" IS NOT NULL))
    )
  );

CREATE TABLE public."RewardComplimentaryMembership" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "organisationId" TEXT NOT NULL,
  "participationId" TEXT NOT NULL,
  "slot" INTEGER NOT NULL,
  "shopperId" TEXT NOT NULL UNIQUE,
  "membershipId" TEXT NOT NULL UNIQUE,
  "createdByUserId" VARCHAR(191) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMPTZ(3),
  "revokedByUserId" VARCHAR(191),
  CONSTRAINT "RewardComplimentary_slot_check" CHECK ("slot" BETWEEN 1 AND 5),
  CONSTRAINT "RewardComplimentary_identity_check" CHECK (
    public.ruvanas_rewards_identifier_valid("id") AND
    public.ruvanas_rewards_identifier_valid("createdByUserId") AND
    ("revokedByUserId" IS NULL OR public.ruvanas_rewards_identifier_valid("revokedByUserId"))
  ),
  CONSTRAINT "RewardComplimentary_revocation_check" CHECK (
    isfinite("createdAt") AND ("revokedAt" IS NULL) = ("revokedByUserId" IS NULL) AND
    ("revokedAt" IS NULL OR (isfinite("revokedAt") AND "revokedAt" >= "createdAt"))
  ),
  FOREIGN KEY ("organisationId") REFERENCES public."Organisation"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "RewardComplimentary_participation_fkey" FOREIGN KEY ("participationId", "organisationId")
    REFERENCES public."RewardMerchantParticipation"("id", "organisationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY ("shopperId") REFERENCES public."RewardShopper"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "RewardComplimentary_setup_fkey" FOREIGN KEY ("shopperId", "organisationId")
    REFERENCES public."RewardShopperSetup"("shopperId", "organisationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "RewardComplimentary_membership_fkey" FOREIGN KEY ("membershipId", "shopperId")
    REFERENCES public."RewardShopperMembership"("id", "shopperId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
-- Revoked grants remain in this index. Concurrent assignments cannot reuse a slot.
CREATE UNIQUE INDEX "RewardComplimentaryMembership_organisationId_slot_key"
  ON public."RewardComplimentaryMembership"("organisationId", "slot");
-- Prisma requires the full keys on one-to-one composite relations.
CREATE UNIQUE INDEX "RewardComplimentaryMembership_shopperId_organisationId_key"
  ON public."RewardComplimentaryMembership"("shopperId", "organisationId");
CREATE UNIQUE INDEX "RewardComplimentaryMembership_membershipId_shopperId_key"
  ON public."RewardComplimentaryMembership"("membershipId", "shopperId");

CREATE FUNCTION public.ruvanas_guard_complimentary_grant()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'Complimentary membership slots cannot be released' USING ERRCODE = '23514';
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW."revokedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'A complimentary grant must start unrevoked' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."revokedAt" IS NOT NULL OR NEW."revokedAt" IS NULL OR
    (to_jsonb(NEW) - ARRAY['revokedAt', 'revokedByUserId']) IS DISTINCT FROM
    (to_jsonb(OLD) - ARRAY['revokedAt', 'revokedByUserId']) THEN
    RAISE EXCEPTION 'A complimentary grant can only be revoked once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardComplimentary_grant_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON public."RewardComplimentaryMembership"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_complimentary_grant();
CREATE TRIGGER "RewardComplimentary_no_truncate"
  BEFORE TRUNCATE ON public."RewardComplimentaryMembership"
  FOR EACH STATEMENT EXECUTE FUNCTION public.ruvanas_guard_complimentary_grant();

-- Never convert a legacy membership into a grant or convert a grant to another source.
CREATE FUNCTION public.ruvanas_guard_complimentary_membership()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."source" = 'COMPLIMENTARY' AND NEW."version" <> 1 THEN
      RAISE EXCEPTION 'A complimentary membership must start active' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD."source" = 'COMPLIMENTARY' OR NEW."source" = 'COMPLIMENTARY' THEN
    IF OLD."version" <> 1 OR NEW."version" <> 2 OR
       ROW(NEW."source", NEW."id", NEW."shopperId", NEW."createdAt") IS DISTINCT FROM
       ROW(OLD."source", OLD."id", OLD."shopperId", OLD."createdAt") THEN
      RAISE EXCEPTION 'A complimentary membership can only be revoked once' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "RewardComplimentary_member_guard"
  BEFORE INSERT OR UPDATE ON public."RewardShopperMembership"
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_guard_complimentary_membership();

-- Both directions are checked at commit. A transaction can create the membership
-- first or revoke the grant first, but the two records must agree at the end.
CREATE FUNCTION public.ruvanas_check_complimentary_membership()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE member_id TEXT;
BEGIN
  IF TG_TABLE_NAME = 'RewardShopperMembership' THEN
    member_id := NEW."id";
  ELSE
    member_id := NEW."membershipId";
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."RewardShopperMembership" m
    JOIN public."RewardComplimentaryMembership" g
      ON g."membershipId" = m."id" AND g."shopperId" = m."shopperId"
    WHERE m."id" = member_id AND m."source" = 'COMPLIMENTARY'
      AND m."revokedAt" IS NOT DISTINCT FROM g."revokedAt"
  ) THEN
    RAISE EXCEPTION 'Complimentary membership and grant must agree' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "RewardComplimentary_grant_required"
  AFTER INSERT OR UPDATE ON public."RewardShopperMembership" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."source" = 'COMPLIMENTARY')
  EXECUTE FUNCTION public.ruvanas_check_complimentary_membership();
CREATE CONSTRAINT TRIGGER "RewardComplimentary_member_required"
  AFTER INSERT OR UPDATE ON public."RewardComplimentaryMembership" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ruvanas_check_complimentary_membership();

COMMIT;
