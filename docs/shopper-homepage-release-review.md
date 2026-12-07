# Shopper homepage release review — 18 November 2026

**Result: local review passed; ready for a release commit and CI. Not deployed.**

Candidate branch: `codex/voucher-homepage-local-20261118`.
Baseline: `3d44e38f31bb2e66dddee156f514230ae5c4d286`.
The reviewed candidate remains uncommitted. This review does not authorize
publishing code, deploying, opening registration or enabling Rewards.

## Scope

The homepage leads with location, shop and voucher discovery. A separate
For businesses section explains Rewards and Retail Radio. Three fictional
shops demonstrate single-use and reusable vouchers, including a ten-use wallet
example. These are sample offers; no claims, redemption or account access is
connected to the preview.

Both the normal React homepage and the frozen public-site homepage use the same
authored renderer. The previous React homepage, pricing composition and earlier
seven-pillar HTML remain in inactive source files for later use. Public pricing
is not included in this new design.

## Findings resolved

- Darkened coral and teal vouchers and the decorative hero ticket so small white
  text has sufficient contrast. The lowest measured voucher contrast including
  the translucent decoration is 4.587:1 (violet), 5.133:1 (coral) and 5.028:1
  (teal). This is a focused contrast check, not a full accessibility certification.
- Corrected a six-pixel horizontal overflow caused by the category strip at
  widths below 370 pixels. The open dialog and page now fit at 320 pixels.
- Changed local-specific page labels to “Design preview,” retaining clear
  fictional-offer and unavailable-to-redeem notices.
- Made Explore business solutions reopen the section after it has been collapsed.
- Added noindex, nofollow and noarchive metadata to the React entry to match the
  frozen document.
- Pinned the renderer to LF and normalized the embedded initializer before
  hashing. A regression test imports both LF and CRLF versions and verifies
  identical HTML, body, CSS and script output.

## Verification

| Check | Result |
| --- | --- |
| Focused homepage, public-site, registration and dormant Rewards tests | 99 passed; 0 failed or skipped |
| Repository static integrity | Passed, 2,070 files before adding this report |
| Frozen homepage regeneration and manifest check | Passed |
| Production build | Passed on Node 24.18.1, exit 0 |
| Frozen page and compiled React browser interactions | Passed |
| Responsive browser widths | 320, 390 and 1,440 pixels |
| Local compiled Rewards discovery/sign-in/wallet routes | 404 with Rewards flags false |
| Local compiled registration page | Registration-paused message |
| Browser warning/error logs observed | None on the two homepage entries |
| Git whitespace check | Passed |

Browser checks covered location and category filtering, empty results, arbitrary
search text, case-insensitive search, keyboard activation, voucher details,
disabled claiming, Escape with focus restoration, mobile navigation and reopening
business information. Images load in the compiled application and appear in its
output trace. Physical phones, screen readers and hosted behavior were not tested.

At 320 pixels, the document client/scroll widths both measured 305 pixels and the
dialog client/scroll widths both measured 252 pixels. The remaining 15 pixels are
the browser's vertical scrollbar, not horizontal overflow.

Frozen homepage: 857,567 bytes.
SHA-256: `425a490d094735f634843c39385cb312ceed15a8a49db010f2c3bd5984640ad2`.
Its CSP allows only the exact hashed interaction script and embedded WebP images.
Connections and form submission remain forbidden. The business guide retains
`script-src 'none'`. Missing or tampered documents still fail closed.

The build used an intentionally unreachable loopback database and the existing
local dependency installation. Unrelated existing CSS warnings and caught
prerender database warnings are recorded in the build log. This is not a fresh
Node 20/PostgreSQL 16 CI run, a dependency audit or database acceptance test.

Evidence is saved outside the repository under
`output/shopper-homepage-release-review-20261118/`: test/build logs,
`runtime-results.json`, `browser-results.json`, screenshots, candidate file hashes
and the local review summary. The local preview remains at
`http://127.0.0.1:8791/`; the temporary compiled test server was stopped afterward.

