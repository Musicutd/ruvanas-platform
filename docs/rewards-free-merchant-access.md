# Free Rewards merchant access

Status: local implementation and release review, updated 11 December 2026. No hosted migration, deployment or account conversion is part of this change. See [the release review](rewards-free-shop-release-review.md) for fixes and current evidence.

## Product decision

Participating shops can operate Rewards without buying Retail Radio. There is no merchant membership charge or per-redemption platform commission. Revenue scope is shopper memberships and separately purchased business media subscriptions. Paying shopper memberships and their Stripe billing remain separate. A free shop can manage its offers, scoped staff permissions, redemptions, corrections and reports when the corresponding Rewards features are enabled. It receives no audio, music catalogue, player, streaming or radio subscription allowance.

The Super Admin prepares a new Client Admin, organisation and first location through `/admin/retail-rewards/merchants`, or explicitly prepares participation for an existing ordinary-owner organisation and its existing active location. Preparation creates pending participation. Activation, suspension, closing and discovery consent are separate confirmed operations. No plan, subscription, billing contract, zone or player is created. Existing organisations are never converted automatically.

The first internal policy is provisional: 10 active offers, one location, three staff seats, 1,000 monthly redemptions, 90-day analytics, CSV export and no custom branding. These are local operating limits, not published commercial promises. Existing activity must fit before activation. Policy and validity dates are immutable after preparation; changing them requires a separately reviewed versioned policy change.

## Authority and isolation

`RewardMerchantParticipation` is unique per organisation and moves from PENDING to ACTIVE, SUSPENDED or terminal CLOSED. An ACTIVE, current, unrevoked participation authorises Rewards independently of radio billing. Every transition increments its version and requires an append-only, same-organisation audit row. Database checks reject unaudited state changes, pre-seeded future transitions, policy changes, deletion and truncation.

Presence of participation takes precedence over the legacy radio-linked Rewards grant. Pending, suspended, closed, expired or malformed participation cannot fall back to an old trial. With no participation, existing radio-linked grants retain their previous rules. Historical grants and billing records are preserved.

Session, organisation membership, role, staff expiry, shop scope, quota and action-specific feature flags remain mandatory. Merchant participation is server-loaded; a browser cannot choose an authority mode. Transactional services lock the common Rewards programme row, lock the exact merchant authority and repeat authorisation before commit. First preparation advances the Organisation and RewardProgram row versions without changing saved values so a waiting Serializable transaction retries and observes the new participation. Version changes invalidate stale requests. Ongoing merchant access does not make staff access indefinite.

Shopper discovery still needs explicit programme consent, a published shop profile and approval of the exact offer revision. Free participation does not publish shops or offers automatically. Existing controlled pilot publication supports free merchants; legacy radio-trial preparation and manual shopper access renewal remain unavailable for them.

## User experience and configuration

A free-only ordinary owner is routed to a Rewards-only shop home rather than a radio activation prompt. A saved cancelled media subscription or expired payment grace does not hide that free home. Its navigation describes free participation, retains the authenticated organisation switcher and provides the existing Rewards tools when authorised. Rewards being off shows a clear unavailable state, not a radio paywall. A genuine separate Retail subscription retains its own audio rules. Historical device enrolment and replacement cannot grant a free-only shop audio or device allowance.

Private-preview sign-in restrictions and explicit pilot allowlists are unchanged. Preparing a free owner does not invite them, bypass preview restrictions or open registration. Super Admin lifecycle operations do not change global feature flags; merchants remain blocked whenever Rewards is disabled. Participating shops can later be suspended without needing to turn off Rewards for everyone.

## Migration and rollback

`20261228000000_free_rewards_merchants` is additive and ordered after the repository's existing migration sequence. It adds participation and audit tables and their constraints/triggers; it does not backfill or modify existing grants. The migration must be applied before this application version is deployed.

Application rollback keeps the additive tables and audit history. The previous application can read the expanded database but cannot operate a free-only merchant, so rollback is not a promise of free-merchant feature availability. Keep Rewards disabled during an application rollback and review access before reopening. Do not drop participation or audit tables to roll back the website.

## Verification

Focused service and HTTP tests cover free-only owners, cancelled radio independence, cross-shop denial, finite cashier access, repeated and concurrent redemption, reports, stale authority and suspended legacy fallback. On 10 December, 414 focused tests and 24 PostgreSQL 16 checks passed, including migration replay, real transactions, full restore and baseline-client compatibility. The production build passed. A local synthetic-owner browser walkthrough verified the free dashboard with Rewards disabled and the player-page redirect; the Super Admin preparation and confirmation screens were inspected. Eight HTTP checks verified closed access. This does not claim an enabled hosted rehearsal. Earlier interrupted-run harness failures and successful follow-up are recorded in [the continuation alignment review](rewards-continuation-alignment-20261210.md).

No live settings, Rewards/webhook flags, registration, encoders, channels, prices or paid services are changed by these local checks. Release review, CI/publication and any hosted migration/deployment remain separate steps.
