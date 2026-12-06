import "server-only";

import * as cheerio from "cheerio";
import { unstable_cache } from "next/cache";
import { enrichExternalEventCategories } from "@/lib/external-event-categorization";
import { fetchSourceText } from "@/lib/scrapers/source-fetch";
import { berlinDayKeyFromDate, berlinWallTimeToUtc, resolveYearlessBerlinDate } from "@/lib/timezone-berlin";
import { PartyCard } from "@/lib/types";
import {
  fetchSchlachthausEvents,
  fetchDignightsEvents,
  fetchEpplehausEvents,
  fetchTuebingenFleaMarketEvents,
  fetchTuebingenMarketEvents,
  fetchUniCalendarEvents,
  fetchSudhausEvents,
  fetchClubVoltaireEvents,
  fetchDaiEvents,
  fetchPartykelEvents,
  fetchTuebingenHighlightEvents,
  fetchRedditEventBatches,
  type SourceScrapeResult,
} from "@/lib/scrapers/official-venues";
import { EXTERNAL_EVENTS_LONG_HORIZON_MS } from "@/lib/external-event-sources";
import { discoverImportantEventSourceCandidates } from "@/lib/scrapers/source-discovery";

const KUCKUCK_PROGRAM_URL = "https://kuckuck-bar.de/wochenprogramm/";
const KUCKUCK_LAT = 48.5413588;
const KUCKUCK_LNG = 9.0599431;
const FSRVV_CLUBHAUS_URL_OVERRIDE = process.env.CLUBHAUS_EVENTS_URL?.trim() || null;
const FSRVV_CLUBHAUS_FALLBACK_URL = "https://www.fsrvv.de/2026/07/24/clubhausfeste-wise-26-27/";
const FSRVV_CLUBHAUS_SEARCH_URL = "https://www.fsrvv.de/?s=clubhaus";
const CLUBHAUS_LAT = 48.5243852;
const CLUBHAUS_LNG = 9.0605991;

/**
 * FSRVV posts a new "Clubhausfest-Termine" article every semester. Pick the newest one from
 * the site search so the source does not silently go stale; CLUBHAUS_EVENTS_URL still wins.
 */
