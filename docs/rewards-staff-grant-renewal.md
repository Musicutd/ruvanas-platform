# Renewal after a cashier rehearsal

Local change, 29 November 2026, based on website release `846fe63`. This work does not deploy, enable Rewards, open registration, renew a hosted account or operate either encoder.

## Problem and result

Renewal previously refused any `RewardStaffGrant` row. A completed cashier rehearsal therefore prevented another renewal even after its grant had expired or been revoked. Removing those records would lose useful history and is not a permitted workaround.

The renewal service now accepts valid, definitively closed staff history in the exact pilot organisation. It changes no staff grant, member role, staff audit event, receipt, wallet entry or quota. The existing updates remain the entitlement expiry, shopper membership expiry/version and one append-only `PILOT_ACCESS_RENEWED` event.

An expired grant is closed at its exact expiry. A valid revocation at or before the operation's time also closes a grant, including a cancelled future reservation. Current or future unrevoked grants still block renewal. A disabled user, inactive location or empty capacity does not establish that staff authority is closed.

## Guards and concurrency

- Validate each row's IDs, tenant, scope, capability set and finite time window through the existing staff-grant contract. Validate creation/update timestamps and reject future revocation timestamps, including on expired rows.
- Read only the selected organisation, with a 1,000-row maximum. Fail closed on invalid, duplicate or excessive history.
- Include the stable ID-sorted history in the reviewed fingerprint and renewal audit's existing after-state digest. Changed, added or removed history requires a fresh review; unchanged history permits an exact idempotent retry.
- Omit the history projection when empty, retaining the previous zero-staff fingerprint format. No new audit metadata fields or schema changes are required.
- Retain the existing Serializable transaction and shared programme lock. Lock exact scoped staff rows for share before the write snapshot and compare their IDs with the loaded rows. A committed existing-row change while renewal waits forces retry and revalidation. Existing staff writes use the same programme lock; insertion remains covered by that ordering and Serializable isolation.
- Recheck saved state, policy, authority and expiry after the renewal writes. Preserve all existing protections against live shopper sessions/claims, unrelated identities and live published offers.

Renewal does not automatically restore the cashier's access. A later, separately authorised rehearsal still needs a reviewed staff grant and an approved offer. The normal owner staff-management workflow remains responsible for those actions and its own audit events.

## Local evidence and limits

Evidence is saved under workspace `output/retail-rewards-staff-grant-renewal-local-20261129/`. The focused Node 20.20.2 regression run passed 157/157 checks, covering the service and existing access/HTTP/UI boundaries. The PostgreSQL 16.16 suite passed 28/28 tests (including 26 integration subchecks), using a new guarded loopback database and all 145 existing migrations. Both runs had zero skipped tests.

The database run verified unchanged historical staff grants and immutable audit events, original account roles, saved wallet/history, receipt counts and limits. It exercised current/future authority rejection, stale review, exact retries after normal shopper sign-in, tenant separation and committed staff reactivation while renewal waited on a row lock. Source hashes were unchanged during integration; the owned database stopped and its port was confirmed closed.

Static integrity, Prisma schema validation and the production website build also passed. No application server or encoder was started for these build checks.

Initial attempts are retained: one unit-test assertion compared cloned invalid dates using Node 20 deep equality and caused its TAP formatter to fail; the malformed-fixture preservation assertion now checks serialized state and zero additional writes. Windows blocked the first sandboxed PostgreSQL startup before the database started; the same guarded runner then succeeded with local process permission. Neither issue required an application-policy change.

Fixture-only enabled policies do not alter application configuration or hosted flags. No real accounts, credentials or private database settings are used. Passing these checks does not establish hosted cashier sign-in, mobile scanning or completion of a private rehearsal.

## Release and rollback

This is a local implementation, not publication or deployment approval. No migration, dependency, environment, registration or encoder change is needed. Release review and CI on an exact release commit remain separate steps.

Rolling the application back to `846fe63` restores the old refusal when any staff history exists. It does not undo a completed renewal or erase any audit record. A retry of a renewal completed with nonempty staff history will not be accepted by that older implementation; read the recorded result instead of repeating the operation under a new request ID. Empty-history retries keep their existing fingerprint format. Keep the schema and historical records intact, and close any authorised test window independently of application rollback.
