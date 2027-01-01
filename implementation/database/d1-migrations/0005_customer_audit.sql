CREATE TABLE customer_changes (
  id TEXT PRIMARY KEY NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  actor_id TEXT NOT NULL REFERENCES staff(id),
  action TEXT NOT NULL CHECK (action IN ('create_customer', 'update_customer')),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX idx_customer_changes_history ON customer_changes(customer_id, occurred_at);
