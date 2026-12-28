# Voucher days of the week

## Shop owner

Under **Shops & rules**, choose **Every day**, **Weekdays**, **Weekends** or a combination of individual days. Check the time zone, start, end and selected days on **Review**. The offer must have at least one usable day during its validity period. Keep written terms consistent with the selection. The app does not infer a schedule from free text.

Saving a draft leaves the published offer unchanged. Publication and approval remain separate. An issued voucher keeps the conditions of its own published revision.

Publishing, resuming and approving an offer require at least one eligible time left. For example, a Monday-only offer ending Thursday cannot be published on Tuesday of that final week. Extend its dates or choose another day first. After the last usable day, the offer leaves shopper discovery. A future valid day keeps it visible. The written expiry and existing quota rules stay in force.

## Shopper and cashier

An otherwise available offer can still be browsed and saved outside its chosen days. Claiming, showing a fresh checkout code, reviewing it and completing a sale require an eligible day in the offer's time zone. The end time is exclusive. A code expires early if the next day is excluded. The voucher itself retains its original expiry.

For example, a Monday-to-Friday offer in Europe/Malta stops accepting codes at the start of Saturday in Malta, even for a shopper visiting from another time zone. An earlier completed sale can still return its receipt on a retry. The restriction does not prevent an authorised reversal.

## Storage and release

The optional `eligibleWeekdays` field in version 1 offer JSON uses sorted unique ISO day numbers from 1 (Monday) to 7 (Sunday). Daily offers omit the field in storage. Existing terms without the field still work every day inside their original dates. No database migration or backfill is required.

Changing a restricted draft to **Every day** sends all seven days explicitly. An older editor that sends no weekdays for a restricted draft gets a conflict and leaves the draft unchanged. Reload the page before editing again. Existing offers that mention days only in written terms need an owner to select those days and publish a new revision.

Deploy compatible readers to every instance before accepting restricted drafts. Older strict readers can reject records with the new field. Once a restricted draft, published revision or receipt exists, use a rollback build that retains support for these terms and their enforcement. Preserve issued terms and history. Validate an existing daily offer, a restricted offer and an earlier receipt before reopening checkout.
