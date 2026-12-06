-- Async Instagram scrape: run bookkeeping + per-post dedupe by shortCode.
-- Both tables are written only by the service role (RLS on, no policies).

create table if not exists public.scrape_state (
  id text primary key,
  last_success_at timestamptz,
  last_run_id text,
  last_status text,
  last_error text,
  updated_at timestamptz not null default now()
);

alter table public.scrape_state enable row level security;

create table if not exists public.instagram_posts (
  short_code text primary key,
  venue text not null,
  source_url text,
  posted_at timestamptz,
  run_id text,
  processed_at timestamptz not null default now()
);

alter table public.instagram_posts enable row level security;
