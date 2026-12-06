/**
 * `external_events_cache.category_slug` has a foreign key to `event_categories(slug)`.
 * One unknown slug fails the whole batch upsert, so every write goes through this.
 */
export const ALLOWED_EVENT_CATEGORY_SLUGS: ReadonlySet<string> = new Set([
  "club",
  "community",
  "concert",
  "exhibition",
  "family",
  "festival",
  "flea-market",
  "food-drinks",
  "market",
  "other",
  "party",
  "politics",
  "theater",
  "workshop",
]);

/** Scraper/LLM slugs that have a clear equivalent in the allowed set. */
const CATEGORY_SLUG_ALIASES: Record<string, string> = {
  culture: "other",
  kultur: "other",
  music: "concert",
  nightlife: "party",
  flohmarkt: "flea-market",
  fleamarket: "flea-market",
  food: "food-drinks",
  "food-and-drink": "food-drinks",
  art: "exhibition",
  sport: "other",
  sports: "other",
  uni: "community",
  university: "community",
};

export type NormalizedCategorySlug = { slug: string | null; unknown: string | null };

/** null/empty stays null; allowed slugs pass; aliases are mapped; anything else becomes "other". */
export function normalizeCategorySlug(raw: string | null | undefined): NormalizedCategorySlug {
  const value = raw?.trim().toLowerCase() ?? "";
  if (!value) return { slug: null, unknown: null };
  if (ALLOWED_EVENT_CATEGORY_SLUGS.has(value)) return { slug: value, unknown: null };
  const alias = CATEGORY_SLUG_ALIASES[value];
  return { slug: alias ?? "other", unknown: value };
}
