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

const NIGHTLIFE_TEXT = /\b(club|party|dj|tanz\w*|rave|techno|house|disco|aftershow|dancefloor)\b/i;

/** First match wins. Order matters: specific before generic. */
const TEXT_RULES: Array<{ slug: string; pattern: RegExp }> = [
  { slug: "politics", pattern: /\b(kundgebung|demonstration|antifa|antirass\w*|rechte\s+aktivit\w*)\b/i },
  { slug: "family", pattern: /\b(kinder\w*|familien\w*)\b/i },
  { slug: "theater", pattern: /\b(theater|kabarett|comedy|zirkus|lesung|buchvorstellung|literar\w*|kleinkunst|slam)\b/i },
  { slug: "exhibition", pattern: /\b(ausstellung|vernissage|museum|f\u00fchrung|galerie)\b/i },
  { slug: "festival", pattern: /\b(festival|\w*fest)\b/i },
  { slug: "market", pattern: /\b(\w*markt|messe)\b/i },
  { slug: "concert", pattern: /\b(konzert\w*|jazz\w*|quartett|quintett|trio|band|big\s*band|orchester|jam[\s-]?session|live|tour|metal\w*|punk)\b/i },
  { slug: "workshop", pattern: /\b(workshop|vortrag|vorlesung|seminar|kolloquium|symposium)\b/i },
];

function inferSlugFromText(text: string): string | null {
  for (const rule of TEXT_RULES) {
    if (rule.pattern.test(text)) return rule.slug;
  }
  return null;
}

/**
 * null/empty stays null; allowed slugs pass; aliases are mapped; anything else becomes "other".
 * With `text` (title + description) the generic slugs scrapers emit ("culture", "other", and a
 * "party" given to non-party shows) are refined to the closest allowed slug.
 */
export function normalizeCategorySlug(raw: string | null | undefined, text?: string): NormalizedCategorySlug {
  const value = raw?.trim().toLowerCase() ?? "";
  if (!value) return { slug: null, unknown: null };

  let slug: string;
  let unknown: string | null = null;
  if (ALLOWED_EVENT_CATEGORY_SLUGS.has(value)) {
    slug = value;
  } else {
    slug = CATEGORY_SLUG_ALIASES[value] ?? "other";
    unknown = value;
  }

  const probe = text?.trim() ?? "";
  if (probe) {
    const generic = slug === "other" || value === "culture";
    const mislabeledParty = (slug === "party" || slug === "club") && !NIGHTLIFE_TEXT.test(probe);
    if (generic || mislabeledParty) {
      const inferred = inferSlugFromText(probe);
      if (inferred) slug = inferred;
      else if (mislabeledParty) slug = "other";
    }
  }
  return { slug, unknown };
}
