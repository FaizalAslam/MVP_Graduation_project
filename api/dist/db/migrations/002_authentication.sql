CREATE TABLE auth_rate_limits (
  scope TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL CHECK (attempts >= 0),
  window_started_at INTEGER NOT NULL
) STRICT;
CREATE TABLE seed_runs (
  id TEXT PRIMARY KEY,
  completed_at TEXT NOT NULL
) STRICT;
