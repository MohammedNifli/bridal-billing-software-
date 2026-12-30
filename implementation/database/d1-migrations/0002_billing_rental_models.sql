-- SQLite schema for the billing and rental read models and their shared ledger.
-- UUIDs are TEXT and supplied by the caller; money is stored as integer paise.

CREATE TABLE staff (
  id              TEXT PRIMARY KEY NOT NULL,
  email           TEXT NOT NULL UNIQUE,
  password_hash   TEXT NOT NULL,
  full_name       TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('owner', 'counter', 'tailor')),
  is_active       INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version         INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TABLE business_settings (
  id                            INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  business_name                 TEXT NOT NULL,
  address                       TEXT NOT NULL DEFAULT '',
  phone                         TEXT NOT NULL DEFAULT '',
  email                         TEXT NOT NULL DEFAULT '',
  tax_registration_number       TEXT,
  currency                      TEXT NOT NULL DEFAULT 'INR',
  timezone                      TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  sample_mode                   INTEGER NOT NULL DEFAULT 1,
  tax_mode                      TEXT NOT NULL DEFAULT 'unconfigured'
                                CHECK (tax_mode IN ('unconfigured', 'none', 'exclusive', 'inclusive')),
  default_tax_rate_bps          INTEGER NOT NULL DEFAULT 0 CHECK (default_tax_rate_bps BETWEEN 0 AND 10000),
  doc_prefixes_json             TEXT NOT NULL DEFAULT '{}',
  default_cutoff_time           TEXT NOT NULL DEFAULT '18:00',
  rental_cleaning_buffer_hours  INTEGER NOT NULL DEFAULT 24 CHECK (rental_cleaning_buffer_hours >= 0),
  max_counter_discount_bps      INTEGER NOT NULL DEFAULT 0 CHECK (max_counter_discount_bps BETWEEN 0 AND 10000),
  allow_counter_credit_sales    INTEGER NOT NULL DEFAULT 0,
  include_extra_charges_in_recovery INTEGER NOT NULL DEFAULT 0,
  review_thresholds_json        TEXT NOT NULL DEFAULT '{}',
  updated_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by                    TEXT REFERENCES staff(id),
  version                       INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TABLE customers (
  id                TEXT PRIMARY KEY NOT NULL,
  full_name         TEXT NOT NULL,
  phone_raw         TEXT,
  phone_normalized  TEXT,
  address           TEXT NOT NULL DEFAULT '',
  notes             TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by        TEXT REFERENCES staff(id),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version           INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE INDEX idx_customers_phone ON customers(phone_normalized) WHERE phone_normalized IS NOT NULL;

CREATE INDEX idx_customers_name ON customers(lower(full_name));

CREATE TABLE variants (
  id                    TEXT PRIMARY KEY NOT NULL,
  product_id            TEXT NOT NULL REFERENCES products(id),
  sku                   TEXT NOT NULL UNIQUE,
  size_label            TEXT NOT NULL DEFAULT '',
  colour_label          TEXT NOT NULL DEFAULT '',
  sale_price_paise      INTEGER CHECK (sale_price_paise IS NULL OR sale_price_paise >= 0),
  rental_fee_paise      INTEGER CHECK (rental_fee_paise IS NULL OR rental_fee_paise >= 0),
  deposit_paise         INTEGER CHECK (deposit_paise IS NULL OR deposit_paise >= 0),
  reorder_level_qty     REAL NOT NULL DEFAULT 0 CHECK (reorder_level_qty >= 0),
  is_active             INTEGER NOT NULL DEFAULT 1,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by            TEXT REFERENCES staff(id),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version               INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE INDEX idx_variants_product ON variants(product_id);

CREATE TABLE rental_pieces (
  id                  TEXT PRIMARY KEY NOT NULL,
  variant_id          TEXT NOT NULL REFERENCES variants(id),
  piece_code          TEXT NOT NULL UNIQUE,
  maintenance_state   TEXT NOT NULL DEFAULT 'available'
                      CHECK (maintenance_state IN ('available', 'cleaning', 'repair', 'retired')),
  condition_notes     TEXT NOT NULL DEFAULT '',
  accessories_json    TEXT NOT NULL DEFAULT '[]',
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by          TEXT REFERENCES staff(id),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version             INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE INDEX idx_rental_pieces_variant ON rental_pieces(variant_id);

CREATE TABLE action_requests (
  id                  TEXT PRIMARY KEY NOT NULL,
  action_scope        TEXT NOT NULL,
  idempotency_key     TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  result_id           TEXT,
  response_json       TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by          TEXT REFERENCES staff(id),
  UNIQUE (action_scope, idempotency_key)
) STRICT;

CREATE TABLE documents (
  id                  TEXT PRIMARY KEY NOT NULL,
  document_number     TEXT NOT NULL UNIQUE,
  document_type       TEXT NOT NULL,
  is_sample           INTEGER NOT NULL DEFAULT 1,
  customer_id         TEXT REFERENCES customers(id),
  source_id           TEXT NOT NULL,
  business_snapshot   TEXT NOT NULL,
  line_snapshot       TEXT NOT NULL,
  totals_snapshot     TEXT NOT NULL,
  issued_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by          TEXT NOT NULL REFERENCES staff(id)
) STRICT;

CREATE INDEX idx_documents_source ON documents(source_id);

CREATE TABLE sales (
  id                  TEXT PRIMARY KEY NOT NULL,
  customer_id         TEXT NOT NULL REFERENCES customers(id),
  status              TEXT NOT NULL CHECK (status IN ('draft', 'confirmed', 'reversed')),
  subtotal_paise      INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  discount_paise      INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  tax_paise           INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  total_paise         INTEGER NOT NULL DEFAULT 0 CHECK (total_paise >= 0),
  payment_due_at      TEXT,
  document_id         TEXT REFERENCES documents(id),
  confirmed_at        TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by          TEXT NOT NULL REFERENCES staff(id),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version             INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TABLE sale_lines (
  id                  TEXT PRIMARY KEY NOT NULL,
  sale_id             TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  variant_id          TEXT NOT NULL REFERENCES variants(id),
  description_snap    TEXT NOT NULL,
  quantity            REAL NOT NULL CHECK (quantity > 0),
  unit_price_paise    INTEGER NOT NULL CHECK (unit_price_paise >= 0),
  discount_paise      INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  tax_rate_bps        INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  tax_paise           INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  line_total_paise    INTEGER NOT NULL CHECK (line_total_paise >= 0),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX idx_sale_lines_sale ON sale_lines(sale_id);

CREATE TABLE rentals (
  id                      TEXT PRIMARY KEY NOT NULL,
  booking_number          TEXT NOT NULL UNIQUE,
  customer_id             TEXT NOT NULL REFERENCES customers(id),
  piece_id                TEXT NOT NULL REFERENCES rental_pieces(id),
  status                  TEXT NOT NULL CHECK (status IN ('reserved', 'picked_up', 'returned', 'settled', 'cancelled')),
  scheduled_pickup_at     TEXT NOT NULL,
  scheduled_return_at     TEXT NOT NULL,
  cleaning_buffer_hours   INTEGER NOT NULL DEFAULT 24 CHECK (cleaning_buffer_hours >= 0),
  blocked_until_at        TEXT NOT NULL,
  actual_pickup_at        TEXT,
  actual_return_at        TEXT,
  agreed_rental_fee_paise INTEGER NOT NULL CHECK (agreed_rental_fee_paise >= 0),
  tax_paise               INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  deposit_target_paise    INTEGER NOT NULL DEFAULT 0 CHECK (deposit_target_paise >= 0),
  payment_due_at          TEXT,
  schedule_revision       INTEGER NOT NULL DEFAULT 1,
  notes                   TEXT NOT NULL DEFAULT '',
  created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by              TEXT NOT NULL REFERENCES staff(id),
  updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version                 INTEGER NOT NULL DEFAULT 1,
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', scheduled_pickup_at) IS scheduled_pickup_at),
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', scheduled_return_at) IS scheduled_return_at),
  CHECK (scheduled_return_at > scheduled_pickup_at),
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', blocked_until_at) IS blocked_until_at),
  CHECK (blocked_until_at >= strftime('%Y-%m-%dT%H:%M:%fZ', scheduled_return_at, '+' || cleaning_buffer_hours || ' hours')
         AND julianday(scheduled_return_at, '+' || cleaning_buffer_hours || ' hours') IS NOT NULL)
) STRICT;

CREATE INDEX idx_rentals_piece_pickup ON rentals(piece_id, actual_pickup_at);

CREATE INDEX idx_rentals_piece_sched ON rentals(piece_id, scheduled_pickup_at, blocked_until_at);

CREATE INDEX idx_rentals_status_due ON rentals(status, scheduled_return_at);

CREATE TABLE custom_orders (
  id                    TEXT PRIMARY KEY NOT NULL,
  order_number          TEXT NOT NULL UNIQUE,
  customer_id           TEXT NOT NULL REFERENCES customers(id),
  product_id            TEXT REFERENCES products(id),
  reference_file_id     TEXT REFERENCES files(id),
  design_notes          TEXT NOT NULL DEFAULT '',
  stage                 TEXT NOT NULL CHECK (stage IN (
                          'confirmed', 'cutting', 'stitching', 'trial',
                          'alteration', 'ready', 'delivered', 'cancelled'
                        )),
  estimate_paise        INTEGER NOT NULL CHECK (estimate_paise >= 0),
  final_price_paise     INTEGER CHECK (final_price_paise IS NULL OR final_price_paise >= 0),
  tax_paise             INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  assigned_tailor_id    TEXT REFERENCES staff(id),
  trial_due_at          TEXT,
  delivery_due_at       TEXT,
  payment_due_at        TEXT,
  delivered_at          TEXT,
  schedule_revision     INTEGER NOT NULL DEFAULT 1,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by            TEXT NOT NULL REFERENCES staff(id),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version               INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE INDEX idx_custom_orders_tailor ON custom_orders(assigned_tailor_id, stage);

CREATE TABLE charges (
  id                TEXT PRIMARY KEY NOT NULL,
  customer_id       TEXT NOT NULL REFERENCES customers(id),
  sale_id           TEXT REFERENCES sales(id),
  rental_id         TEXT REFERENCES rentals(id),
  custom_order_id   TEXT REFERENCES custom_orders(id),
  charge_category   TEXT NOT NULL CHECK (charge_category IN (
                      'retail_sale', 'rental_fee', 'rental_extra_damage', 'rental_extra_late',
                      'custom_order', 'tax', 'cancellation_fee', 'credit_reversal'
                    )),
  amount_paise      INTEGER NOT NULL, -- positive for charge, negative for linked credit/reversal
  description       TEXT NOT NULL,
  reverses_charge_id TEXT REFERENCES charges(id),
  posted_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by        TEXT NOT NULL REFERENCES staff(id),
  CHECK ((sale_id IS NOT NULL) + (rental_id IS NOT NULL) + (custom_order_id IS NOT NULL) = 1)
) STRICT;

CREATE INDEX idx_charges_customer ON charges(customer_id, posted_at);

CREATE INDEX idx_charges_rental ON charges(rental_id);

CREATE TABLE customer_payments (
  id                TEXT PRIMARY KEY NOT NULL,
  customer_id       TEXT NOT NULL REFERENCES customers(id),
  direction         TEXT NOT NULL CHECK (direction IN ('receipt', 'refund')),
  method            TEXT NOT NULL CHECK (method IN ('cash', 'upi', 'bank_other')),
  reference_text    TEXT NOT NULL DEFAULT '',
  amount_paise      INTEGER NOT NULL CHECK (amount_paise > 0),
  occurred_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  action_request_id TEXT REFERENCES action_requests(id),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by        TEXT NOT NULL REFERENCES staff(id)
) STRICT;

CREATE INDEX idx_customer_payments_customer ON customer_payments(customer_id, occurred_at);

CREATE TABLE payment_allocations (
  id                  TEXT PRIMARY KEY NOT NULL,
  customer_payment_id TEXT NOT NULL REFERENCES customer_payments(id),
  charge_id           TEXT NOT NULL REFERENCES charges(id),
  amount_paise        INTEGER NOT NULL CHECK (amount_paise > 0),
  allocated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by          TEXT NOT NULL REFERENCES staff(id)
) STRICT;

CREATE INDEX idx_payment_alloc_charge ON payment_allocations(charge_id);

CREATE INDEX idx_payment_alloc_payment ON payment_allocations(customer_payment_id);

CREATE TABLE deposit_entries (
  id                TEXT PRIMARY KEY NOT NULL,
  rental_id         TEXT NOT NULL REFERENCES rentals(id),
  entry_type        TEXT NOT NULL CHECK (entry_type IN ('receipt', 'deduction', 'refund')),
  method            TEXT CHECK (method IN ('cash', 'upi', 'bank_other')),
  reference_text    TEXT NOT NULL DEFAULT '',
  amount_paise      INTEGER NOT NULL CHECK (amount_paise > 0),
  linked_charge_id  TEXT REFERENCES charges(id),
  occurred_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by        TEXT NOT NULL REFERENCES staff(id),
  CHECK (entry_type <> 'deduction' OR linked_charge_id IS NOT NULL)
) STRICT;

CREATE INDEX idx_deposit_entries_rental ON deposit_entries(rental_id);

-- One settlement view: a deposit deduction pays its linked charge without
-- inventing another cash receipt. Credits and refunds remain distinct entries.
CREATE VIEW charge_balances AS
SELECT c.*,
       COALESCE(p.net_paid, 0) AS cash_paid_paise,
       COALESCE(d.deducted, 0) AS deposit_paid_paise,
       (COALESCE(p.net_paid, 0) + COALESCE(d.deducted, 0)) AS settled_paise,
       (c.amount_paise - COALESCE(p.net_paid, 0) - COALESCE(d.deducted, 0)) AS balance_paise
FROM charges c
LEFT JOIN (
  SELECT a.charge_id, SUM(CASE WHEN p.direction='receipt' THEN a.amount_paise ELSE -a.amount_paise END) AS net_paid
  FROM payment_allocations a JOIN customer_payments p ON p.id=a.customer_payment_id
  GROUP BY a.charge_id
) p ON p.charge_id=c.id
LEFT JOIN (
  SELECT linked_charge_id, SUM(amount_paise) AS deducted
  FROM deposit_entries WHERE entry_type='deduction' GROUP BY linked_charge_id
) d ON d.linked_charge_id=c.id;

CREATE VIEW source_balances AS
SELECT customer_id, sale_id, rental_id, custom_order_id,
       SUM(amount_paise) AS charged_paise,
       SUM(settled_paise) AS settled_paise,
       MAX(SUM(balance_paise),0) AS due_paise,
       MAX(-SUM(balance_paise),0) AS credit_paise
FROM charge_balances
GROUP BY customer_id,sale_id,rental_id,custom_order_id;

CREATE TRIGGER rental_booking_no_overlap_insert
BEFORE INSERT ON rentals
WHEN NEW.status IN ('reserved', 'picked_up')
BEGIN
  SELECT RAISE(ABORT, 'RENTAL_OVERLAP')
  WHERE EXISTS (
    SELECT 1 FROM rentals r
    WHERE r.piece_id = NEW.piece_id AND r.status IN ('reserved', 'picked_up') AND r.id <> NEW.id
      AND r.scheduled_pickup_at < NEW.blocked_until_at
      AND r.blocked_until_at > NEW.scheduled_pickup_at
  );
END;

CREATE TRIGGER rental_booking_no_overlap_update
BEFORE UPDATE OF piece_id, status, scheduled_pickup_at, blocked_until_at ON rentals
WHEN NEW.status IN ('reserved', 'picked_up')
BEGIN
  SELECT RAISE(ABORT, 'RENTAL_OVERLAP')
  WHERE EXISTS (
    SELECT 1 FROM rentals r
    WHERE r.piece_id = NEW.piece_id AND r.status IN ('reserved', 'picked_up') AND r.id <> OLD.id
      AND r.scheduled_pickup_at < NEW.blocked_until_at
      AND r.blocked_until_at > NEW.scheduled_pickup_at
  );
END;
