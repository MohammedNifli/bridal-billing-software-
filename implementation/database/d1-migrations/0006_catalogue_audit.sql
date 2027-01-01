CREATE TABLE catalogue_changes (
  id TEXT PRIMARY KEY NOT NULL,
  record_id TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES staff(id),
  action TEXT NOT NULL CHECK (action IN ('create_product', 'update_product', 'create_variant')),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX idx_catalogue_changes_record ON catalogue_changes(record_id, occurred_at);
