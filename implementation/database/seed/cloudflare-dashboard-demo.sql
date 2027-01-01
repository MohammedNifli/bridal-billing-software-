-- Apply only to the separate public sample database, after cloudflare-sample.sql.
INSERT INTO staff (id, email, password_hash, full_name, role)
SELECT 'cf-public-sample-counter', 'test@gmail.com', 'password supplied by sample Worker', 'Sample Counter', 'counter'
WHERE EXISTS (SELECT 1 FROM business_settings WHERE id = 1 AND sample_mode = 1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO customers (id, full_name, created_by)
SELECT 'dash-sample-customer-1', 'Asha (sample)', 'cf-public-sample-counter'
WHERE EXISTS (SELECT 1 FROM staff WHERE id = 'cf-public-sample-counter')
UNION ALL
SELECT 'dash-sample-customer-2', 'Diya (sample)', 'cf-public-sample-counter'
WHERE EXISTS (SELECT 1 FROM staff WHERE id = 'cf-public-sample-counter')
ON CONFLICT (id) DO NOTHING;

INSERT INTO rental_pieces (id, variant_id, piece_code, maintenance_state, created_by)
SELECT 'dash-sample-out', 'cf-test-variant', 'SAMPLE-OUT', 'available', 'cf-public-sample-counter'
WHERE EXISTS (SELECT 1 FROM staff WHERE id = 'cf-public-sample-counter')
UNION ALL
SELECT 'dash-sample-ready', 'cf-test-variant', 'SAMPLE-READY', 'available', 'cf-public-sample-counter'
WHERE EXISTS (SELECT 1 FROM staff WHERE id = 'cf-public-sample-counter')
UNION ALL
SELECT 'dash-sample-care', 'cf-test-variant', 'SAMPLE-CARE', 'cleaning', 'cf-public-sample-counter'
WHERE EXISTS (SELECT 1 FROM staff WHERE id = 'cf-public-sample-counter')
ON CONFLICT (id) DO NOTHING;

WITH time AS (
  SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now','-4 days') AS past_pickup,
    strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day') AS past_return,
    strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day') AS future_pickup,
    strftime('%Y-%m-%dT%H:%M:%fZ','now','+3 days') AS future_return
)
INSERT INTO rentals (id, booking_number, customer_id, piece_id, status, scheduled_pickup_at, scheduled_return_at,
  blocked_until_at, actual_pickup_at, agreed_rental_fee_paise, deposit_target_paise, created_by)
SELECT 'dash-sample-rental-out', 'RB-SAMPLE-OUT', 'dash-sample-customer-1', 'dash-sample-out', 'picked_up',
  past_pickup, past_return, strftime('%Y-%m-%dT%H:%M:%fZ', past_return, '+24 hours'), past_pickup,
  350000, 200000, 'cf-public-sample-counter'
FROM time WHERE EXISTS (SELECT 1 FROM staff WHERE id = 'cf-public-sample-counter')
UNION ALL
SELECT 'dash-sample-rental-next', 'RB-SAMPLE-NEXT', 'dash-sample-customer-2', 'dash-sample-ready', 'reserved',
  future_pickup, future_return, strftime('%Y-%m-%dT%H:%M:%fZ', future_return, '+24 hours'), NULL,
  250000, 100000, 'cf-public-sample-counter'
FROM time WHERE EXISTS (SELECT 1 FROM staff WHERE id = 'cf-public-sample-counter')
ON CONFLICT (id) DO NOTHING;

INSERT INTO rental_piece_events (id, piece_id, rental_id, event_type, note, occurred_at, created_by)
SELECT 'dash-sample-event-out', piece_id, id, 'handover', 'Sample dress handed over', actual_pickup_at, created_by
FROM rentals WHERE id = 'dash-sample-rental-out'
ON CONFLICT (id) DO NOTHING;

INSERT INTO charges (id, customer_id, rental_id, charge_category, amount_paise, description, created_by)
SELECT 'fee-' || id, customer_id, id, 'rental_fee', agreed_rental_fee_paise, 'Sample rental fee', created_by
FROM rentals WHERE id IN ('dash-sample-rental-out', 'dash-sample-rental-next')
ON CONFLICT (id) DO NOTHING;

INSERT INTO customer_payments (id, customer_id, direction, method, reference_text, amount_paise, created_by)
SELECT 'receipt-' || id, customer_id, 'receipt', 'cash', booking_number,
  CASE WHEN status = 'picked_up' THEN agreed_rental_fee_paise ELSE 50000 END, created_by
FROM rentals WHERE id IN ('dash-sample-rental-out', 'dash-sample-rental-next')
ON CONFLICT (id) DO NOTHING;

INSERT INTO payment_allocations (id, customer_payment_id, charge_id, amount_paise, created_by)
SELECT 'allocation-' || r.id, p.id, 'fee-' || r.id, p.amount_paise, r.created_by
FROM rentals r JOIN customer_payments p ON p.id = 'receipt-' || r.id
WHERE r.id IN ('dash-sample-rental-out', 'dash-sample-rental-next')
ON CONFLICT (id) DO NOTHING;

INSERT INTO deposit_entries (id, rental_id, entry_type, method, reference_text, amount_paise, created_by)
SELECT 'deposit-' || id, id, 'receipt', 'cash', booking_number, deposit_target_paise, created_by
FROM rentals WHERE id IN ('dash-sample-rental-out', 'dash-sample-rental-next')
ON CONFLICT (id) DO NOTHING;
