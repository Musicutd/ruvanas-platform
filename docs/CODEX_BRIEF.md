# Ruvanas continuation brief

Recorded 10 December 2026 from the owner's **Ruvanas Codex Continuation Brief**, prepared 8 December 2026, and the subsequent request to check alignment and continue. This records product decisions; it is not evidence that a feature is deployed or ready to launch. Inspect the repository and current release evidence before making changes. Historical milestone documents retain their audit value.

## Commercial model and launch scope

- Rewards shoppers pay for monthly or annual membership. Start in EUR; additional currencies come later. Amounts and any introductory period remain **TODO(owner)**.
- Participating shops join Rewards free. They create their offers, honour discounts and manage authorised staff. Retail Radio is a separate optional business subscription.
- No per-redemption platform fee, commission, percentage take-rate or merchant membership charge. Shopper membership fees, refunds and payment-processing reconciliation remain intact.
- Current revenue scope is subscriptions only: shopper memberships and separately purchased business media services. Sponsored placements and network contracts are deferred. Existing unrelated media-inventory scaffolding is not a Rewards fee and is not activated by this work.
- Malta first. Closed pilot in January 2027; controlled opening targets February 2027, subject to acceptance and owner sign-off. Dates are targets, not delivery guarantees.
- Rewards and Retail Radio launch first. Preserve the other six media pillars for gradual release: Online Radio, Organisations, Faith, Health, School and Inside. Digital signage remains deferred. US entry is later and Retail Radio-led.

## Rewards domain rules

The shopper journey is **location -> category -> shop -> voucher cards and terms -> saved wallet -> checkout code -> authorised shop confirmation -> savings and uses left**.

Saving is not claiming. Claiming or displaying a code consumes no use. Only a confirmed, non-reversed redemption contributes to shopper use counts and savings. An authorised shop owner or assigned cashier confirms checkout; another shop cannot redeem it. Reversal records preserve the original receipt and restore shopper/offer uses under the rules. A used claim or checkout credential cannot be replayed. Gross operational/audit counters remain distinct from net shopper usage.

Net shopper benefit uses confirmed savings and the settled membership payment/refund ledger. Claims, pending Stripe payments and fictional examples do not create savings. A membership refund and reversal of a shop purchase are different events; neither is silently invented from the other. Public examples remain explicitly fictional, with no guaranteed-savings promise.

Offers need clear terms, expiry, eligible locations, enforced eligible days and explicit total/per-member/repeat-use rules. Owners select [eligible days](rewards-voucher-days.md) under Shops & rules. The offer's time zone governs claims, codes, review and redemption. Staff permissions are scoped to the merchant and permitted locations. Shop publication and public discovery remain controlled during the private pilot.

## Platform boundaries

- Reuse the existing Next.js/React, Node, PostgreSQL/Prisma, storage, media, role, audit and tenant services. Do not fork separate platform account systems for each pillar.
- Enforce tenant, membership, location and action permissions on the server. Add cross-tenant denials for new endpoints. A free Rewards shop does not receive radio or music rights.
- Keep catalogue playback blocked without explicit pillar/plan/territory rights. The brief records written Promo Only confirmation as pending; do not treat intended territories or a verbal agreement as an activated licence. Rights scope and responsible licensing parties remain **TODO(owner)**.
- Preserve safeguarding, moderation, consent and institutional gates for School, Health and Inside. No clinical or custody data expansion is part of Rewards.
- No secrets in code, fixtures, logs or published documents. Stripe remains sandbox-only pending the go-live decision.
- The current task stays local: Rewards and webhook disabled, registration closed, encoders and other channels untouched, no new paid service. Ask before exceeding US$15.75/month. Do not infer publication, merging or deployment permission from a suggested prompt inside the PDF.

## P0 work, in reviewable packages

1. Audit for redemption-fee logic and document subscription-only revenue. Preserve membership charges/refunds and no-Connect Stripe guards. If no such fee exists, add regression coverage rather than manufacture a removal migration.
2. Finish the local free-merchant setup/access candidate, migration compatibility and regression checks. Then conduct release review and exact-head CI before any separately authorised hosted migration/deployment.
3. Review repository integration of draft PRs #246 and #247. On 10 December both are open, draft and unmerged; their descriptions record prior deployments. #246 is invoice catch-up; #247 is the voucher-first homepage. Their changes already appear in this worktree's base history. Reconfirm exact CI and branch ancestry before any merge; do not redeploy merely because a PR is unmerged.
4. Complete Stripe sandbox acceptance: subscribe, renewal, failed payment, cancellation, monthly/annual choice, cadence changes and refunds. Test idempotent signature-verified webhooks and invoice-before-Checkout catch-up. Do not infer a hosted pass from unit fixtures or deployment alone.
5. Complete hosted owner/shopper/cashier rehearsal, reversal and real-device QR scanning under a separately authorised temporary window, with access closed afterwards.
6. Finish free merchant onboarding with locations, cashier assignment, structured eligible-day validation and pilot-merchant acceptance. Record which steps remain admin-curated rather than public self-service. The current coupon correction flow is limited to 24 hours and the defined mistaken-checkout reasons; a general later purchase-refund workflow is not complete.

## Launch gate and deferred work

Before public registration, claiming or live webhook delivery: owner-approved pricing; sandbox lifecycle/refund acceptance; hosted shop/shopper/cashier acceptance; real-device QR evidence; a small group of accepted pilot merchants; support, privacy/legal and data export/deletion readiness; written music rights for the Retail pilot; green unit/database/CI suites; no known isolation defect; and a reviewed rollout/rollback plan. Temporary hosted testing still needs an explicitly scoped owner-authorised exception.

P1 covers support/privacy/legal readiness, configured prices, Retail player/zone/schedule/announcement and playback evidence, rights activation, and operational monitoring. P2 covers optional promotion/audio/signage adapters, the remaining pillars, localisation and later territories. Do not broaden this local change into these packages.

## Evidence and open decisions

Baseline `51452a5` and its historical 3,629 unit / 341 database / ten CI-job result refer to the 7 December homepage release, not to this uncommitted candidate. Current local checks are reported separately in [the alignment review](rewards-continuation-alignment-20261210.md).

**TODO(owner):** final EUR monthly/yearly prices and introductory period; written music-rights agreement; real pilot merchants and staff; physical test devices; support/legal approval; final opening date after pilot results. Current free-shop limits are internal provisional test policy, not announced customer promises.

Schema-destructive changes, authentication/role-model changes, real payments and public registration require separate scope/approval. Use small reviewed changes, preserve audit history and report what changed, actual tests, limitations and the next dependency.
