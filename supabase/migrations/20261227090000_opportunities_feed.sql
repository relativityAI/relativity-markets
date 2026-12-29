-- Opportunities Feed v2 — the shared cloud feed tables.
-- Apply in the Supabase SQL editor (same project as auth). Three tables:
-- runs (audit, one row per attempt), cards (the feed itself), flags
-- (kill switch + publish policy). Nothing is ever deleted: rejected runs
-- stay as audit rows, withdrawn cards stay as history — RLS just stops
-- serving them.
--
-- Roles: anon (the public key every installed app carries) reads published
-- rows only; the service role (runner only, lives in Trigger.dev secrets)
-- writes. The commit/reject functions are service-role-only.

create table if not exists feed_runs (
  run_id         uuid primary key,
  workflow       text not null,
  market         text not null,              -- india | us
  trade_date     date not null,
  status         text not null default 'staging'
                 check (status in ('staging', 'published', 'rejected')),
  model          text,
  prompt_version text,
  code_sha       text,
  token_count    integer,
  error          text,
  started_at     timestamptz,
  finished_at    timestamptz,
  created_at     timestamptz not null default now()
);
-- Newest published run per market is what the stale notice reads.
create index if not exists idx_feed_runs_status on feed_runs (status, finished_at desc);

create table if not exists feed_cards (
  id              text primary key,          -- workflow:market:trade_date:kind:ref
  run_id          uuid references feed_runs (run_id),
  workflow        text not null,
  market          text not null,
  trade_date      date not null,
  kind            text not null check (kind in ('sector', 'stock', 'portfolio')),
  ref             text not null,             -- ticker or industry label
  status          text not null default 'staging'
                  check (status in ('staging', 'published')),
  withdrawn       boolean not null default false,
  rank            integer,
  score           numeric,
  rationale       text,
  title           text not null,
  one_liner       text not null default '',
  payload         jsonb not null default '{}',
  data_as_of      date,
  price_at_publish numeric,
  expires_at      timestamptz,
  schema_version  integer not null default 1,
  updated_at      timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  unique (workflow, market, trade_date, kind, ref)
);
-- The app's cursor pull: rows updated since its last sync.
create index if not exists idx_feed_cards_updated on feed_cards (status, updated_at);
create index if not exists idx_feed_cards_kind on feed_cards (kind, trade_date desc);

create table if not exists feed_flags (
  key   text primary key,
  value jsonb not null
);

-- Defaults: feed off until flipped, sector-only publish until the legal
-- gate clears stock picks (flip publish_kinds to ["sector","stock"]).
insert into feed_flags (key, value) values
  ('kill_switch', 'false'),
  ('publish_kinds', '["sector"]')
on conflict (key) do nothing;

-- ── RLS ──────────────────────────────────────────────────────────────────────
alter table feed_runs enable row level security;
alter table feed_cards enable row level security;
alter table feed_flags enable row level security;

-- Anon sees published cards only. WITHDRAWN rows stay visible to anon on
-- purpose: the app's cursor pull needs them to evict cards it already
-- shows; the API filters withdrawn before rendering. Published content was
-- public before withdrawal anyway.
drop policy if exists feed_cards_public on feed_cards;
create policy feed_cards_public on feed_cards
  for select to anon using (status = 'published');

drop policy if exists feed_runs_public on feed_runs;
create policy feed_runs_public on feed_runs
  for select to anon using (status = 'published');

drop policy if exists feed_flags_public on feed_flags;
create policy feed_flags_public on feed_flags
  for select to anon using (true);

-- No insert/update/delete policies → anon can only read. Writes go through
-- the service role (bypasses RLS) or the functions below.

