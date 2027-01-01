-- One approval covers one exact operation, once.
CREATE TABLE approvals (
  id              TEXT PRIMARY KEY,
  operation       TEXT NOT NULL,
  input_hash      TEXT NOT NULL,
  input           TEXT NOT NULL CHECK (json_valid(input)),
  details         TEXT NOT NULL CHECK (json_valid(details)),
  requested_kind  TEXT NOT NULL CHECK (requested_kind IN ('user', 'agent', 'system')),
  requested_by    TEXT NOT NULL,
  project_id      TEXT,
  task_id         TEXT,
  status          TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'used')),
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  decided_by      TEXT,
  decided_at      TEXT,
  note            TEXT
) STRICT;
CREATE INDEX approvals_by_status ON approvals (status, created_at);

-- The single owner account. The password itself is never stored.
CREATE TABLE owner (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  salt          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  version       TEXT NOT NULL
) STRICT;

-- Values are encrypted. The key is kept outside this database and outside the project.
CREATE TABLE secrets (
  name       TEXT PRIMARY KEY,
  nonce      TEXT NOT NULL,
  tag        TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- Branches the harness created. It never writes to any other branch.
CREATE TABLE git_branches (
  branch      TEXT PRIMARY KEY COLLATE NOCASE,
  base        TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  worktree    TEXT NOT NULL,
  project_id  TEXT,
  task_id     TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL
) STRICT;

-- A checksum per approved file, to show what changed since the approval.
ALTER TABLE agent_approvals ADD COLUMN files TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(files));
