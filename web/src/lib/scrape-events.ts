import "server-only";

import { ApifyClient } from "apify-client";
import { GoogleGenAI } from "@google/genai";

const APIFY_ACTOR_ID = "apify/instagram-scraper";
const MAX_POSTS = 3;
const GEMINI_MODELS = ["gemini-2.5-flash", "gemini-2.0-flash-lite"] as const;
const GEMINI_MAX_RETRIES_PER_MODEL = 2;
const GEMINI_RETRY_DELAYS_MS = [300, 1000] as const;

export type ScrapedEvent = {
  title: string;
  date: string;
  time: string;
  location: string;
  description: string;
};

export type InstagramPostCandidate = {
  externalId: string;
  sourceUrl: string;
  caption: string;
  /** ISO timestamp of the post, when Apify returns one. */
  postedAt: string | null;
  isPinned: boolean;
};

/** Posts older than this rarely announce upcoming events (pinned evergreen posts, old flyers). */
const MAX_POST_AGE_MS = 45 * 24 * 60 * 60 * 1000;

function getRequiredValue(value: string | undefined, missingName: string): string {
  // Vercel sometimes stores secrets with a literal trailing "\n".
  const normalized = value?.trim().replace(/\\n$/g, "").replace(/\n+$/g, "").trim();
  if (!normalized) {
    throw new Error(`Missing required environment variable: ${missingName}`);
  }

  return normalized;
}

function toObjectRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function normalizeCaption(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function extractCaptionFromPost(post: unknown): string | null {
  const postObj = toObjectRecord(post);
  if (!postObj) {
    return null;
  }

  const directFields = ["caption", "text", "description"] as const;
  for (const field of directFields) {
    const direct = normalizeCaption(postObj[field]);
    if (direct) {
      return direct;
    }
  }

  const edge = toObjectRecord(postObj.edge_media_to_caption);
  const edges = Array.isArray(edge?.edges) ? edge.edges : [];
  for (const edgeItem of edges) {
    const node = toObjectRecord(toObjectRecord(edgeItem)?.node);
    const text = normalizeCaption(node?.text);
    if (text) {
      return text;
    }
  }

  return null;
}

function normalizePostId(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeUrl(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildPostUrl(username: string, postId: string): string {
  return `https://www.instagram.com/p/${postId}/?hl=en`;
}

function extractInstagramPostCandidate(username: string, post: unknown): InstagramPostCandidate | null {
  const postObj = toObjectRecord(post);
  if (!postObj) {
    return null;
  }

  const caption = extractCaptionFromPost(postObj);
  if (!caption) {
    return null;
  }

  const externalId =
    normalizePostId(postObj.shortCode)
    ?? normalizePostId(postObj.shortcode)
    ?? normalizePostId(postObj.code)
    ?? normalizePostId(postObj.id);

  if (!externalId) {
    return null;
  }

  const sourceUrl =
    normalizeUrl(postObj.url)
    ?? normalizeUrl(postObj.displayUrl)
    ?? normalizeUrl(postObj.permalink)
    ?? buildPostUrl(username, externalId);

  if (!sourceUrl) {
    return null;
  }

  const timestampRaw = postObj.timestamp ?? postObj.takenAtTimestamp ?? postObj.taken_at_timestamp;
  let postedAt: string | null = null;
  if (typeof timestampRaw === "string" && !Number.isNaN(Date.parse(timestampRaw))) {
    postedAt = new Date(timestampRaw).toISOString();
  } else if (typeof timestampRaw === "number" && Number.isFinite(timestampRaw)) {
    postedAt = new Date(timestampRaw < 1e12 ? timestampRaw * 1000 : timestampRaw).toISOString();
  }

  return { externalId, sourceUrl, caption, postedAt, isPinned: postObj.isPinned === true };
}

/**
 * Newest real posts first. Pinned posts sit at the top of the profile but are usually old,
 * and would otherwise eat the whole per-venue budget (and feed stale dates to Gemini).
 */
function selectRecentPosts(posts: InstagramPostCandidate[], limit: number): InstagramPostCandidate[] {
  const nowMs = Date.now();
  return posts
    .filter((post, index, arr) => arr.findIndex((entry) => entry.externalId === post.externalId) === index)
    .filter((post) => !post.isPinned)
    .filter((post) => !post.postedAt || nowMs - Date.parse(post.postedAt) <= MAX_POST_AGE_MS)
    .sort((left, right) => (right.postedAt ?? "").localeCompare(left.postedAt ?? ""))
    .slice(0, limit);
}

const CAPTION_MAX_CHARS = 500;

function truncateCaption(caption: string): string {
  if (caption.length <= CAPTION_MAX_CHARS) return caption;
  const hashtagStart = caption.search(/(\s#\w|\n#\w)/);
  const cutAt = hashtagStart > 100 ? Math.min(hashtagStart, CAPTION_MAX_CHARS) : CAPTION_MAX_CHARS;
  return caption.slice(0, cutAt).trimEnd();
}

function buildGeminiPrompt(captions: string[]): string {
  const truncated = captions.map(truncateCaption);
  return [
    "Extract upcoming public events from these Instagram captions. Return JSON array only, no prose.",
    `Today is ${new Date().toISOString().slice(0, 10)} (Europe/Berlin). Captions may start with [Posted YYYY-MM-DD]: use that post date to infer the year of dates written without one.`,
    "Only include events on or after today. Never move a past date into a later year.",
    "Each object: {title, date (YYYY-MM-DD), time, location, description}",
    "Omit events with unknown date. Exclude F-Sitzung, Fachschaftssitzung, meetings, votes — only public events (parties, concerts, etc.).",
    "",
    "Captions:",
    JSON.stringify(truncated, null, 2),
  ].join("\n");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && typeof error.message === "string") {
    return error.message;
  }

  return String(error ?? "");
}

function isTransientGeminiError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  return ["429", "500", "502", "503", "504", "unavailable", "timeout", "deadline", "temporar", "econnreset"]
    .some((token) => message.includes(token));
}

async function generateGeminiContentWithRetry(gemini: GoogleGenAI, prompt: string): Promise<string> {
  let lastError: unknown;

  for (const model of GEMINI_MODELS) {
    for (let attempt = 0; attempt < GEMINI_MAX_RETRIES_PER_MODEL; attempt += 1) {
      try {
        const response = await gemini.models.generateContent({
          model,
          contents: prompt,
          config: {
            temperature: 0,
            responseMimeType: "application/json",
          },
        });

        return typeof response.text === "string" ? response.text : "";
      } catch (error) {
        lastError = error;

        if (!isTransientGeminiError(error)) {
          throw error;
        }

        const isLastAttemptForModel = attempt >= GEMINI_MAX_RETRIES_PER_MODEL - 1;
        if (!isLastAttemptForModel) {
          const waitMs = GEMINI_RETRY_DELAYS_MS[Math.min(attempt, GEMINI_RETRY_DELAYS_MS.length - 1)];
          await sleep(waitMs);
        }
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Gemini request failed after retries.");
}

function parseGeminiJsonArray(raw: string): ScrapedEvent[] {
  const trimmed = raw.trim();
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) {
    throw new Error("Gemini did not return a JSON array.");
  }

  const jsonSlice = trimmed.slice(start, end + 1);
  const parsed: unknown = JSON.parse(jsonSlice);
  if (!Array.isArray(parsed)) {
    throw new Error("Gemini response is not an array.");
  }

  const events: ScrapedEvent[] = [];
  for (const item of parsed) {
    const obj = toObjectRecord(item);
    if (!obj) {
      continue;
    }

    const title = normalizeCaption(obj.title);
    const date = normalizeCaption(obj.date);
    const time = normalizeCaption(obj.time);
    const location = normalizeCaption(obj.location);
    const description = normalizeCaption(obj.description);

    if (!title || !date || !time || !location || !description) {
      continue;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      continue;
    }

    events.push({ title, date, time, location, description });
  }

  return events;
}

function normalizeUsernames(usernames: string[]): string[] {
  return Array.from(
    new Set(usernames.map((name) => name.trim().replace(/^@/, "").toLowerCase()).filter(Boolean)),
  );
}

function getApifyClient(): ApifyClient {
  // Only the new account's token is read on purpose; never log its value.
  return new ApifyClient({ token: getRequiredValue(process.env.NewAPIFYKEY, "NewAPIFYKEY") });
}

function buildInstagramScraperInput(usernames: string[], limit: number, sinceIso: string | null) {
  return {
    resultsType: "posts",
    directUrls: usernames.map((name) => `https://www.instagram.com/${name}/`),
    resultsLimit: limit,
    onlyPostsNewerThan: sinceIso ?? "3 days",
    addParentData: false,
  };
}

function clampPostLimit(limit: number): number {
  return Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 10) : MAX_POSTS;
}

/** Posts have no username field of their own; fall back from ownerUsername to the input profile URL. */
function usernameOfDatasetItem(item: Record<string, unknown>): string {
  const raw = String(item.ownerUsername ?? item.inputUrl ?? "");
  return raw
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?instagram\.com\//, "")
    .replace(/[/?].*$/, "");
}

/**
 * Start ONE Apify run for all profiles and return immediately. Apify calls `webhookUrl` when the
 * run ends (any terminal state), so the caller never waits for the scrape.
 * `maxTotalChargeUsd` is a hard per-run cost cap.
 */
export async function startInstagramPostsRun(options: {
  usernames: string[];
  limitPerProfile: number;
  /** Posts older than this are skipped by the actor; null = "3 days". */
  sinceIso: string | null;
  webhookUrl: string;
  webhookSecret: string;
  maxChargeUsd?: number;
}): Promise<{ runId: string; startedAt: string }> {
  const usernames = normalizeUsernames(options.usernames);
  if (usernames.length === 0) {
    throw new Error("No Instagram profiles to scrape.");
  }

  const run = await getApifyClient()
    .actor(APIFY_ACTOR_ID)
    .start(buildInstagramScraperInput(usernames, clampPostLimit(options.limitPerProfile), options.sinceIso), {
      maxTotalChargeUsd: options.maxChargeUsd ?? 0.1,
      webhooks: [
        {
          eventTypes: ["ACTOR.RUN.SUCCEEDED", "ACTOR.RUN.FAILED", "ACTOR.RUN.TIMED_OUT", "ACTOR.RUN.ABORTED"],
          requestUrl: options.webhookUrl,
          headersTemplate: JSON.stringify({ "x-apify-webhook-secret": options.webhookSecret }),
        },
      ],
    });

  return { runId: run.id, startedAt: run.startedAt instanceof Date ? run.startedAt.toISOString() : new Date().toISOString() };
}

/**
 * Turn a finished run's dataset into posts per profile. Profiles without new posts are simply
 * absent (empty list) — with the date filter that is the normal case, not an error.
 */
export async function fetchInstagramPostsFromDataset(
  datasetId: string,
  usernames: string[],
  limitPerProfile: number,
): Promise<Map<string, InstagramPostCandidate[] | Error>> {
  const normalized = normalizeUsernames(usernames);
  const effectiveLimit = clampPostLimit(limitPerProfile);
  const { items } = await getApifyClient().dataset(datasetId).listItems({
    limit: Math.max(normalized.length, 1) * effectiveLimit * 3,
    clean: true,
  });

  const grouped = new Map<string, InstagramPostCandidate[]>();
  const errors = new Map<string, Error>();
  for (const item of items) {
    const itemObj = toObjectRecord(item);
    if (!itemObj) continue;
    const username = usernameOfDatasetItem(itemObj);
    if (!username || !normalized.includes(username)) continue;

    if (typeof itemObj.error === "string") {
      if (itemObj.error !== "no_items") {
        errors.set(username, new Error(`Apify: ${itemObj.error}`));
      }
      continue;
    }
    const candidate = extractInstagramPostCandidate(username, itemObj);
    if (candidate) {
      grouped.set(username, [...(grouped.get(username) ?? []), candidate]);
    }
  }

  const result = new Map<string, InstagramPostCandidate[] | Error>();
  for (const username of normalized) {
    const posts = grouped.get(username);
    const error = errors.get(username);
    result.set(username, posts ? selectRecentPosts(posts, effectiveLimit) : error ?? []);
  }
  return result;
}

/** Synchronous single-profile fetch (waits for the run) — only for the manual test route. */
export async function fetchLatestInstagramPosts(username: string, limit: number = MAX_POSTS): Promise<InstagramPostCandidate[]> {
  const normalizedUsername = username.trim().replace(/^@/, "").toLowerCase();
  if (!normalizedUsername) {
    throw new Error("Instagram username is required.");
  }

  const apify = getApifyClient();
  const effectiveLimit = clampPostLimit(limit);
  const run = await apify
    .actor(APIFY_ACTOR_ID)
    .call(buildInstagramScraperInput([normalizedUsername], effectiveLimit, "7 days"), { maxTotalChargeUsd: 0.05 });
  if (run.status && run.status !== "SUCCEEDED") {
    throw new Error(`Apify run ${run.id} finished with status ${run.status}`);
  }
  if (!run.defaultDatasetId) {
    return [];
  }
  const posts = await fetchInstagramPostsFromDataset(run.defaultDatasetId, [normalizedUsername], effectiveLimit);
  const fetched = posts.get(normalizedUsername);
  if (fetched instanceof Error) throw fetched;
  return fetched ?? [];
}

async function tryParseWithKey(apiKey: string, prompt: string): Promise<ScrapedEvent[]> {
  const gemini = new GoogleGenAI({ apiKey });
  const rawText = await generateGeminiContentWithRetry(gemini, prompt);
  if (!rawText) return [];
  return parseGeminiJsonArray(rawText);
}

export async function parseEventsFromCaptions(captions: string[]): Promise<ScrapedEvent[]> {
  const dedupedCaptions = captions
    .map((caption) => caption.trim())
    .filter((caption) => caption.length > 0)
    .filter((caption, index, arr) => arr.indexOf(caption) === index);

  if (dedupedCaptions.length === 0) {
    return [];
  }

  const primaryKey = getRequiredValue(
    process.env.GEMINI_API_KEY ?? process.env.gemini_api_key ?? process.env.GOOGLE_API_KEY,
    "GEMINI_API_KEY",
  );
  const fallbackKey = process.env.GEMINI_API_FALLBACK?.trim() || null;

  const prompt = buildGeminiPrompt(dedupedCaptions);

  try {
    return await tryParseWithKey(primaryKey, prompt);
  } catch (primaryError) {
    if (fallbackKey) {
      console.warn("Gemini primary key failed, retrying with fallback key.", {
        error: getErrorMessage(primaryError),
      });
      try {
        return await tryParseWithKey(fallbackKey, prompt);
      } catch (fallbackError) {
        if (isTransientGeminiError(fallbackError)) {
          console.warn("Gemini fallback key also unavailable. Returning empty result.", {
            error: getErrorMessage(fallbackError),
          });
          return [];
        }
        throw fallbackError;
      }
    }

    if (isTransientGeminiError(primaryError)) {
      console.warn("Gemini temporarily unavailable while parsing Instagram captions. Returning empty result.", {
        error: getErrorMessage(primaryError),
      });
      return [];
    }

    throw primaryError;
  }
}

export async function scrapeInstagramEvents(username: string): Promise<ScrapedEvent[]> {
  const normalizedUsername = username.trim().replace(/^@/, "");
  if (!normalizedUsername) {
    throw new Error("Instagram username is required.");
  }

  const posts = await fetchLatestInstagramPosts(normalizedUsername, MAX_POSTS);
  const captions = posts.map((post) => post.caption);

  return parseEventsFromCaptions(captions);
}