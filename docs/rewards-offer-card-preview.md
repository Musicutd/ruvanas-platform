# Shop voucher previews

In Shop Rewards, choose **Create an offer** or **Review / edit**. Complete the offer, choose the participating shops and rules, then open **3. Review**. The card appears when the draft passes the existing validation. The offer still needs an end date and written terms.

- Select **Preview location** to view another eligible location when several are available. This changes only the illustration. The participating shops are selected under **Shops & rules**.
- **Refresh** closes any pending publication confirmation. If the saved offer changed, reopen the latest version and review it before publishing. Unsaved edits stay in the editor during an ordinary list refresh. A new page load starts a fresh editor, and an access denial clears the private offer details.
- Select the card or focus it and press Enter or Space to see spending conditions, days, repeat limits and expiry. The complete terms, dates, timezone, exclusions and shared limit appear below the illustration.
- **Review & publish** shows the saved draft. **Resume published offer** shows the paused published revision, even if a newer draft exists. The existing confirmation and separate discovery approval still apply.

The preview uses the business location name because the offer editor can open before a shop has a public profile. The public name can differ. The card shows the configured use limit. Only the shopper's own view can show remaining uses or whether a particular day is available. The back of the preview summarises terms and has no wallet, code or redemption controls.

## Scope and checks

The preview uses the same front artwork, category colours, benefit format and local expiry formatter as the shopper card. It reads the terms and locations already authorised for the editor. It sends no requests, changes no data and grants no permissions. The shopper's interactive controls and credentials stay in the shopper component.

The editor integration tests in `tests/retail-rewards-pilot-navigation-ui.test.mjs` cover unfinished forms, unpublished changes, published revisions, missing locations, usage rules and local expiry. The card accessibility and weekday suites exercise the shared artwork in the shopper view. No migration, payment setup, subscription, new dependency or configuration change is required.
