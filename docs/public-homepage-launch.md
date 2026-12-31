# Public homepage preview

The Ruvanas teaser leads with “Shop, Save, Repeat!” and “The Future of rewards
is almost here.” The short Rewards introduction opens from “Take a peek”.
“Malta & beyond” leaves room for international expansion. The page lists
no offers, shops, prices, release dates or additional launch territories.
Retail Radio has a smaller, expandable introduction for businesses.

## Shared rendering

- `lib/shopper-homepage.mjs` owns the markup, metadata, styles and browser
  interactions. `renderShopperHomepage()` returns the full HTML
  document and its `body`, `css` and `script` parts. The revision is
  `REWARDS_TEASER_V2`.
- `lib/shopper-homepage-document.mjs` reads the local homepage image assets and
  embeds their data into the rendered document. It does not query a database.
- `app/page.js` uses the fixed public image path and passes the body and styles to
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
one embedded WebP image. `connect-src` and `form-action` stay `none`. The business
guide retains its no-script policy. Without JavaScript, the two dialogs use
fragment navigation and the radio description opens via native details.

For a read-only local preview, run `node scripts/preview-shopper-homepage.mjs`
from the repository root and open `http://127.0.0.1:8791`. This loopback server
serves the exact frozen documents and security headers without database or
account access. Its `/login` page is an explanatory local placeholder. Restart
the preview after regenerating the homepage so its manifest is reloaded.

## Access and service boundaries

Rewards and public shopper registration remain disabled. The homepage makes no
API queries or mutations and creates no accounts, claims, wallets or checkouts.
The Rewards introduction uses `#how-it-works`. The business teaser uses
`#for-businesses` without linking to the full audio guide or playing audio.
Business sign-in uses `#sign-in` and the existing `/login` route.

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
nofollow and noarchive throughout the teaser phase.
