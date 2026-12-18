-- 025: the run's per-type inputs.
-- Each agent type declares the fields a run of it needs (AGENT_TYPES'
-- `inputs`); the New Run form renders them and the values ride the run, so a
-- retry/rerun keeps them and the prompt can be rebuilt from them.

ALTER TABLE analysis_runs ADD COLUMN IF NOT EXISTS inputs jsonb;
