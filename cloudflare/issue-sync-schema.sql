CREATE TABLE issue_sync_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  processed_at INTEGER,
  last_error TEXT
);

CREATE INDEX issue_sync_deliveries_due
  ON issue_sync_deliveries (processed_at, next_attempt_at, received_at);

CREATE TABLE issue_sync_creations (
  salesforce_id TEXT PRIMARY KEY,
  issue_number INTEGER NOT NULL,
  issue_url TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