async function resolveClubhausEventsUrl(): Promise<string> {
  if (FSRVV_CLUBHAUS_URL_OVERRIDE) {
    return FSRVV_CLUBHAUS_URL_OVERRIDE;
  }
  try {
    const html = await fetchSourceText("clubhaus", FSRVV_CLUBHAUS_SEARCH_URL);
    const matches = Array.from(
      html.matchAll(/https:\/\/www\.fsrvv\.de\/(\d{4})\/(\d{2})\/(\d{2})\/clubhaus[a-z0-9-]*\//gi),
    );
    const newest = matches
      .map((match) => ({ url: match[0], key: `${match[1]}${match[2]}${match[3]}` }))
      .sort((left, right) => right.key.localeCompare(left.key))[0];
    if (newest) {
      return newest.url;
    }
    logExternalSourceWarning("clubhaus", "No Clubhausfest post found via FSRVV search; using fallback URL.");
  } catch (error) {
    logExternalSourceWarning("clubhaus", "FSRVV search failed; using fallback URL.", error);
  }
  return FSRVV_CLUBHAUS_FALLBACK_URL;
}

function logExternalSourceWarning(source: string, message: string, details?: unknown): void {
  if (details === undefined) {
    console.warn(`[external-events:${source}] ${message}`);
    return;
  }

  console.warn(`[external-events:${source}] ${message}`, details);
}

function logExternalSourceFailure(source: string, error: unknown): void {
  console.error(`[external-events:${source}] Fetch failed:`, error);
}

export type ExternalEventsFetchBundle = {
  events: PartyCard[];
  sourcesSucceeded: string[];
  sourcesFailed: Array<{ source: string; error: string }>;
  /** Fetched OK but parsed zero events — usually markup drift. Not stale-swept. */
  sourcesEmpty: string[];
};

type ParsedEvent = {
  dateKey: string;
  startsAt: string;
  title: string;
  description: string;
  musicGenre: string | null;
};

const CANCELLED_EVENT_PATTERNS: Array<{ pattern: RegExp; description: string }> = [
  { pattern: /\bausfall\b/i, description: "ausfall" },
  { pattern: /\babgesagt\b/i, description: "abgesagt" },
  { pattern: /\bcancelled\b/i, description: "cancelled" },
  { pattern: /\bcanceled\b/i, description: "canceled" },
  { pattern: /\bcancel\b/i, description: "cancel" },
  { pattern: /\bf\u00e4llt\s+aus\b/i, description: "f\u00e4llt aus" },
];

function validateCancellationPatterns(): void {
  for (const { pattern, description } of CANCELLED_EVENT_PATTERNS) {
    try {
      void pattern.test(description);
    } catch (error) {
      console.error("[external-events] Invalid cancellation regex pattern:", description, error);
    }
  }
}

validateCancellationPatterns();

function isCancelledOrOutageEvent(event: PartyCard): boolean {
  const content = [event.title, event.description, event.vibe_label, event.external_link]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ");

  if (!content) {
    return false;
  }

  return CANCELLED_EVENT_PATTERNS.some(({ pattern }) => pattern.test(content));
}

function toIsoDate(day: number, month: number): string | null {
  // Weekly program: allow ~36h past, reject year-bumps beyond 3 weeks.
  const resolved = resolveYearlessBerlinDate(day, month, 20, 0, {
    maxPastMs: 36 * 60 * 60 * 1000,
    maxFutureMs: 21 * 24 * 60 * 60 * 1000,
  });
  return resolved ? resolved.toISOString() : null;
}

function normalizeChunk(input: string): string {
  return input
    .replace(/\s+/g, " ")
    .replace(/([a-z\u00e4\u00f6\u00fc\u00df])([A-Z\u00c4\u00d6\u00dc])/g, "$1 $2")
    .trim();
}

function toTitle(raw: string): string {
  const normalized = normalizeChunk(raw);
  if (!normalized) {
    return "Kuckuck Event";
  }

  const firstSentence = normalized.split(/[.!?]/)[0]?.trim() ?? normalized;
  const titleBase = firstSentence.includes(" - ")
    ? firstSentence.split(" - ")[0]?.trim() || firstSentence
    : firstSentence;

  const words = titleBase.split(" ").filter(Boolean);
  return words.slice(0, 8).join(" ").trim() || "Kuckuck Event";
}

const MUSIC_GENRE_PATTERNS: Array<{ regex: RegExp; label: string }> = [
  { regex: /techno|acid\s*techno/i, label: "Techno" },
  { regex: /house|deep\s*house|afro\s*house/i, label: "House" },
  { regex: /drum\s*&?\s*bass|dnb/i, label: "Drum & Bass" },
  { regex: /hip\s*hop|rap|trap/i, label: "Hip-Hop" },
  { regex: /reggaeton|latin/i, label: "Reggaeton" },
  { regex: /rnb|r\s*&\s*b/i, label: "R&B" },
  { regex: /electro|edm/i, label: "Electro" },
  { regex: /disco|funk/i, label: "Disco/Funk" },
  { regex: /rock|indie|metal|punk/i, label: "Rock/Indie" },
  { regex: /karaoke/i, label: "Karaoke" },
  { regex: /90s|2000s|80s/i, label: "Classics" },
  { regex: /mixed\s*music|all\s*styles|querbeet/i, label: "Mixed" },
];

function inferMusicGenre(text: string): string | null {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return null;
  }

  for (const pattern of MUSIC_GENRE_PATTERNS) {
    if (pattern.regex.test(normalized)) {
      return pattern.label;
    }
  }

  return null;
}

function parseWeeklyProgram(rawText: string): ParsedEvent[] {
  const text = normalizeChunk(rawText);
  const tokenRegex = /(MO|DI|MI|DO|FR|SA|SO)\s*(\d{1,2})\.(\d{1,2})/g;
  const matches = Array.from(text.matchAll(tokenRegex));

  if (!matches.length) {
    return [];
  }

  const events: ParsedEvent[] = [];

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const next = matches[index + 1];

    const matchIndex = match.index ?? 0;
    const currentToken = match[0] ?? "";
    const chunkStart = matchIndex + currentToken.length;
    const chunkEnd = next?.index ?? text.length;
    const body = text.slice(chunkStart, chunkEnd).trim();

    const day = Number(match[2]);
    const month = Number(match[3]);
    const startsAt = toIsoDate(day, month);

    if (!startsAt) {
      continue;
    }

    const dateKey = `${String(day).padStart(2, "0")}.${String(month).padStart(2, "0")}`;
    events.push({
      dateKey,
      startsAt,
      title: toTitle(body),
      description: normalizeChunk(body).slice(0, 240),
      musicGenre: inferMusicGenre(body),
    });
  }

  return events;
}