## Protected boundaries

No changes to Rewards feature/access policy, registration policy, middleware,
database schema or migrations, account records, product entitlements, hosting
configuration, dependency manifests, CI workflows, or either encoder. No remote
service was accessed or changed during this review. No charges or paid services
were added. The US$15.75/month allowance was not changed or consumed by new hosting.

## Remaining release gates and rollback

1. Prepare a scoped release commit containing the homepage source, assets,
   generated document, matching manifest, tests and documentation.
2. Run the existing clean-install Node 20/PostgreSQL 16 GitHub CI against that exact
   commit, including the dependency audit. Resolve any failures before release.
3. Obtain deployment authorization and deploy only the website. Keep Rewards
   disabled and registration closed; leave both encoders untouched.
4. After deployment, verify the exact frozen homepage and normal business sign-in
   destination. This marketing release must not activate vouchers or accounts.

No migration or persistent data change is introduced. Roll back the website
commit as a unit if necessary, restoring the homepage and its matching manifest
together. Do not edit or restart encoders as part of rollback. Confirm the actual
pre-deployment website commit at release time; the local baseline alone is not
proof of the current hosted revision.

## 7 December 2026 integration review

The candidate was integrated on deployed website base `c998e78` in an isolated
release branch. The historical review above describes the November candidate;
this section records the updated release. Members will have planned paid monthly
or yearly subscriptions; participating shops will have free Rewards access,
independent of optional paid Retail Radio. Prices and public enrolment are not
announced. Sample vouchers remain fictional and cannot be claimed or redeemed.
The Retail explanation now expands inline without promoting the deferred pillars.

All 42 focused homepage, registration and preserved-source checks passed. The
production build passed with a deliberately unreachable loopback database;
caught database warnings do not represent a production database test. Static
integrity checks passed for 2,292 files. The dependency installation was reused
locally; clean Node 20/PostgreSQL 16 CI remains a release gate.

The broader Node 24 local run recorded 3,619 passes, 37 guarded skips and one
failure in an existing test that expects Node 20 TAP output from a child process.
That unchanged CI-routing suite passed all five checks under Node 20.20.2. No
test or database guard was weakened to accommodate the local Node 24 reporter.
This mixed local evidence is not a claim that the full Node 20 CI suite has run.

Chrome checks verified location/category filtering, empty results, clearing
filters, the reusable voucher dialog, disabled claiming, Escape dismissal,
mobile navigation and the inline Retail explanation. At a 390-pixel viewport,
the document scroll width was 375 pixels (the browser scrollbar occupies the
remainder), with no page-wide horizontal overflow. The temporary viewport
override was reset after testing.

Updated frozen homepage: 857,974 bytes.
SHA-256: `9b959a3ff60a2c4e3fa50248e8129fbb85e66e80670feed8af6aa0013d68c9fa`.
An independent review recomputed the document and script hashes and found no
blocking issue. Rewards, registration, billing, schema, dependencies, middleware
and encoder code remain unchanged. No migration is required. GitHub CI and live
deployment evidence will be saved under
`output/rewards-homepage-release-20261207/` outside the repository.

CI identified two integration gaps before deployment: the release smoke test
still expected the previous headline, and the standard Next.js response duplicated
embedded photographs in HTML and serialized component properties (1,719,280
bytes, above the unchanged 1,500,000-byte budget). The smoke expectation now
matches the new heading. The Next page uses four fixed, byte-identical public
image copies; the frozen document, its image embedding and CSP remain unchanged.
Only those exact key-specific paths are accepted alongside reviewed data images.

After this correction, 43 focused Node 20 checks, the production build, all 19
built-application smoke checks and all seven performance targets passed locally.
The full homepage HTML response was 88,782 bytes, with a local p95 of 60 ms.
All four image URLs returned the original reviewed WebP bytes, and Chrome
confirmed that they decoded and that filtering and the voucher dialog worked.
These local timings are not production performance promises. Replacement CI
must still pass all ten jobs before the exact corrected commit is deployed.
