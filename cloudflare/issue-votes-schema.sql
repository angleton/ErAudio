CREATE TABLE issue_votes (
  issue_number INTEGER NOT NULL,
  voter TEXT NOT NULL,
  voted_at INTEGER NOT NULL,
  google_account TEXT,
  google_email TEXT,
  google_name TEXT,
  github_id INTEGER,
  github_login TEXT,
  youtube_channel TEXT,
  youtube_title TEXT,
  weight INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (issue_number, voter)
);

CREATE UNIQUE INDEX issue_votes_google
  ON issue_votes (issue_number, google_account) WHERE google_account IS NOT NULL;
CREATE UNIQUE INDEX issue_votes_github
  ON issue_votes (issue_number, github_id) WHERE github_id IS NOT NULL;
CREATE UNIQUE INDEX issue_votes_youtube
  ON issue_votes (issue_number, youtube_channel) WHERE youtube_channel IS NOT NULL;

CREATE TABLE issue_vote_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_number INTEGER NOT NULL,
  voter TEXT NOT NULL,
  action TEXT NOT NULL,
  google_account TEXT,
  google_email TEXT,
  google_name TEXT,
  github_id INTEGER,
  github_login TEXT,
  youtube_channel TEXT,
  youtube_title TEXT,
  weight INTEGER NOT NULL,
  logged_at INTEGER NOT NULL
);

CREATE INDEX issue_vote_log_google ON issue_vote_log (google_account);
CREATE INDEX issue_vote_log_github ON issue_vote_log (github_id);
CREATE INDEX issue_vote_log_youtube ON issue_vote_log (youtube_channel);

CREATE TABLE vote_sessions (
  token_hash TEXT PRIMARY KEY,
  github_id INTEGER NOT NULL,
  github_login TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);