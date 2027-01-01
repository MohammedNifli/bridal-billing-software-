CREATE TABLE settings_audit (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL REFERENCES staff(id),
  action TEXT NOT NULL CHECK (action IN ('update_settings', 'create_staff')),
  source_table TEXT NOT NULL,
  source_id TEXT NOT NULL,
  changes_json TEXT NOT NULL CHECK (json_valid(changes_json)),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE INDEX idx_settings_audit_recent ON settings_audit(occurred_at DESC);
