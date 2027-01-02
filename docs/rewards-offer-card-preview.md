# Shop voucher previews

In Shop Rewards, choose **Create an offer** or **Review / edit**. Complete the offer, choose the participating shops and rules, then open **3. Review**. The card appears when the draft passes the existing validation. The offer still needs an end date and written terms.

- Select **Preview location** to view another eligible location when several are available. This changes only the illustration. The participating shops are selected under **Shops & rules**.
- **Refresh** closes any pending publication confirmation. If the saved offer changed, reopen the latest version and review it before publishing. Unsaved edits stay in the editor during an ordinary list refresh. A new page load starts a fresh editor, and an access denial clears the private offer details.
- Select the card or focus it and press Enter or Space to see spending conditions, days, repeat limits and expiry. The complete terms, dates, timezone, exclusions and shared limit appear below the illustration.
- **Review & publish** shows the saved draft. **Resume published offer** shows the paused published revision, even if a newer draft exists. The existing confirmation and separate discovery approval still apply.

The preview uses the business location name because the offer editor can open before a shop has a public profile. The public name can differ. The card shows the configured use limit. Only the shopper's own view can show remaining uses or whether a particular day is available. The back of the preview summarises terms and has no wallet, code or redemption controls.

## Compare a draft with the published voucher

In **Your offers**, the status and main saving belong to the last published revision when there is one. **Unpublished draft changes** shows the saved draft name, category, saving and the fields that differ. Search and category filters still use saved drafts. For example, an active 10% voucher with a saved 15% draft shows 10% at the top and 15% in the inset. A status of Active describes the published date window. Weekday rules, discovery approval and shopper eligibility still apply.

Open **Review / edit → 3. Review** to compare the published terms with your current edits. **What would change** lists only differences. A branch change lists just the shops being removed and added. If a location name is unavailable, check your permitted locations before proceeding. The time offset distinguishes repeated local hours when clocks change.

Save your edits first. **Review & publish** compares the saved version with the published revision. **Resume published offer** only shows the last published revision. If another session changes the offer, refresh and open the latest version before comparing again. New offers and drafts with equivalent terms have no comparison. Separate campaign settings are outside this comparison.

**Pause** identifies the published revision. **Cancel offer** identifies the saved draft and any published revision because cancellation ends the entire offer. Check both names and discounts before confirming.

If filters or pagination hide the selected offer, the editor hides its details until it returns to the results. Unsaved edits stay in the tab. A confirmed loss of access clears the private details. If the browser cannot display a saved time zone, the offer list remains available and the editor asks you to use an up-to-date browser.

## Scope and checks

The preview uses the same front artwork, category colours, benefit format and local expiry formatter as the shopper card. It reads the terms and locations already authorised for the editor. It sends no requests, changes no data and grants no permissions. The shopper's interactive controls and credentials stay in the shopper component.

The editor integration tests in `tests/retail-rewards-pilot-navigation-ui.test.mjs` cover unfinished forms, unpublished changes, published revisions, missing locations, usage rules and local expiry. The card accessibility and weekday suites exercise the shared artwork in the shopper view. No migration, payment setup, subscription, new dependency or configuration change is required.

The comparison tests in `tests/retail-rewards-offer-comparison.test.mjs` cover amounts, use limits, locations, dates, terms and equivalent representations. The editor tests also cover access loss, version selection and the distinction between publishing and resuming.
