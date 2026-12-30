CREATE TABLE document_sequences (
  sequence_key TEXT PRIMARY KEY NOT NULL,
  last_value INTEGER NOT NULL CHECK (last_value > 0)
) STRICT;

CREATE TABLE retail_stock (
  variant_id TEXT PRIMARY KEY NOT NULL REFERENCES variants(id),
  quantity INTEGER NOT NULL CHECK (quantity >= 0)
) STRICT;

CREATE TABLE retail_stock_movements (
  sale_line_id TEXT PRIMARY KEY NOT NULL REFERENCES sale_lines(id),
  variant_id TEXT NOT NULL REFERENCES variants(id),
  signed_qty INTEGER NOT NULL CHECK (signed_qty < 0),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE TRIGGER deduct_confirmed_sale_stock
AFTER INSERT ON sale_lines
WHEN (SELECT status FROM sales WHERE id = NEW.sale_id) = 'confirmed'
BEGIN
  SELECT RAISE(ABORT, 'INSUFFICIENT_STOCK') WHERE NOT EXISTS (
    SELECT 1 FROM retail_stock s JOIN variants v ON v.id = s.variant_id JOIN products p ON p.id = v.product_id
    WHERE s.variant_id = NEW.variant_id AND s.quantity >= NEW.quantity
      AND v.is_active = 1 AND p.is_active = 1 AND p.can_sell = 1
  );
  UPDATE retail_stock SET quantity = quantity - NEW.quantity WHERE variant_id = NEW.variant_id;
  INSERT INTO retail_stock_movements (sale_line_id, variant_id, signed_qty)
  VALUES (NEW.id, NEW.variant_id, -NEW.quantity);
END;

CREATE TABLE checkout_audit (
  action_id TEXT PRIMARY KEY NOT NULL REFERENCES action_requests(id),
  actor_id TEXT NOT NULL REFERENCES staff(id),
  source_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('sales.confirm', 'rentals.reserve')),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;
