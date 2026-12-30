INSERT INTO products (
    id, style_code, name, category, can_sell, can_rent,
    default_sale_paise, default_rental_paise, default_deposit_paise
) VALUES (
    'c149bd48-1b7c-4c61-9847-00fb73b90554', 'CF-SAMPLE-01', 'Sample bridal lehenga',
    'Lehenga', 1, 1, 4500000, 250000, 200000
) ON CONFLICT (id) DO NOTHING;
