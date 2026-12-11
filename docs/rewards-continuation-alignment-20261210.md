# Continuation brief: alignment and next work

Reviewed 10 December 2026 against the owner's five-page continuation brief, the working tree based on `51452a5`, saved release/test evidence, and read-only GitHub PR metadata. The commercial direction is aligned. The go-live checklist is a list of conditions to satisfy, not a record that all have passed.

## Alignment

| Requirement | What is present | Remaining work or qualification |
| --- | --- | --- |
| Free shops; optional Retail Radio | The local participation model, admin preparation, free-only dashboard and server guards operate without a radio subscription. Legacy grants remain intact. | Local candidate only; hosted migration/release and a free-shop acceptance rehearsal remain. Existing pilot onboarding is admin-curated. |
| No redemption commission | Audit found no Rewards fee calculation, fee schema or take-rate column. Receipts store purchase/discount values. | Four new regressions preserve this boundary. No destructive fee-removal migration is needed. |
| Shopper subscriptions supply Rewards revenue | Separate shopper payment and membership models, test Checkout and signed/idempotent webhook services exist. | Current provider adapters accept monthly periods only. Annual plans, cadence changes, customer cancellation/resubscription controls and any proration policy need implementation/acceptance. |
| Location -> category -> shop -> cards | Connected discovery, shop pages, voucher cards and each shopper's saved wallet exist. | Real merchants and physical shopper/cashier devices still need acceptance. Fictional homepage examples remain closed to claims. |
| Saving/claiming does not consume uses | Saved cards are bookmarks; claim/checkout-code creation is separate from atomic cashier redemption. | Keep these invariants during payments and onboarding work. |
| Same-shop redemption and repeat-use limits | Tenant/shop/staff scope, replay prevention, lifetime offer limits, concurrent checkout and receipt corrections are implemented and tested. | Complete a separately authorised hosted cashier/reversal rehearsal and real-camera QR tests. |
| Reversals and verified savings | Append-only coupon corrections restore applicable shopper/offer allowances; consumed credentials stay consumed; net savings exclude reversed receipts. Gross operational counters remain separately identifiable. | The correction flow is limited to 24 hours and defined reasons. It is not a general later purchase-refund workflow. |
| Paid fees, refunds and net member value | Settled payment/refund ledger and reconciliation services exist. | The optional payment-to-savings bridge has no production HTTP/runtime factory. Do not call the currently displayed coupon savings a completed paid/net-benefit tracker. Refund/dispute effects on access need a defined policy. |
| Merchant offer rules | Terms, start/end dates, expiry, locations and total/per-shopper/daily usage limits are enforced. | Structured eligible weekdays are not yet in the offer contract. Written terms alone do not enforce days. |
| Rights and safe rollout | Existing rights/tenant/feature gates are retained. The local free-shop change grants no audio permission. | Written catalogue rights, pricing, support/privacy/legal readiness, merchant acceptance and owner-signed opening remain prerequisites. |

The seven media pillars remain in the platform structure. This review does not certify their launch readiness. Rewards and Retail Radio take priority; signage, sponsored media inventory, network contracts and later territories stay deferred. The brief's January closed Malta pilot and February 2027 opening are conditional targets.

## Fee audit findings

The search covered repository code, Prisma models/migrations/seeds, configuration examples, public copy, documentation and tests. No active Rewards redemption fee was found, so no fee field or historical record was deleted.

- Shopper membership `feesPaidMinor`, payment/refund events and savings arithmetic are legitimate consumer billing and remain unchanged.
- Stripe `application_fee*` checks are rejection guards against unsupported Connect/platform-charge payloads; removing them would weaken the boundary.
- `RetailMediaInventoryItem` pricing (`FIXED_FEE`, `PER_PLAY`, `CPM`) belongs to a separate media-inventory module. It is not a voucher charge. Its historical structure is preserved and remains outside current launch scope.
- New `retail-rewards-no-redemption-fees.test.mjs` verifies a free-shop redemption, the full recorded discount, public/stored receipt fields, merchant reports/CSV and rejection of injected fee/take-rate fields, including zero-value stubs.

