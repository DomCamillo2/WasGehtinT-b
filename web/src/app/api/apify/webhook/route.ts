import { NextResponse } from "next/server";

import { INSTAGRAM_VENUES, MAX_POSTS_PER_VENUE, ingestInstagramPosts } from "@/lib/instagram-ingest";
import { fetchInstagramPostsFromDataset } from "@/lib/scrape-events";
import { readScrapeState, writeScrapeState } from "@/lib/scrape-state";
import { safeEqualString } from "@/lib/security";

export const runtime = "nodejs";
export const maxDuration = 60;

const FAILURE_STATUSES = new Set(["FAILED", "TIMED-OUT", "TIMED_OUT", "ABORTED", "ABORTING"]);

type ApifyWebhookPayload = {
  eventType?: string;
  resource?: {
    id?: string;
    status?: string;
    defaultDatasetId?: string;
    startedAt?: string;
    statusMessage?: string;
  };
};

export async function POST(request: Request) {
  const expected = process.env.APIFY_WEBHOOK_SECRET?.trim() ?? "";
  const provided = request.headers.get("x-apify-webhook-secret")?.trim() ?? "";
  if (!expected || !provided || !safeEqualString(provided, expected)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  let payload: ApifyWebhookPayload;
  try {
    payload = (await request.json()) as ApifyWebhookPayload;
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const runId = payload.resource?.id;
  const status = payload.resource?.status ?? payload.eventType ?? "UNKNOWN";
  if (!runId) {
    return NextResponse.json({ ok: false, error: "missing_run_id" }, { status: 400 });
  }

  // Idempotent: a run we already finished (Apify retries deliveries) is a no-op.
  const state = await readScrapeState();
  if (state?.last_run_id === runId && state.last_status && state.last_status !== "RUNNING") {
    return NextResponse.json({ ok: true, skipped: true, reason: "already-processed", runId });
  }

  // Failures: record and acknowledge with 200 so Apify does not retry forever.
  if (status !== "SUCCEEDED") {
    const reason = payload.resource?.statusMessage ?? `Apify run ended with status ${status}`;
    console.error(`[apify-webhook] run ${runId} ${status}: ${reason}`);
    await writeScrapeState({
      last_run_id: runId,
      last_status: FAILURE_STATUSES.has(status) ? status : `NOT_SUCCEEDED:${status}`,
      last_error: reason.slice(0, 500),
    });
    return NextResponse.json({ ok: true, runId, status, ingested: false });
  }

  const datasetId = payload.resource?.defaultDatasetId;
  try {
    if (!datasetId) {
      throw new Error("Succeeded run has no defaultDatasetId");
    }
    const postsByVenue = await fetchInstagramPostsFromDataset(datasetId, INSTAGRAM_VENUES, MAX_POSTS_PER_VENUE);
    const stats = await ingestInstagramPosts(postsByVenue, INSTAGRAM_VENUES, runId);
    await writeScrapeState({
      last_run_id: runId,
      last_status: "SUCCEEDED",
      last_success_at: payload.resource?.startedAt ?? new Date().toISOString(),
      last_error: stats.venueErrors.length > 0 ? stats.venueErrors.join("; ").slice(0, 500) : null,
    });
    return NextResponse.json({ ok: true, runId, ingested: true, ...stats });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[apify-webhook] ingest failed for run ${runId}: ${message}`);
    await writeScrapeState({ last_run_id: runId, last_status: "INGEST_FAILED", last_error: message.slice(0, 500) });
    // 200: re-delivery would repeat the same failure; the next daily run recovers (1 day overlap).
    return NextResponse.json({ ok: false, runId, error: "ingest_failed" });
  }
}
