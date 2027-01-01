CREATE TABLE events (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  id             TEXT NOT NULL UNIQUE,
  at             TEXT NOT NULL,
  type           TEXT NOT NULL,
  actor_kind     TEXT NOT NULL CHECK (actor_kind IN ('user', 'agent', 'system')),
  actor_id       TEXT NOT NULL,
  project_id     TEXT,
  task_id        TEXT,
  correlation_id TEXT,
  payload        TEXT NOT NULL CHECK (json_valid(payload))
) STRICT;
CREATE INDEX events_by_type ON events (type, seq);
CREATE INDEX events_by_task ON events (task_id, seq) WHERE task_id IS NOT NULL;
CREATE INDEX events_by_actor ON events (actor_kind, actor_id, seq);

CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'the event log is append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'the event log is append-only'); END;

CREATE TABLE spans (
  id          TEXT PRIMARY KEY,
  trace_id    TEXT NOT NULL,
  parent_id   TEXT,
  name        TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  duration_ms REAL NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('ok', 'error')),
  attributes  TEXT NOT NULL CHECK (json_valid(attributes))
) STRICT;
CREATE INDEX spans_by_trace ON spans (trace_id);
CREATE INDEX spans_by_start ON spans (started_at);

-- What a user approved. Tied to a fingerprint, so a changed agent loses its approval.
CREATE TABLE agent_approvals (
  agent_id    TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  permissions TEXT NOT NULL CHECK (json_valid(permissions)),
  enabled     INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL
) STRICT;
