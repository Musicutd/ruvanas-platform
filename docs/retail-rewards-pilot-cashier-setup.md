# Private pilot cashier preparation

Super Admin can open **Pilot preparation → Prepare a separate pilot cashier** for an existing internally prepared Retail trial. The form creates a new ordinary `User` and `OrganisationMember`, both explicitly `VIEWER`, plus a scoped audit record. It creates no workspace, subscription, shopper, invitation, session or Rewards staff grant.

This preparation requires valid private-preview mode with public registration closed and Rewards disabled. The target must retain its original ordinary OWNER, Retail TRIAL subscription, manual internal trial grant/program and prepared-shopper provenance. Expired trial access is allowed for preparation; it is not renewed by this operation. Foreign/unprepared shopper enrollments fail closed.

The form collects a separate cashier name/email and a new password with confirmation. Passwords are cleared after every attempt and never placed in component state, browser storage, responses or audit details. Existing business accounts, shopper identities and active pending team invitations cannot be reused, upgraded or reset by email. On an uncertain result, refresh the saved cashier list before retrying. An altered or removed prepared member needs administrator review rather than automatic recreation.

The API is `/api/admin/retail-rewards/preparation/cashier`: `POST` prepares one member. The saved-list refresh reloads `/admin/retail-rewards/preparation/cashier?organisationId=...`; its server page loader invokes the scoped read handler in process. There is no HTTP GET endpoint on the API route. Both paths reload established Super Admin authority and apply IP/principal throttles. POST additionally requires the canonical same origin and bounded strict JSON. The transaction locks the target workspace first, rechecks authority/provenance/collisions, applies the 100-member review ceiling and creates only the user, membership and scrubbed `PILOT_CASHIER_PREPARED` audit. It reserves no staff seat or redemption quota.

A prepared member alone cannot use Rewards. A later separately authorised rehearsal must renew eligible shop/shopper access, open the exact pilot window and assign `REDEEM` at the exact test location through the existing staff controls. Existing VIEWER pilot sign-in then routes to checkout. Offers, staff management, reports, export and corrections remain separate permissions.

## Local validation

- `tests/retail-rewards-pilot-cashier-provisioning.test.mjs`: roles, closure/authority changes, provenance, collisions, member ceiling, rollback and saved-list safety.
- `tests/retail-rewards-pilot-cashier-{http,server,ui}.test.mjs`: request boundaries, real component rendering/interaction, transient credentials and safe uncertain-result handling.
- `tests/retail-rewards-pilot-cashier-database.test.mjs`: an explicitly owned loopback PostgreSQL 16 fixture only, including concurrency and complete table fingerprints. It rejects unrelated database targets before connecting and never uses ambient database configuration.
- Existing pilot preparation checks cover the shared read-only provenance extraction.

No schema or migration change is needed. This change does not open registration, activate Rewards, change plans or touch audio encoders. Local validation is not hosted cashier acceptance, a deployment or permission to activate a pilot.

## Release and rollback

This is a website-only change with no new dependency, environment setting or database migration. Existing feature settings must remain unchanged. Publishing the code alone creates no cashier and grants no access; an authorised Super Admin must later submit the preparation form for the verified test shop.

Reverting the website code removes the new setup page and route. Any cashier already prepared remains an ordinary VIEWER user/member, and its audit history remains compatible with the previous release. A code rollback does not delete that identity, reset a password or revoke a later staff grant/session. If access has subsequently been granted, use the existing scoped revocation controls as a separate authorised operation; do not restore the whole database or alter the encoders for this website change.