async function fetchKuckuckEvents(): Promise<PartyCard[]> {
  const html = await fetchSourceText("kuckuck", KUCKUCK_PROGRAM_URL);
  const $ = cheerio.load(html);
  const text = $("body").text();
  const parsed = parseWeeklyProgram(text);

  return parsed.slice(0, 14).map((event) => ({
    id: `kuckuck-${event.dateKey.replace(".", "-")}-${event.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")}`,
    source: "kuckuck",
    title: event.title,
    description: event.description || "Kuckuck Event in T\u00fcbingen",
    starts_at: event.startsAt,
    ends_at: new Date(new Date(event.startsAt).getTime() + 4 * 60 * 60 * 1000).toISOString(),
    max_guests: 0,
    contribution_cents: 0,
    public_lat: KUCKUCK_LAT,
    public_lng: KUCKUCK_LNG,
    is_external: true,
    external_link: null,
    vibe_label: "Kuckuck",
    spots_left: 0,
    location_name: "Kuckuck",
    music_genre: event.musicGenre,
    event_scope: "nightlife" as const,
    category_slug: "party",
    category_label: "Party",
  }));
}

function parseClubhausDate(day: number, month: number, year: number): string | null {
  const pad = (n: number) => String(n).padStart(2, "0");
  const candidate = berlinWallTimeToUtc(`${year}-${pad(month)}-${pad(day)}`, 20, 0);
  if (Number.isNaN(candidate.getTime())) {
    return null;
  }
  return candidate.toISOString();
}

function normalizeFsrvvTitle(raw: string): string {
  const clean = raw.replace(/\s+/g, " ").replace(/\s*\|\s*/g, " ").trim();
  if (!clean) {
    return "Clubhausfest";
  }

  if (clean.toLowerCase().includes("ausfall")) {
    return clean;
  }

  return `Clubhausfest: ${clean}`;
}

