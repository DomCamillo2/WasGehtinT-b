/**
 * Ingest `source` values written to external_events_cache (fetch / refresh pipeline).
 * Keep aligned with scrapers in official-venues.ts and external-events-fetch-service.ts.
 * Do not include instagram — cron inserts use source "instagram" and must not be swept by refresh.
 */
export const EXTERNAL_EVENTS_FETCH_STALE_SOURCES = [
  "kuckuck",
  "clubhaus",
  "schlachthaus",
  "epplehaus",
  "tuebingen-market",
  "tuebingen-flohmarkt",
  "tuebingen-highlights",
  "uni-tuebingen",
  "sudhaus",
  "club-voltaire",
  "dai",
  "partykel",
  "diginights",
  "official-scraper",
] as const;

/**
 * Sources whose dates carry explicit years (official city "Vorschau"), so big annual events
 * (Stocherkahnrennen, Sommerfest …) may be listed beyond the default ~160-day ghost guard.
 */
export const EXTERNAL_EVENTS_LONG_HORIZON_MS: Readonly<Record<string, number>> = {
  "tuebingen-highlights": 400 * 24 * 60 * 60 * 1000,
};

function redditIngestSources(): string[] {
  return (process.env.EXTERNAL_EVENTS_REDDIT_SUBREDDITS ?? "tuebingen,reutlingen,stuttgart")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value.length > 0)
    .map((sub) => `reddit-${sub}`);
}

/** Sources whose stale rows are removed after each refresh sync (new scraped_at window). */
export function externalEventsFetchStaleSourceKeys(): string[] {
  return [...EXTERNAL_EVENTS_FETCH_STALE_SOURCES, ...redditIngestSources()];
}
