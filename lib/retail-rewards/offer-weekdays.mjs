// ISO weekdays, Monday = 1. An omitted restriction on legacy terms means every day.
export const OFFER_WEEKDAYS = Object.freeze(
  ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
    .map((label, index) => Object.freeze({ value: index + 1, label, short: label.slice(0, 3) }))
);

export function validOfferWeekdays(days) {
  if (days === undefined) return true;
  if (!Array.isArray(days) || !days.length || days.length > 7) return false;
  let previous = 0;
  for (const value of days) {
    if (!Number.isInteger(value) || value <= previous || value > 7) return false;
    previous = value;
  }
  return true;
}

export function offerWeekdayLabel(terms) {
  const days = terms?.eligibleWeekdays;
  if (!validOfferWeekdays(days)) return "Days unavailable";
  if (!days || days.length === 7) return "Every day";
  return days.map(day => OFFER_WEEKDAYS[day - 1].short).join(", ");
}

// Use the voucher's local calendar date, independent of the handset, server
// time zone and the number of hours in a daylight-saving transition day.
function localDay(terms, date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime()) || !terms.timezone) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: terms.timezone, year: "numeric", month: "numeric", day: "numeric"
    }).formatToParts(date);
    const field = type => Number(parts.find(p => p.type === type).value);
    const civil = new Date(0);
    civil.setUTCFullYear(field("year"), field("month") - 1, field("day"));
    return civil;
  } catch { return null; }
}

export function isOfferWeekday(terms, date = new Date()) {
  if (!terms || !validOfferWeekdays(terms.eligibleWeekdays)) return false;
  if (!terms.eligibleWeekdays) return true;
  const day = localDay(terms, date);
  return day !== null && terms.eligibleWeekdays.includes(day.getUTCDay() || 7);
}

// Checkout codes live for at most five minutes. Find the first disallowed
// instant inside that short interval without guessing an offset for midnight.
// The claim itself keeps its original deadline and can span more than one day.
export function limitCodeExpiryToOfferDay(terms, now, expiresAt) {
  if (!terms.eligibleWeekdays || expiresAt <= now) return expiresAt;
  if (!isOfferWeekday(terms, now)) return now;
  let low = now.getTime(), high = expiresAt.getTime() - 1;
  if (isOfferWeekday(terms, new Date(high))) return expiresAt;
  while (high - low > 1) {
    const mid = low + Math.floor((high - low) / 2);
    if (isOfferWeekday(terms, new Date(mid))) low = mid;
    else high = mid;
  }
  return new Date(high);
}

// A coupon ending at local midnight has no usable time on that last date.
// Compare calendar dates, never add 24 hours to an actual checkout instant.
// Parsing an immutable revision checks its entire window. Publication and
// discovery also pass a server time, so past days cannot make an offer usable.
export function offerWindowIncludesWeekday(terms, from) {
  const startsAt = Date.parse(terms.startsAt), endsAt = Date.parse(terms.endsAt);
  const start = from === undefined ? startsAt : Math.max(startsAt, from.getTime());
  if (!(start < endsAt)) return false;
  if (!terms.eligibleWeekdays) return true;
  const first = localDay(terms, new Date(start));
  const last = localDay(terms, new Date(endsAt - 1));
  if (!first || !last) return false;
  const span = (last.getTime() - first.getTime()) / 86_400_000;
  return terms.eligibleWeekdays.some(day => (day - first.getUTCDay() + 7) % 7 <= span);
}