function normalizeForDedupe(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function buildEventSignature(event: PartyCard): string {
  const startsAt = new Date(event.starts_at);
  const dayKey = Number.isNaN(startsAt.getTime())
    ? "unknown-day"
    : berlinDayKeyFromDate(startsAt) || startsAt.toISOString().slice(0, 10);

  const location = normalizeForDedupe(event.location_name ?? "");
  const title = normalizeForDedupe(event.title ?? "");
  return `${dayKey}|${location}|${title}`;
}

const HIGHLIGHT_STOPWORDS = new Set(["tubinger", "tuebinger", "tubingen", "tuebingen", "festival"]);

function significantTitleWords(title: string | null | undefined): Set<string> {
  return new Set(
    normalizeForDedupe(title)
      .split(" ")
      .filter((word) => word.length >= 6 && !HIGHLIGHT_STOPWORDS.has(word))
      // 6-char stems so German compounds match ("fruhlings-" ~ "fruhlingsmarkt").
      .map((word) => word.slice(0, 6)),
  );
}

/**
 * City "Vorschau" highlights overlap venue/market scrapers (e.g. "Frühlings- und Antiquitätenmarkt"
 * vs "Antiquitäten- und Frühlingsmarkt"). Prefer the more specific venue row on the same day.
 */
function isHighlightDuplicateOfVenueEvent(event: PartyCard, all: PartyCard[]): boolean {
  if (event.source !== "tuebingen-highlights") return false;
  const day = berlinDayKeyFromDate(new Date(event.starts_at));
  const words = significantTitleWords(event.title);
  if (!day || words.size === 0) return false;
  return all.some((other) => {
    if (other === event || other.source === "tuebingen-highlights") return false;
    if (berlinDayKeyFromDate(new Date(other.starts_at)) !== day) return false;
    for (const word of significantTitleWords(other.title)) {
      if (words.has(word)) return true;
    }
    return false;
  });
}

function scoreEventForDedupe(event: PartyCard): number {
  let score = 0;
  if (Number.isFinite(event.public_lat) && Number.isFinite(event.public_lng)) score += 2;
  if (typeof event.external_link === "string" && event.external_link.trim().length > 0) score += 1;
  if (typeof event.description === "string" && event.description.trim().length > 24) score += 1;
  return score;
}

async function fetchFsrvvClubhausEvents(): Promise<PartyCard[]> {
  const html = await fetchSourceText("clubhaus", await resolveClubhausEventsUrl());
  const $ = cheerio.load(html);
  const tableRows = $("article table tr");
  const parsedEvents: Array<{
    day: number;
    month: number;
    year: number;
    title: string;
  }> = [];

  tableRows.each((_, row) => {
    const cells = $(row)
      .find("td")
      .map((__, cell) => $(cell).text().trim())
      .get();

    if (cells.length < 2) {
      return;
    }

    const dateText = cells[0] ?? "";
    const titleText = cells[1] ?? "";
    const match = dateText.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);

    if (!match) {
      return;
    }

    // Empty slots are listed as "/" or "-" — no fest that week.
    if (!/[a-z0-9\u00c0-\u024f]/i.test(titleText)) {
      return;
    }

    parsedEvents.push({
      day: Number(match[1]),
      month: Number(match[2]),
      year: Number(match[3]),
      title: normalizeFsrvvTitle(titleText),
    });
  });

  if (!parsedEvents.length) {
    const fallbackText = $("article").text();
    const regex = /(\d{2})\.(\d{2})\.(\d{4})\s*\|\s*([^\n]+)/g;
    for (const match of fallbackText.matchAll(regex)) {
      parsedEvents.push({
        day: Number(match[1]),
        month: Number(match[2]),
        year: Number(match[3]),
        title: normalizeFsrvvTitle((match[4] ?? "").trim()),
      });
    }
  }

  if (!parsedEvents.length) {
    logExternalSourceWarning(
      "clubhaus",
      "No parsable events found in primary table or fallback text.",
    );
  }

  return parsedEvents
    .map((event) => {
      const startsAt = parseClubhausDate(event.day, event.month, event.year);
      if (!startsAt) {
        return null;
      }

      const dateKey = `${String(event.day).padStart(2, "0")}-${String(event.month).padStart(2, "0")}-${event.year}`;

      return {
        id: `clubhaus-${dateKey}-${event.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")}`,
        source: "clubhaus",
        title: event.title,
        description: "Offizieller Clubhausfesttermin (FSRVV), Wilhelmstra\u00dfe 30, 72074 T\u00fcbingen",
        starts_at: startsAt,
        ends_at: new Date(new Date(startsAt).getTime() + 4 * 60 * 60 * 1000).toISOString(),
        max_guests: 0,
        contribution_cents: 0,
        public_lat: CLUBHAUS_LAT,
        public_lng: CLUBHAUS_LNG,
        is_external: true,
        external_link: null,
        vibe_label: "Clubhausfest",
        spots_left: 0,
        location_name: "Clubhaus",
        music_genre: inferMusicGenre(event.title),
        event_scope: "nightlife",
        category_slug: "party",
        category_label: "Party",
      } as PartyCard;
    })
    .filter((event): event is PartyCard => Boolean(event));
}

