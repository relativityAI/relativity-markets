-- Feed steps — every intermediate of a run: the industry table, each
-- screening run's report, the analyses, the final ranking. Written by the
-- runner with the service key; read by anyone with the public anon key,
-- same as feed_cards — but ONLY for runs that passed the gate, so unvetted
-- output never reaches a reader.
--
-- Nothing is ever deleted and nothing is capped: reports ship in full.

create table if not exists feed_steps (
  id              uuid primary key default gen_random_uuid(),
  -- uuid, matching feed_runs.run_id (feed_cards.run_id is uuid too): the
  -- policy below joins the two, and uuid = text has no operator.
  run_id          uuid not null,
  seq             int  not null,
  node_id         text not null,     -- industries | stocks | analyse | top | ranking
  kind            text not null,     -- input | agent | output
  label           text,
  entity          text,              -- platform group key or ticker; null = market-wide
  status          text,
  output          jsonb,             -- the step's table/ranking, full
  report          text,              -- the agent's report markdown, full
  analysis_run_id text,
  created_at      timestamptz not null default now()
);

create index if not exists idx_feed_steps_run on feed_steps (run_id, seq);

alter table feed_steps enable row level security;

-- Public read, gated on the run having published: anon can never see the
-- steps of a staging or rejected run. (feed_runs already has its own
-- public policy, so this subquery is readable as anon.)
drop policy if exists feed_steps_public on feed_steps;
create policy feed_steps_public on feed_steps
  for select to anon using (
    exists (select 1 from feed_runs r where r.run_id = feed_steps.run_id and r.status = 'published')
  );

grant select on feed_steps to anon;
