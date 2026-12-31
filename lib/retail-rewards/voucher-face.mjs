const palettes = Object.freeze({
  DINING: "dining", RESTAURANTS: "dining", TECH: "tech", ELECTRONICS: "tech",
  FASHION: "fashion", COFFEE: "coffee", ENTERTAINMENT: "entertainment", LEISURE: "entertainment",
  WELLNESS: "wellness", HEALTH: "wellness", BEAUTY: "wellness"
});

export function categoryPalette(category) {
  return palettes[String(category || "").toUpperCase()] || "tech";
}

export function voucherExpiry(terms) {
  return new Intl.DateTimeFormat("en-GB", { month: "2-digit", year: "2-digit", timeZone: terms.timezone }).format(new Date(terms.endsAt));
}
