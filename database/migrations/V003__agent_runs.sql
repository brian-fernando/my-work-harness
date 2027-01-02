-- One row each time an agent works. A run that was left behind by a crash is closed by the next start.
CREATE TABLE agent_runs (
  id             TEXT PRIMARY KEY,
  agent_id       TEXT NOT NULL,
  command        TEXT,
  project_id     TEXT NOT NULL,
  task_id        TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  request        TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('running', 'completed', 'needs-input', 'blocked', 'failed', 'stopped', 'interrupted')),
  reason         TEXT,
  response       TEXT CHECK (response IS NULL OR json_valid(response)),
  pid            INTEGER NOT NULL,
  started_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL,
  ended_at       TEXT
) STRICT;
CREATE INDEX agent_runs_by_start ON agent_runs (started_at);
CREATE INDEX agent_runs_running ON agent_runs (status) WHERE status = 'running';
CREATE INDEX agent_runs_by_task ON agent_runs (project_id, task_id);

-- Each call to a model. Written before the call with the highest possible use, and corrected afterwards.
-- If the real use never becomes known, the highest possible use stays, so a limit cannot be passed unnoticed.
CREATE TABLE model_calls (
  id                 TEXT PRIMARY KEY,
  run_id             TEXT NOT NULL REFERENCES agent_runs (id),
  at                 TEXT NOT NULL,
  provider           TEXT NOT NULL,
  model              TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('reserved', 'measured')),
  input_tokens       INTEGER NOT NULL,
  output_tokens      INTEGER NOT NULL,
  cache_read_tokens  INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost_micro_usd     INTEGER NOT NULL
) STRICT;
CREATE INDEX model_calls_by_run ON model_calls (run_id);