## Release status and documentation corrections

Read-only GitHub checks on 10 December confirm both PRs are **open, draft and unmerged**:

- [PR #246](https://github.com/Musicutd/ruvanas-platform/pull/246): invoice catch-up and membership races, head `c998e78`; its release record describes a 6 December website deployment.
- [PR #247](https://github.com/Musicutd/ruvanas-platform/pull/247): voucher-first homepage, head `51452a5`; its release record describes a 7 December deployment and ten green CI jobs.

Both changes are ancestors of this working tree. An unmerged PR does not imply its tested commit was never deployed. No new CI, merge, publication or deployment was performed in this review. A future merge needs a current branch/CI review; it must not cause an unintended deployment.

The invoice release explicitly recorded `replayed:false` and `recoveryProvenHosted:false`. Deploying the correction did not replay the previously pending hosted invoice or prove that recovery. That bounded sandbox rehearsal is still pending.

Historical architecture/account documents described a Retail prerequisite, a proposed business Rewards add-on and old launch dates. Current-decision notices and [CODEX_BRIEF.md](CODEX_BRIEF.md) now supersede those assumptions without erasing implementation history. Free-shop documentation no longer implies an unperformed browser check.

## Local work completed in this continuation

- Adopted the brief and the subscription-only business model in repository documentation.
- Completed the fee audit and added four fee-free redemption/report regressions.
- Repaired stale UI test harnesses and expectations in three files left by the interrupted free-shop verification; no permission checks were weakened.
- Ran **414 focused Node 20 tests: 414 passed, zero failures or skips**. This includes the new fee regression; the count is not additive to its four tests.
- Re-ran **24 PostgreSQL 16 checks: 24 passed, zero skips**, including migration replay, same-shop/tenant boundaries, queued suspension races, exactly-once redemption, full restore and old-client compatibility. All 151 migrations are current in the disposable fixture.
- Final static integrity passed across 2,315 files. A line-ending whitespace issue was corrected; the affected seven-test player suite and final diff check passed.
- The Node 20 production build passed. Local browser checks verified the synthetic free owner can sign in without a Retail subscription, sees the disabled Rewards state, and is redirected away from player setup. The Super Admin preparation screen and explicit suspension confirmation were inspected without submitting a transition.
- Eight local HTTP checks passed: owner sign-in/home, denial of owner access to Super Admin preparation, registration closed, Rewards offers/wallet disabled, and Stripe Checkout/webhook blocked before processing. These checks do not claim a hosted or enabled end-to-end rehearsal.

Evidence directories in the surrounding task workspace are `output/rewards-continuation-20261210` and `output/rewards-free-merchants-20261210`. The 7 December broad run's old failures are retained as history; successful targeted follow-up is recorded separately rather than rewriting the old logs. This work has not run the full GitHub release matrix.

## Proposed next packages

1. **Free-shop release review:** review the additive migration and independent authority with the completed local evidence, then prepare an exact release commit and CI. Hosted migration/deployment requires the next explicitly authorised release step.
2. **Monthly and annual Stripe plans:** configured interval/prices, immutable Checkout selection, annual period validation, interval-change rules and historical-plan compatibility. EUR amounts remain TODO(owner); no guessed live price.
3. **Membership management and complete net value:** cancellation/resubscription UI, refund/dispute-to-access policy, runtime ledger reconciliation and confirmed fee/refund/net-benefit display. Keep currencies separate.
4. **Merchant onboarding and offer days:** simple owner/location/staff workflow, enforced weekdays, explicit publishing/discovery consent and at least a small merchant pilot group.
5. **Controlled acceptance:** owner-authorised sandbox invoice recovery, shopper/cashier redemption and reversal, real-device QR scanning, and closure of temporary access afterwards.
6. **Launch decision:** approved pricing, privacy/legal/support and deletion/export readiness, written rights for Retail Radio, green release checks, rollback plan and owner sign-off. Only then open the approved public services.

Rewards and webhook settings, public registration, both encoders and other channels were not changed. All new execution used local synthetic data; no charge or paid service was authorised.
