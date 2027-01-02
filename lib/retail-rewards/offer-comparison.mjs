import { REWARD_CATEGORIES } from "./offer-contracts.mjs";
import { offerBenefit, offerWeekdayLabel } from "./offer-ui.mjs";

const categories = Object.fromEntries(REWARD_CATEGORIES.map(row => [row.value, row.label]));

function spend(terms) {
  if (!terms.minimumSpendMinor) return "No minimum spend";
  return new Intl.NumberFormat("en-GB", { style: "currency", currency: terms.currency })
    .format(terms.minimumSpendMinor / 100);
}

function localDate(iso, timeZone) {
  // Keep the offset to distinguish the two occurrences of a repeated hour.
  const date = new Date(iso);
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone, day: "numeric", month: "short", year: "numeric", hourCycle: "h23",
      hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "shortOffset",
      ...(date.getUTCMilliseconds() ? { fractionalSecondDigits: 3 } : {})
    }).format(date);
  } catch (error) {
    // A browser may lack the server's time zone data. Preserve the exact
    // stored instant rather than substituting the browser's own time zone.
    if (!(error instanceof RangeError)) throw error;
    return `${iso} (UTC, local time unavailable)`;
  }
}

function shopChanges(before, after, locations) {
  const original = new Set(before), proposed = new Set(after);
  const removed = before.filter(id => !proposed.has(id));
  const added = after.filter(id => !original.has(id));
  if (!removed.length && !added.length) return null;

  // Distinct shops can share a name. Never substitute identifiers when a
  // shop is missing from the manager's current location selection.
  const names = new Map(locations.map(row => [row.id, row.name]));
  const describe = (ids, verb) => ids.length
    ? [`${ids.length} ${verb}`, ...ids.map(id => names.get(id) || "Shop unavailable")].join("\n")
    : `None ${verb}`;
  return { field: "Participating shops", before: describe(removed, "removed"), after: describe(added, "added") };
}

// Both inputs are validated offer terms, either from the scoped offer list
// or from the editor's successful preview validation. Use the same change
// rules for the summary, the editable review and the saved confirmation.
export function compareOfferTerms(published, draft, locations) {
  if (!published || !draft) return [];
  const rows = [];
  function compare(field, read, display = String) {
    const before = read(published), after = read(draft);
    if (before !== after) rows.push({ field, before: display(before), after: display(after) });
  }
  compare("Offer name", t => t.title);
  compare("Category", t => categories[t.category]);
  compare("Discount", offerBenefit);
  compare("Currency", t => t.currency);
  compare("Minimum spend", spend);
  compare("Shopper use", t => t.usage === "SINGLE_USE" ? "Once per shopper" : "Reusable");
  compare("Uses per shopper", t => t.perShopperLimit);
  compare("Daily uses per shopper", t => t.perShopperDailyLimit);
  compare("Total uses across all shoppers", t => t.totalLimit);
  compare("Eligible days", offerWeekdayLabel);
  compare("Time zone", t => t.timezone);
  for (const [field, key] of [["Valid from", "startsAt"], ["Valid until", "endsAt"]]) {
    if (Date.parse(published[key]) !== Date.parse(draft[key]) || published.timezone !== draft.timezone) {
      compare(field, t => localDate(t[key], t.timezone));
    }
  }
  const shops = shopChanges(published.locationIds, draft.locationIds, locations);
  if (shops) rows.push(shops);
  compare("Combines with other offers", t => t.combinable, value => value ? "Yes" : "No");
  compare("Issued coupons when paused", t => t.pausedClaimsPolicy,
    policy => policy === "HONOUR_ISSUED" ? "Honour published terms" : "Block while paused");
  for (const [field, key] of [["Description", "description"], ["Exclusions", "exclusions"], ["Offer terms", "legalTerms"]]) {
    // Textareas normalise line endings. A literal dash must remain distinct
    // from an empty field even when used as the only text in that field.
    const empty = published[key] === "—" || draft[key] === "—" ? "Empty" : "—";
    compare(field, t => t[key].replace(/\r\n?/g, "\n"), text => text || empty);
  }
  return rows;
}
