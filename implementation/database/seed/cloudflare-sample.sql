INSERT INTO products (
    id, style_code, name, category, can_sell, can_rent,
    default_sale_paise, default_rental_paise, default_deposit_paise
) VALUES (
    'c149bd48-1b7c-4c61-9847-00fb73b90554', 'CF-SAMPLE-01', 'Sample bridal lehenga',
    'Lehenga', 1, 1, 4500000, 250000, 200000
) ON CONFLICT (id) DO NOTHING;

INSERT INTO staff (id, email, password_hash, full_name, role, is_active)
VALUES ('cf-test-staff', 'sample-staff@example.invalid', 'sample account has no login', 'Sample Staff', 'owner', 0)
ON CONFLICT (id) DO NOTHING;

INSERT INTO customers (id, full_name) VALUES ('cf-test-customer', 'Sample Customer')
ON CONFLICT (id) DO NOTHING;

INSERT INTO business_settings (id, business_name, sample_mode, max_counter_discount_bps)
VALUES (1, 'Boutique OS Cloudflare Sample', 1, 500) ON CONFLICT (id) DO NOTHING;

INSERT INTO variants (id, product_id, sku)
VALUES ('cf-test-variant', 'c149bd48-1b7c-4c61-9847-00fb73b90554', 'CF-SAMPLE-M')
ON CONFLICT (id) DO NOTHING;

INSERT INTO retail_stock (variant_id, quantity) VALUES ('cf-test-variant', 3)
ON CONFLICT (variant_id) DO NOTHING;

INSERT INTO rental_pieces (id, variant_id, piece_code)
VALUES ('cf-test-piece', 'cf-test-variant', 'CF-SAMPLE-PIECE')
ON CONFLICT (id) DO NOTHING;

INSERT INTO sales (id, customer_id, status, subtotal_paise, discount_paise, total_paise, created_by)
VALUES ('cf-test-sale', 'cf-test-customer', 'confirmed', 4500000, 500000, 4000000, 'cf-test-staff')
ON CONFLICT (id) DO NOTHING;

INSERT INTO rentals (
    id, booking_number, customer_id, piece_id, status, scheduled_pickup_at,
    scheduled_return_at, blocked_until_at, agreed_rental_fee_paise, deposit_target_paise, created_by
) VALUES (
    'cf-test-rental', 'RB-CF-SAMPLE-01', 'cf-test-customer', 'cf-test-piece', 'reserved',
    '2030-01-01T09:00:00.000Z', '2030-01-02T09:00:00.000Z', '2030-01-03T09:00:00.000Z',
    250000, 200000, 'cf-test-staff'
) ON CONFLICT (id) DO NOTHING;

INSERT INTO charges (id, customer_id, sale_id, rental_id, charge_category, amount_paise, description, created_by) VALUES
    ('cf-test-sale-charge', 'cf-test-customer', 'cf-test-sale', NULL, 'retail_sale', 4000000, 'Sample sale', 'cf-test-staff'),
    ('cf-test-rental-charge', 'cf-test-customer', NULL, 'cf-test-rental', 'rental_fee', 250000, 'Sample rental', 'cf-test-staff')
ON CONFLICT (id) DO NOTHING;

INSERT INTO customer_payments (id, customer_id, direction, method, amount_paise, created_by) VALUES
    ('cf-test-sale-payment', 'cf-test-customer', 'receipt', 'upi', 4000000, 'cf-test-staff'),
    ('cf-test-rental-payment', 'cf-test-customer', 'receipt', 'cash', 100000, 'cf-test-staff')
ON CONFLICT (id) DO NOTHING;

INSERT INTO payment_allocations (id, customer_payment_id, charge_id, amount_paise, created_by) VALUES
    ('cf-test-sale-allocation', 'cf-test-sale-payment', 'cf-test-sale-charge', 4000000, 'cf-test-staff'),
    ('cf-test-rental-allocation', 'cf-test-rental-payment', 'cf-test-rental-charge', 100000, 'cf-test-staff')
ON CONFLICT (id) DO NOTHING;

INSERT INTO deposit_entries (id, rental_id, entry_type, method, amount_paise, created_by)
VALUES ('cf-test-rental-deposit', 'cf-test-rental', 'receipt', 'cash', 200000, 'cf-test-staff')
ON CONFLICT (id) DO NOTHING;
