CREATE TABLE materials (
  id TEXT PRIMARY KEY NOT NULL,
  material_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  base_unit TEXT NOT NULL CHECK (base_unit IN ('metre','piece','gram','spool','pack')),
  reorder_qty_scaled INTEGER NOT NULL CHECK (reorder_qty_scaled >= 0),
  quantity_scaled INTEGER NOT NULL DEFAULT 0 CHECK (quantity_scaled >= 0),
  created_by TEXT NOT NULL REFERENCES staff(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE stock_entries (
  id TEXT PRIMARY KEY NOT NULL REFERENCES action_requests(id),
  variant_id TEXT REFERENCES variants(id),
  material_id TEXT REFERENCES materials(id),
  signed_qty_scaled INTEGER NOT NULL CHECK (signed_qty_scaled <> 0),
  unit TEXT NOT NULL,
  unit_cost_paise INTEGER CHECK (unit_cost_paise >= 0),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('opening_receipt','adjustment')),
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES staff(id),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((variant_id IS NULL) <> (material_id IS NULL)),
  CHECK (variant_id IS NULL OR signed_qty_scaled % 10000 = 0)
) STRICT;

CREATE TRIGGER apply_retail_stock_entry AFTER INSERT ON stock_entries WHEN NEW.variant_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'INSUFFICIENT_STOCK')
    WHERE COALESCE((SELECT quantity FROM retail_stock WHERE variant_id = NEW.variant_id), 0) + NEW.signed_qty_scaled / 10000 < 0;
  INSERT INTO retail_stock(variant_id, quantity)
    VALUES (NEW.variant_id, MAX(NEW.signed_qty_scaled / 10000, 0))
    ON CONFLICT(variant_id) DO UPDATE SET quantity = quantity + NEW.signed_qty_scaled / 10000;
END;

CREATE TRIGGER apply_material_stock_entry AFTER INSERT ON stock_entries WHEN NEW.material_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'INVALID_STOCK_UNIT') WHERE NOT EXISTS (SELECT 1 FROM materials WHERE id = NEW.material_id AND base_unit = NEW.unit);
  SELECT RAISE(ABORT, 'INSUFFICIENT_STOCK') WHERE EXISTS (SELECT 1 FROM materials WHERE id = NEW.material_id AND quantity_scaled + NEW.signed_qty_scaled < 0);
  UPDATE materials SET quantity_scaled = quantity_scaled + NEW.signed_qty_scaled WHERE id = NEW.material_id;
END;

CREATE TABLE piece_acquisitions (
  piece_id TEXT PRIMARY KEY NOT NULL REFERENCES rental_pieces(id),
  source_type TEXT NOT NULL,
  acquisition_date TEXT NOT NULL,
  allocated_cost_paise INTEGER CHECK (allocated_cost_paise >= 0),
  cost_completeness TEXT NOT NULL CHECK (cost_completeness IN ('complete','partial','unknown')),
  payment_allocation_status TEXT NOT NULL CHECK (payment_allocation_status IN ('allocated','partially_allocated','unallocated','unknown','not_applicable')),
  created_by TEXT NOT NULL REFERENCES staff(id)
) STRICT;

CREATE TABLE rental_piece_events (
  id TEXT PRIMARY KEY NOT NULL,
  piece_id TEXT NOT NULL REFERENCES rental_pieces(id),
  rental_id TEXT REFERENCES rentals(id),
  event_type TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  reverses_event_id TEXT REFERENCES rental_piece_events(id),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by TEXT NOT NULL REFERENCES staff(id)
) STRICT;

CREATE INDEX idx_piece_events_piece ON rental_piece_events(piece_id, occurred_at);
