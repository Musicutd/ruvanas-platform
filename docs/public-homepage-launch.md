# Public homepage preview

The homepage leads with shopper voucher discovery and keeps business information
in its own `#for-businesses` section. This is a marketing preview, currently kept local pending release approval. All
businesses, vouchers and offers shown in the discovery experience are fictional
samples, not live inventory. Search, category and location filters operate only
on those samples in the browser.

## Shared rendering

- `lib/shopper-homepage.mjs` owns the authored markup, styles, fictional sample
  data and browser interactions. `renderShopperHomepage()` returns the full HTML
  document and its `body`, `css` and `script` parts. The revision is
  `SHOPPER_FIRST_PREVIEW_V1`.
- `lib/shopper-homepage-document.mjs` reads the local homepage image assets and
  embeds their data into the rendered document. It does not query a database.
- `app/page.js` loads the shared document and passes its body and styles to
  `app/components/ShopperHomepage.js`. The client component attaches
  `initialiseShopperHomepage()` to its own root and runs the returned cleanup
  function when the component unmounts. It does not inject a script element.
- In public-site mode, middleware still rewrites `/` to the frozen document at
  `/public-marketing/index.html`. `assets/private-preview-public-site/index.html`
  is generated from the same renderer. The public document handler verifies its
  exact bytes against `lib/private-preview-public-site.mjs` before serving it.
- `scripts/build-public-homepage.mjs --write` regenerates the frozen homepage
  and its manifest. Use `--check` to verify that the checked-in output is current.
  Review the generated HTML and manifest together, run the relevant homepage
  tests and production build, and inspect both desktop and mobile layouts.

The React entry and frozen public document therefore share the same content and
local interactions. The frozen route's explicit document allowlist and security
headers remain owned by the public-site policy and response modules.

The homepage CSP permits only the SHA-256-pinned inline interaction script and
embedded WebP images. `connect-src` and `form-action` stay `none`. The business
guide retains its no-script policy. The search region is not an HTML form, so
even without JavaScript it cannot submit search text or location choices.

For a read-only local preview, run `node scripts/preview-shopper-homepage.mjs`
from the repository root and open `http://127.0.0.1:8791`. This loopback server
serves the exact frozen documents and security headers without database or
account access. Its `/login` page is an explanatory local placeholder. Restart
the preview after regenerating the homepage so its manifest is reloaded.

## Access and service boundaries

Rewards and public shopper registration remain disabled. The homepage makes no
API queries or mutations and creates no accounts, claims, wallets or checkouts.
Discovery controls and voucher examples do not grant access to any Rewards route.
Business information uses `#for-businesses`; the existing Retail audio guide is
linked at `/how-it-works/#retail`, and business sign-in uses `/login`.

The public homepage changes do not alter product permissions, subscription
entitlements, administrator tools, subscriber workspaces, streaming services or
encoders. Publication and service activation are separate from this local preview.

## Retained earlier homepage

`assets/public-homepage-source/index.html` preserves the earlier complete
seven-pillar HTML homepage from commit `5abb6f4`.
`assets/public-homepage-source/legacy-page.jsx` preserves the original React page,
including its product definitions and pricing composition, as an inactive
reference. `app/home.module.css` is retained with it. These source documents are
outside the public document allowlist and are not active routes.

`lib/public-homepage-launch.mjs` retains the earlier Retail-only launch rules for
that historical source. Those rules do not enable Rewards or control the new
shopper homepage's access policy. The existing frozen How it works guide remains
a separate business audio document.

## Release portability and preview indexing

The shared renderer source is pinned to LF, and its embedded initializer is
normalized to LF before hashing. The homepage therefore generates the same bytes
on Windows and Linux. Both the frozen document and React entry request noindex,
nofollow and noarchive while offers remain fictional previews.


## 7 December 2026 release alignment

The homepage is a public pre-launch introduction, with illustrative shops and unredeemable example vouchers. It explains planned monthly/yearly shopper memberships and free Rewards merchant participation. Prices and public enrolment are not yet announced. Retail Radio is optional and separate; its short explanation now stays on the homepage. The previously documented guide link is no longer a homepage destination. All other pillar structures remain preserved. Rewards, registration, billing activation and encoder controls are unchanged.
