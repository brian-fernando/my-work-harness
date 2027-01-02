-- Each time code ran in the sandbox. The result is measured by the harness, so it can serve as evidence.
CREATE TABLE sandbox_runs (
  id         TEXT PRIMARY KEY,
  project_id TEXT,
  task_id    TEXT,
  branch     TEXT,
  script     TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('running', 'passed', 'failed', 'timed-out', 'stopped', 'interrupted')),
  exit_code  INTEGER,
  reason     TEXT,
  output     TEXT,
  pid        INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ended_at   TEXT
) STRICT;
CREATE INDEX sandbox_runs_by_start ON sandbox_runs (started_at);
CREATE INDEX sandbox_runs_running ON sandbox_runs (status) WHERE status = 'running';