async function runSource(
  source: string,
  fetcher: () => Promise<PartyCard[]>,
): Promise<SourceScrapeResult> {
  try {
    const events = await fetcher();
    return { source, ok: true, events };
  } catch (error) {
    logExternalSourceFailure(source, error);
    return {
      source,
      ok: false,
      events: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const getCachedExternalEventsBundle = unstable_cache(
  async (): Promise<ExternalEventsFetchBundle> => {
    const nowMs = Date.now();
    const [
      kuckuck,
      clubhaus,
      schlachthaus,
      dignights,
      epplehaus,
      tuebingenMarket,
      tuebingenFleaMarket,
      uniCalendar,
      sudhaus,
      clubVoltaire,
      dai,
      partykel,
      highlights,
      redditBatches,
    ] = await Promise.all([
      runSource("kuckuck", fetchKuckuckEvents),
      runSource("clubhaus", fetchFsrvvClubhausEvents),
      runSource("schlachthaus", fetchSchlachthausEvents),
      runSource("diginights", fetchDignightsEvents),
      runSource("epplehaus", fetchEpplehausEvents),
      runSource("tuebingen-market", fetchTuebingenMarketEvents),
      runSource("tuebingen-flohmarkt", fetchTuebingenFleaMarketEvents),
      runSource("uni-tuebingen", fetchUniCalendarEvents),
      runSource("sudhaus", fetchSudhausEvents),
      runSource("club-voltaire", fetchClubVoltaireEvents),
      runSource("dai", fetchDaiEvents),
      runSource("partykel", fetchPartykelEvents),
      runSource("tuebingen-highlights", fetchTuebingenHighlightEvents),
      fetchRedditEventBatches(),
    ]);

    // Non-blocking source discovery: surfaces promising future sources in logs.
    if ((process.env.EXTERNAL_EVENTS_AUTO_SOURCE_DISCOVERY ?? "true").trim().toLowerCase() !== "false") {
      void discoverImportantEventSourceCandidates().then((candidates) => {
        if (candidates.length > 0) {
          console.info("[external-events] Source discovery candidates:", candidates);
        }
      });
    }

    const results: SourceScrapeResult[] = [
      kuckuck,
      clubhaus,
      schlachthaus,
      dignights,
      epplehaus,
      tuebingenMarket,
      tuebingenFleaMarket,
      uniCalendar,
      sudhaus,
      clubVoltaire,
      dai,
      partykel,
      highlights,
      ...redditBatches,
    ];

    // A source that "succeeds" with zero events is almost always a parser broken by markup
    // drift. Treat it as not-succeeded for stale sweeps so last good rows survive; expired rows
    // still age out via the ends_at sweep.
    const sourcesSucceeded = results
      .filter((result) => result.ok && result.events.length > 0)
      .map((result) => result.source);
    const sourcesEmpty = results
      .filter((result) => result.ok && result.events.length === 0)
      .map((result) => result.source);
    if (sourcesEmpty.length > 0) {
      console.warn("[external-events] Sources returned zero events (rows kept):", sourcesEmpty);
    }
    const sourcesFailed = results
      .filter((result) => !result.ok)
      .map((result) => ({ source: result.source, error: result.error ?? "unknown" }));

    if (sourcesFailed.length > 0) {
      console.warn(
        "[external-events] Sources failed (last good rows kept):",
        sourcesFailed.map((item) => `${item.source}: ${item.error}`),
      );
    }

    const allEvents = results
      .flatMap((result) => result.events)
      .filter((event) => !isCancelledOrOutageEvent(event))
      .filter((event) => {
        const endMs = new Date(event.ends_at).getTime();
        return Number.isFinite(endMs) && endMs >= nowMs;
      })
      .filter((event) => {
        // Safety net: year-bump scrapers must not invent events ~half a year+ out.
        const startMs = new Date(event.starts_at).getTime();
        const horizonMs = EXTERNAL_EVENTS_LONG_HORIZON_MS[event.source ?? ""] ?? 160 * 24 * 60 * 60 * 1000;
        return Number.isFinite(startMs) && startMs <= nowMs + horizonMs;
      })
      .filter((event, _index, all) => !isHighlightDuplicateOfVenueEvent(event, all));

    const uniqueMap = new Map<string, PartyCard>();
    const signatureMap = new Map<string, PartyCard>();
    for (const event of allEvents) {
      if (!uniqueMap.has(event.id)) {
        uniqueMap.set(event.id, event);
      } else {
        const existingById = uniqueMap.get(event.id)!;
        if (scoreEventForDedupe(event) > scoreEventForDedupe(existingById)) {
          uniqueMap.set(event.id, event);
        }
      }

      const signature = buildEventSignature(event);
      const existingBySignature = signatureMap.get(signature);
      if (!existingBySignature || scoreEventForDedupe(event) > scoreEventForDedupe(existingBySignature)) {
        signatureMap.set(signature, event);
      }
    }

    const events = Array.from(signatureMap.values()).sort(
      (left, right) => new Date(left.starts_at).getTime() - new Date(right.starts_at).getTime(),
    );

    return { events, sourcesSucceeded, sourcesFailed, sourcesEmpty };
  },
  ["external-events-v9"],
  { revalidate: 60 * 5, tags: ["external-events"] },
);

export async function fetchExternalEventsBundle(): Promise<ExternalEventsFetchBundle> {
  const bundle = await getCachedExternalEventsBundle();
  const enrichEnabled =
    (process.env.EXTERNAL_EVENTS_ENRICH_CATEGORIES ?? "true").trim().toLowerCase() !== "false";
  if (!enrichEnabled) {
    return bundle;
  }
  try {
    return {
      ...bundle,
      events: await enrichExternalEventCategories(bundle.events),
    };
  } catch (error) {
    console.warn("[external-events] Category enrichment failed; returning base events.", error);
    return bundle;
  }
}

export async function fetchExternalEvents(): Promise<PartyCard[]> {
  const bundle = await fetchExternalEventsBundle();
  return bundle.events;
}
