CREATE TABLE custom_order_operations (
  id TEXT PRIMARY KEY REFERENCES action_requests(id),
  order_id TEXT NOT NULL REFERENCES custom_orders(id),
  expected_version INTEGER NOT NULL,
  charged_paise INTEGER NOT NULL,
  settled_paise INTEGER NOT NULL
) STRICT;

CREATE TRIGGER require_current_custom_order_operation
BEFORE INSERT ON custom_order_operations
WHEN NOT EXISTS (
  SELECT 1 FROM custom_orders o JOIN source_balances b ON b.custom_order_id=o.id
  WHERE o.id=NEW.order_id AND o.version=NEW.expected_version
    AND b.charged_paise=NEW.charged_paise AND b.settled_paise=NEW.settled_paise
)
BEGIN
  SELECT RAISE(ABORT, 'CUSTOM_ORDER_CHANGED');
END;

CREATE TABLE custom_order_material_issues (
  id TEXT PRIMARY KEY REFERENCES stock_entries(id),
  custom_order_id TEXT NOT NULL REFERENCES custom_orders(id)
) STRICT;

CREATE INDEX idx_custom_order_material_issues ON custom_order_material_issues(custom_order_id);
