/**
 * Discover loads a rolling window of weeks from today. Shared by the page service (server)
 * and the feed (client) so "Mehr anzeigen" and the calendar agree on the limit.
 *
 * ~13 months so big annual city events (Stocherkahnrennen, Sommerfest …) are reachable.
 */
export const DISCOVER_DEFAULT_WEEKS = 4;
export const DISCOVER_MAX_WEEKS = 56;

/** Small steps near-term (dense feed), bigger steps further out (sparse highlights). */
export function nextDiscoverWeeks(currentWeeks: number): number {
  const step = currentWeeks < 12 ? 4 : 8;
  return Math.min(DISCOVER_MAX_WEEKS, currentWeeks + step);
}
