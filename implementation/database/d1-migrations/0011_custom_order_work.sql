CREATE TABLE custom_order_measurements (
  custom_order_id TEXT NOT NULL REFERENCES custom_orders(id),
  field_name TEXT NOT NULL,
  value_decimal REAL NOT NULL CHECK (value_decimal >= 0),
  unit TEXT NOT NULL CHECK (unit IN ('inch','cm')),
  PRIMARY KEY (custom_order_id, field_name)
) STRICT;

CREATE TABLE custom_order_history (
  id TEXT PRIMARY KEY NOT NULL,
  custom_order_id TEXT NOT NULL REFERENCES custom_orders(id),
  stage TEXT NOT NULL,
  note TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES staff(id),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE INDEX idx_custom_order_history ON custom_order_history(custom_order_id, occurred_at);
CREATE INDEX idx_custom_order_charges ON charges(custom_order_id);
