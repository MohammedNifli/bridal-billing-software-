CREATE UNIQUE INDEX idx_staff_email_nocase ON staff(lower(email));

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_sessions_staff ON sessions(staff_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);
