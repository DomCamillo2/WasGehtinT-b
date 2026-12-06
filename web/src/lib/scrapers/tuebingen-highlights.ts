import * as cheerio from "cheerio";
import { sanitizeExternalEventTitle } from "@/lib/sanitize-event-title";
import { ExternalSourceFetchError, fetchSourceText } from "@/lib/scrapers/source-fetch";
import { berlinWallTimeToUtc } from "@/lib/timezone-berlin";
import { resolveTuebingenVenueCoordsFromText, TUEBINGEN_VENUE_COORDS } from "@/lib/tuebingen-venues";
import { PartyCard } from "@/lib/types";
import { TUEBINGEN_HIGHLIGHTS_INDEX_URL, TUEBINGEN_HIGHLIGHTS_URL, slugify } from "@/lib/scrapers/shared";

/**
 * Official "Vorschau" of big city events (Stocherkahnrennen, Flohmärkte, Sommerfest,
 * Umbrisch-Provenzalischer Markt, chocolART …) from tuebingen-info.de.
 * Lines look like `<strong>27.05.2027</strong> <a href="…">Stocherkahnrennen</a>. Venue<br>`.
 * Every date carries an explicit year — no year-bump guessing.
 */

export const TUEBINGEN_HIGHLIGHTS_SOURCE = "tuebingen-highlights";
/** Big annual events are announced far ahead; explicit years make a long horizon safe. */
export const TUEBINGEN_HIGHLIGHTS_MAX_FUTURE_MS = 400 * 24 * 60 * 60 * 1000;

type DayParts = { day: number; month: number; year: number };
export type HighlightLine = { start: DayParts; end: DayParts; rest: string };

// After normalization ("09./ 10.11. 2027" → "09./10.11.2027"):
//   "01.–06.12.2026", "13./14.03.2027", "30.04.–01.05.2027", "20.12.2026–14.03.2027", "27.05.2027"
const RANGE_RE =
  /^(\d{1,2})\.(?:(\d{1,2})\.(?:(\d{4}))?)?[–\-/]+(\d{1,2})\.(\d{1,2})\.(\d{4})\s*(.*)$/;
const SINGLE_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\s*(.*)$/;

export function parseHighlightLine(rawLine: string): HighlightLine | null {
  const line = rawLine
    .replace(/ /g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(\d)\s*([./–-])\s*(?=\d|[–\-/])/g, "$1$2")
    .replace(/([./])\s*([–\-/])\s*(?=\d)/g, "$1$2");
  if (!line || /^noch bis/i.test(line)) return null;

  const range = line.match(RANGE_RE);
  if (range) {
    const end = { day: Number(range[4]), month: Number(range[5]), year: Number(range[6]) };
    const startMonth = range[2] ? Number(range[2]) : end.month;
    const startYear = range[3]
      ? Number(range[3])
      : startMonth > end.month
        ? end.year - 1
        : end.year;
    return { start: { day: Number(range[1]), month: startMonth, year: startYear }, end, rest: range[7] };
  }

  const single = line.match(SINGLE_RE);
  if (single) {
    const day = { day: Number(single[1]), month: Number(single[2]), year: Number(single[3]) };
    return { start: day, end: day, rest: single[4] };
  }
  return null;
}

function toDayKey({ day, month, year }: DayParts): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function categorize(title: string): { slug: string; label: string } {
  if (/flohmarkt/i.test(title)) return { slug: "flea-market", label: "Flohmarkt" };
  if (/markt\b|markt$/i.test(title)) return { slug: "market", label: "Markt" };
  return { slug: "culture", label: "Kultur" };
}

