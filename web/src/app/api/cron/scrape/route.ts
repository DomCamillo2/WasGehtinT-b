import { NextResponse } from "next/server";

import { cronSecretMatches } from "@/lib/cron-auth";
import {
  INSTAGRAM_VENUES,
  MAX_POSTS_PER_VENUE,
  MAX_VENUES_PER_RUN,
  SCRAPE_COOLDOWN_MINUTES,
  pickVenuesForRun,
} from "@/lib/instagram-ingest";
import { startInstagramPostsRun } from "@/lib/scrape-events";
import { readScrapeState, writeScrapeState } from "@/lib/scrape-state";

export const runtime = "nodejs";
// Only starts the Apify run and returns; results arrive via /api/apify/webhook.
export const maxDuration = 30;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WEBHOOK_URL = "https://www.wasgehttueb.app/api/apify/webhook";
/** A run still marked RUNNING this long after start is considered lost (webhook never arrived). */
const RUN_STALE_MS = 2 * 60 * 60 * 1000;

function webhookUrl(): string {
  return process.env.APIFY_WEBHOOK_URL?.trim() || DEFAULT_WEBHOOK_URL;
}

async function handleCronScrape(request: Request) {
  if (!cronSecretMatches(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const apifyToken = process.env.NewAPIFYKEY?.trim();
  const webhookSecret = process.env.APIFY_WEBHOOK_SECRET?.trim();
  if (!apifyToken) {
    return NextResponse.json({ ok: false, error: "Missing required environment variable: NewAPIFYKEY" }, { status: 500 });
  }
  if (!webhookSecret) {
    return NextResponse.json({ ok: false, error: "Missing required environment variable: APIFY_WEBHOOK_SECRET" }, { status: 500 });
  }

  const forceRun = ["1", "true", "yes"].includes(
    (new URL(request.url).searchParams.get("force") ?? "").toLowerCase(),
  );
  const state = await readScrapeState();

  if (!forceRun && state) {
    const updatedMs = state.updated_at ? Date.parse(state.updated_at) : NaN;
    if (state.last_status === "RUNNING" && Number.isFinite(updatedMs) && Date.now() - updatedMs < RUN_STALE_MS) {
      return NextResponse.json({ ok: true, skipped: true, reason: "run-in-progress", runId: state.last_run_id });
    }
    const lastSuccessMs = state.last_success_at ? Date.parse(state.last_success_at) : NaN;
    if (
      SCRAPE_COOLDOWN_MINUTES > 0 &&
      Number.isFinite(lastSuccessMs) &&
      Date.now() - lastSuccessMs < SCRAPE_COOLDOWN_MINUTES * 60 * 1000
    ) {
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: "cooldown-active",
        cooldownMinutes: SCRAPE_COOLDOWN_MINUTES,
        lastSuccessAt: state.last_success_at,
      });
    }
  }

  const lastSuccessMs = state?.last_success_at ? Date.parse(state.last_success_at) : NaN;
  // One day of overlap so a late/failed run never leaves a gap.
  const sinceIso = Number.isFinite(lastSuccessMs)
    ? new Date(lastSuccessMs - ONE_DAY_MS).toISOString().slice(0, 10)
    : null;
  const venues = pickVenuesForRun(INSTAGRAM_VENUES, MAX_VENUES_PER_RUN);

  try {
    const { runId } = await startInstagramPostsRun({
      usernames: venues,
      limitPerProfile: MAX_POSTS_PER_VENUE,
      sinceIso,
      webhookUrl: webhookUrl(),
      webhookSecret,
    });
    await writeScrapeState({ last_run_id: runId, last_status: "RUNNING", last_error: null });
    return NextResponse.json({ ok: true, runId, venues: venues.length, since: sinceIso ?? "3 days" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[cron/scrape] Apify start failed: ${message}`);
    await writeScrapeState({ last_status: "START_FAILED", last_error: message.slice(0, 500) });
    return NextResponse.json({ ok: false, error: `apify start failed: ${message}`.slice(0, 500) }, { status: 502 });
  }
}

export async function GET(request: Request) {
  return handleCronScrape(request);
}

export async function POST(request: Request) {
  return handleCronScrape(request);
}
