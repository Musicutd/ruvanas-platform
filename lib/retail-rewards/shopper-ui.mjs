import { offerBenefit, offerDateLabel } from "./offer-ui.mjs";
import { isOfferWeekday, offerWeekdayLabel, validOfferWeekdays } from "./offer-weekdays.mjs";

// Presentation only. Eligibility, shopper authority and publication consent are
// checked on the server for each read; these helpers confer no access.
export function shopperMoney(minor, currency) {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(minor / 100);
}

// A restricted day affects checkout, never the number of remaining uses.
export function shopperRedemptionDays(terms, date) {
  const days = terms?.eligibleWeekdays;
  if (!validOfferWeekdays(days)) return { weekdays: null, offDay: true };
  if (!days || days.length === 7) return { weekdays: null, offDay: false };
  return { weekdays: `${offerWeekdayLabel(terms)} (${terms.timezone})`, offDay: !isOfferWeekday(terms, date) };
}

export function shopperCouponSummary(terms, date) {
  return {
    ...shopperRedemptionDays(terms, date),
    benefit: offerBenefit(terms),
    spend: terms.minimumSpendMinor > 0 ? `When you spend ${shopperMoney(terms.minimumSpendMinor, terms.currency)} or more` : "No minimum spend",
    usage: terms.usage === "SINGLE_USE" ? "Once per shopper" : `Up to ${terms.perShopperLimit} uses per shopper`,
    daily: terms.usage === "SINGLE_USE" ? "No repeat use by the same shopper" : `No more than ${terms.perShopperDailyLimit} ${terms.perShopperDailyLimit === 1 ? "use" : "uses"} per day`,
    starts: offerDateLabel(terms.startsAt, terms.timezone),
    ends: offerDateLabel(terms.endsAt, terms.timezone),
    combinable: terms.combinable ? "Can be combined with other offers" : "Cannot be combined with other offers",
    pause: terms.pausedClaimsPolicy === "HONOUR_ISSUED" ? "If the shop pauses this offer, already-issued claims keep their published terms." : "If the shop pauses this offer, already-issued claims cannot be used while it is paused."
  };
}

export function shopperInitials(name) {
  return String(name).trim().split(/\s+/).filter(Boolean).slice(0, 2).map(word => [...word][0]).join("").toLocaleUpperCase("en");
}

export function shopperReadPath(apiBase, { shopSlug, offerSlug, category = "", search = "", locality = "", countryCode = "", locations = false, page = 1 } = {}) {
  let path = `${apiBase}/${locations ? "locations" : "shops"}`;
  if (shopSlug) path += `/${encodeURIComponent(shopSlug)}`;
  if (offerSlug) {
    if (!shopSlug) throw new Error("An offer must belong to a selected public shop.");
    return `${path}/offers/${encodeURIComponent(offerSlug)}`;
  }
  const query = new URLSearchParams({ page: String(page) });
  if (category) query.set("category", category);
  if (search.trim()) query.set("search", search.trim());
  if (locality) query.set("locality", locality);
  if (countryCode) query.set("countryCode", countryCode);
  return `${path}?${query}`;
}

export function shopperLocationKey(location) {
  return `${String(location.countryCode || "").toUpperCase()}:${String(location.locality || "").trim().normalize("NFKC").toLocaleLowerCase("en")}`;
}

// Location results are bounded candidate windows, not a complete directory.
// The same town may occur again on another page; never infer a shop count.
export function mergeShopperLocations(previous, next) {
  const found = new Map();
  for (const location of [...previous, ...next]) found.set(shopperLocationKey(location), location);
  return [...found.values()];
}

export function shopperVoucherUsage(offer) {
  const usage = offer?.usage, limit = offer?.terms?.perShopperLimit;
  if (!usage || !Number.isSafeInteger(limit) || limit < 1 || usage.limit !== limit ||
      !Number.isSafeInteger(usage.used) || usage.used < 0 ||
      usage.remaining !== Math.max(0, limit - usage.used) || !Number.isFinite(Date.parse(usage.asOf))) {
    return { known: false, exhausted: false, label: `Up to ${limit || "the allowed"} ${limit === 1 ? "use" : "uses"} per shopper` };
  }
  return { known: true, exhausted: usage.remaining === 0,
    label: `${usage.remaining} of ${limit} ${limit === 1 ? "use" : "uses"} left`,
    remaining: usage.remaining, limit, asOf: usage.asOf };
}

export function shopperShortExpiry(terms) {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: terms.timezone }).format(new Date(terms.endsAt));
}

// A receipt is permanent even when a reversal restores the offer's allowance.
// Only narrow the server's READY decision. The shop rechecks limits at checkout.
export function issuedVoucherState(claim, now = new Date()) {
  if (claim.status === "REDEEMED" || claim.status === "REVERSED") return claim.status;
  const expires = Date.parse(claim.expiresAt);
  if (claim.status === "EXPIRED" || expires <= now.getTime()) return "EXPIRED";
  if (claim.receipt || !(expires > now.getTime()) || !validOfferWeekdays(claim.terms.eligibleWeekdays)) return "UNAVAILABLE";
  if (!isOfferWeekday(claim.terms, now)) return "OFF_DAY";
  if (claim.status !== "READY") return "UNAVAILABLE";
  const usage = shopperVoucherUsage(claim);
  if (!usage.known) return "UNAVAILABLE";
  return usage.exhausted ? "EXHAUSTED" : "READY";
}

function searchText(value) {
  return value.trim().toLocaleLowerCase("en").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replaceAll("ħ", "h");
}

// One private page only. Keep the server's order and search display names only.
export function issuedVoucherPage(claims, search = "", now = new Date()) {
  const groups = { ready: [], receipts: [], unavailable: [] }, query = searchText(search);
  for (const claim of claims) {
    if (query && !searchText(claim.shop.name).includes(query) && !searchText(claim.terms.title).includes(query)) continue;
    const state = issuedVoucherState(claim, now);
    const group = state === "READY" ? groups.ready
      : state === "REDEEMED" || state === "REVERSED" ? groups.receipts : groups.unavailable;
    group.push({ claim, state });
  }
  return groups;
}