export function parseTuebingenHighlightsHtml(html: string, nowMs: number = Date.now()): PartyCard[] {
  const $ = cheerio.load(html);
  const root = $("main").length ? $("main") : $("body");
  const events: PartyCard[] = [];
  const seen = new Set<string>();

  root.find("p, li").each((_, block) => {
    const fragments = ($(block).html() ?? "").split(/<br\s*\/?>/i);
    for (const fragment of fragments) {
      const $fragment = cheerio.load(`<div>${fragment}</div>`);
      const text = $fragment("div").text();
      const parsed = parseHighlightLine(text);
      if (!parsed) continue;

      const startKey = toDayKey(parsed.start);
      const endKey = toDayKey(parsed.end);
      if (!startKey || !endKey) continue;

      const startsAt = berlinWallTimeToUtc(startKey, 10, 0);
      const endsAt = berlinWallTimeToUtc(endKey, 22, 0);
      if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) continue;
      if (endsAt.getTime() < nowMs) continue;
      if (startsAt.getTime() > nowMs + TUEBINGEN_HIGHLIGHTS_MAX_FUTURE_MS) continue;
      // Long exhibitions / season-long series are not "events" for the feed.
      if (endsAt.getTime() - startsAt.getTime() > 35 * 24 * 60 * 60 * 1000) continue;

      // Linked title + optional "(detail). Venue" suffix: `<a>Reitturnier</a> (Dressur). Lustnau`.
      // Unlinked lines use " . " as the venue separator: `Reitturnier . Bühl`.
      const anchorText = $fragment("a").first().text().replace(/\s+/g, " ").trim();
      const anchorAt = anchorText ? parsed.rest.indexOf(anchorText) : -1;
      let rawTitle: string;
      let venue: string;
      if (anchorAt >= 0) {
        const suffix = parsed.rest.slice(anchorAt + anchorText.length).trim();
        const detail = suffix.match(/^(\([^)]*\))/)?.[1] ?? "";
        rawTitle = `${anchorText}${detail ? ` ${detail}` : ""}`;
        venue = suffix.slice(detail.length).replace(/^[\s.·,–-]+/, "").trim();
      } else {
        const [titlePart, ...venueParts] = parsed.rest.split(/\s+\.\s+/);
        rawTitle = titlePart;
        venue = venueParts.join(", ").trim();
      }
      rawTitle = rawTitle.replace(/\.\s*$/, "").trim();
      venue = venue.replace(/\.\s*$/, "").trim();
      if (rawTitle.length < 3) continue;

      const href = $fragment("a[href]").first().attr("href")?.trim();
      let externalLink = TUEBINGEN_HIGHLIGHTS_URL;
      if (href) {
        try {
          externalLink = new URL(href, TUEBINGEN_HIGHLIGHTS_URL).toString();
        } catch {
          // keep overview URL
        }
      }

      const description = venue
        ? `Tübinger Highlight – ${venue}`
        : "Tübinger Highlight (Vorschau der Stadt Tübingen)";
      const title = sanitizeExternalEventTitle(rawTitle, {
        description,
        externalLink,
        fallback: "Tübingen Highlight",
      }).slice(0, 140);

      const id = `${TUEBINGEN_HIGHLIGHTS_SOURCE}-${startKey}-${slugify(title)}`;
      if (seen.has(id)) continue;
      seen.add(id);

      const coords =
        resolveTuebingenVenueCoordsFromText(`${title} ${venue}`)?.coords ?? TUEBINGEN_VENUE_COORDS.tuebingenCenter;
      const category = categorize(title);

      events.push({
        id,
        source: TUEBINGEN_HIGHLIGHTS_SOURCE,
        title,
        description,
        starts_at: startsAt.toISOString(),
        ends_at: endsAt.toISOString(),
        max_guests: 0,
        contribution_cents: 0,
        public_lat: coords.lat,
        public_lng: coords.lng,
        is_external: true,
        external_link: externalLink,
        vibe_label: "Stadt-Highlight",
        spots_left: 0,
        location_name: venue || "Tübingen",
        category_slug: category.slug,
        category_label: category.label,
        event_scope: "daytime",
        is_all_day: true,
        audience_label: "Alle",
        price_info: null,
      } as PartyCard);
    }
  });

  return events.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

const REQUEST_HEADERS = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" };

/** The page slug changes yearly ("vorschau-2026-2027" → "vorschau-2027-2028"); pick the newest link. */
async function resolveHighlightsUrl(): Promise<string> {
  try {
    const html = await fetchSourceText(TUEBINGEN_HIGHLIGHTS_SOURCE, TUEBINGEN_HIGHLIGHTS_INDEX_URL, {
      headers: REQUEST_HEADERS,
    });
    const $ = cheerio.load(html);
    const links = $("a[href*='vorschau-']")
      .map((_, el) => $(el).attr("href") ?? "")
      .get()
      .filter((href) => /vorschau-\d{4}/.test(href))
      .map((href) => new URL(href, TUEBINGEN_HIGHLIGHTS_INDEX_URL).toString())
      .sort((a, b) => b.localeCompare(a));
    if (links[0]) return links[0];
  } catch (error) {
    console.warn("[tuebingen-highlights] Index lookup failed; using fallback URL.", error);
  }
  return TUEBINGEN_HIGHLIGHTS_URL;
}

export async function fetchTuebingenHighlightEvents(): Promise<PartyCard[]> {
  try {
    const url = await resolveHighlightsUrl();
    const html = await fetchSourceText(TUEBINGEN_HIGHLIGHTS_SOURCE, url, { headers: REQUEST_HEADERS });
    return parseTuebingenHighlightsHtml(html);
  } catch (error) {
    if (error instanceof ExternalSourceFetchError) throw error;
    throw new ExternalSourceFetchError(
      TUEBINGEN_HIGHLIGHTS_SOURCE,
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
}
