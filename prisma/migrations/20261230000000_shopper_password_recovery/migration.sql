-- New table only. No account, password, session, entitlement or feature flag changes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE "RewardShopperPasswordReset" (
  "shopperId" TEXT PRIMARY KEY REFERENCES "RewardShopperCredential"("shopperId")
    ON DELETE CASCADE ON UPDATE RESTRICT,
  "tokenHash" VARCHAR(64) NOT NULL,
  "binding" VARCHAR(64) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "RewardShopperPasswordReset_digest_check" CHECK (
    "tokenHash" ~ '^[0-9a-f]{64}$' AND "binding" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "RewardShopperPasswordReset_window_check" CHECK (
    isfinite("createdAt") AND isfinite("expiresAt") AND "expiresAt" > "createdAt"
    AND "expiresAt" <= "createdAt" + interval '30 minutes'
  )
);
CREATE UNIQUE INDEX "RewardShopperPasswordReset_tokenHash_key" ON "RewardShopperPasswordReset"("tokenHash");

COMMIT;
