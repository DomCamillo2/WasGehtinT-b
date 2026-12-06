import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/admin";

export const INSTAGRAM_SCRAPE_STATE_ID = "instagram";

export type ScrapeState = {
  last_success_at: string | null;
  last_run_id: string | null;
  last_status: string | null;
  last_error: string | null;
  updated_at: string | null;
};

/** Returns null when nothing is stored yet (or the table is missing) — callers use defaults. */
export async function readScrapeState(id: string = INSTAGRAM_SCRAPE_STATE_ID): Promise<ScrapeState | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("scrape_state")
    .select("last_success_at, last_run_id, last_status, last_error, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) {
    console.warn(`[scrape-state] read failed: ${error.message}`);
    return null;
  }
  return (data as ScrapeState | null) ?? null;
}

export async function writeScrapeState(
  patch: Partial<Omit<ScrapeState, "updated_at">>,
  id: string = INSTAGRAM_SCRAPE_STATE_ID,
): Promise<void> {
  const { error } = await getSupabaseAdmin()
    .from("scrape_state")
    .upsert({ id, ...patch, updated_at: new Date().toISOString() }, { onConflict: "id" });
  if (error) {
    console.warn(`[scrape-state] write failed: ${error.message}`);
  }
}