-- ── writer functions (service-role only) ─────────────────────────────────────
-- One transaction: the run row plus every card, each card published only
-- when its kind is in the policy — everything else lands as staging and
-- waits for publish_feed_kinds(). Rerun-safe: cards upsert on their
-- deterministic id, so a second attempt updates in place, never duplicates.
create or replace function commit_feed_run(p_run jsonb, p_cards jsonb, p_kinds text[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c jsonb;
  kinds text[] := coalesce(p_kinds, array[]::text[]);
begin
  insert into feed_runs (run_id, workflow, market, trade_date, status, model, prompt_version, code_sha, token_count, started_at, finished_at)
  values (
    (p_run->>'run_id')::uuid,
    p_run->>'workflow',
    p_run->>'market',
    (p_run->>'trade_date')::date,
    'published',
    p_run->>'model',
    p_run->>'prompt_version',
    p_run->>'code_sha',
    nullif(p_run->>'token_count', '')::int,
    nullif(p_run->>'started_at', '')::timestamptz,
    nullif(p_run->>'finished_at', '')::timestamptz
  )
  on conflict (run_id) do update set
    status = 'published',
    model = excluded.model,
    prompt_version = excluded.prompt_version,
    code_sha = excluded.code_sha,
    token_count = excluded.token_count,
    finished_at = excluded.finished_at;

  for c in select * from jsonb_array_elements(coalesce(p_cards, '[]'::jsonb)) loop
    insert into feed_cards (
      id, run_id, workflow, market, trade_date, kind, ref, status,
      rank, score, rationale, title, one_liner, payload, data_as_of, schema_version
    ) values (
      c->>'id',
      (p_run->>'run_id')::uuid,
      c->>'workflow',
      c->>'market',
      (c->>'trade_date')::date,
      c->>'kind',
      c->>'ref',
      case when c->>'kind' = any (kinds) then 'published' else 'staging' end,
      nullif(c->>'rank', '')::int,
      nullif(c->>'score', '')::numeric,
      c->>'rationale',
      c->>'title',
      c->>'one_liner',
      coalesce(c->'payload', '{}'::jsonb),
      nullif(c->>'data_as_of', '')::date,
      coalesce(nullif(c->>'schema_version', '')::int, 1)
    )
    on conflict (id) do update set
      run_id = excluded.run_id,
      status = excluded.status,
      rank = excluded.rank,
      score = excluded.score,
      rationale = excluded.rationale,
      title = excluded.title,
      one_liner = excluded.one_liner,
      payload = excluded.payload,
      data_as_of = excluded.data_as_of,
      updated_at = now();
  end loop;
end;
$$;

-- A failed gate/audit records the attempt and touches NO cards — the last
-- good run keeps serving, exactly as the plan requires.
create or replace function reject_feed_run(p_run jsonb, p_error text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into feed_runs (run_id, workflow, market, trade_date, status, error, started_at, finished_at)
  values (
    (p_run->>'run_id')::uuid,
    p_run->>'workflow',
    p_run->>'market',
    (p_run->>'trade_date')::date,
    'rejected',
    left(coalesce(p_error, 'rejected'), 2000),
    nullif(p_run->>'started_at', '')::timestamptz,
    now()
  )
  on conflict (run_id) do update set
    status = 'rejected',
    error = excluded.error,
    finished_at = excluded.finished_at;
end;
$$;

-- The legal-gate flip: promote already-staged cards of the given kinds to
-- public (one UPDATE from the SQL dashboard or `runner --publish-kinds`).
create or replace function publish_feed_kinds(p_kinds text[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update feed_cards
     set status = 'published', updated_at = now()
   where status = 'staging' and kind = any (coalesce(p_kinds, array[]::text[]));
  insert into feed_flags (key, value) values ('publish_kinds', to_jsonb(coalesce(p_kinds, array[]::text[])))
  on conflict (key) do update set value = excluded.value;
end;
$$;

-- Writers only: the public key must never call these.
revoke execute on function commit_feed_run(jsonb, jsonb, text[]) from public, anon, authenticated;
revoke execute on function reject_feed_run(jsonb, text) from public, anon, authenticated;
revoke execute on function publish_feed_kinds(text[]) from public, anon, authenticated;
grant execute on function commit_feed_run(jsonb, jsonb, text[]) to service_role;
grant execute on function reject_feed_run(jsonb, text) to service_role;
grant execute on function publish_feed_kinds(text[]) to service_role;
