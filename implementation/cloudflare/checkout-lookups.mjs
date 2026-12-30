export async function checkoutLookup(db, url) {
  if (url.pathname === "/api/settings") {
    const settings = await db.prepare(`SELECT business_name, address, phone, email, timezone, currency, sample_mode,
      tax_mode, default_tax_rate_bps, allow_counter_credit_sales, max_counter_discount_bps, rental_cleaning_buffer_hours
      FROM business_settings WHERE id = 1`).first();
    if (settings) {
      settings.sample_mode = Boolean(settings.sample_mode);
      settings.allow_counter_credit_sales = Boolean(settings.allow_counter_credit_sales);
    }
    return { settings };
  }

  if (url.pathname === "/api/customers") {
    const query = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 100);
    const { results: customers } = await db.prepare(`SELECT id, full_name, phone_raw FROM customers
      WHERE instr(lower(full_name), ?) > 0 OR instr(lower(COALESCE(phone_raw, '')), ?) > 0
      ORDER BY full_name LIMIT 100`).bind(query, query).all();
    return { customers };
  }

  if (url.pathname === "/api/inventory/balances") {
    const { results: variants } = await db.prepare(`SELECT v.id, v.sku, v.product_id, p.name AS product_name,
        v.size_label, v.colour_label, p.can_sell, COALESCE(v.sale_price_paise, p.default_sale_paise) AS sale_price_paise,
        COALESCE(s.quantity, 0) AS quantity
      FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN retail_stock s ON s.variant_id = v.id
      WHERE v.is_active = 1 AND p.is_active = 1 ORDER BY v.sku`).all();
    return { variants, materials: [] };
  }

  if (url.pathname === "/api/inventory/pieces") {
    const { results: pieces } = await db.prepare(`SELECT rp.*, p.id AS product_id, p.name AS product_name,
        v.sku, v.size_label, v.colour_label, COALESCE(v.rental_fee_paise,p.default_rental_paise) AS rental_fee_paise,
        COALESCE(v.deposit_paise,p.default_deposit_paise) AS deposit_paise
      FROM rental_pieces rp JOIN variants v ON v.id = rp.variant_id JOIN products p ON p.id = v.product_id
      WHERE p.is_active = 1 AND p.can_rent = 1 ORDER BY rp.piece_code`).all();
    return { pieces };
  }

  if (url.pathname === "/api/documents") {
    const { results } = await db.prepare(`SELECT * FROM documents WHERE source_id = ? ORDER BY issued_at DESC`)
      .bind(url.searchParams.get("sourceId") ?? "").all();
    const documents = results.map(row => ({ ...row, business_snapshot: JSON.parse(row.business_snapshot),
      line_snapshot: JSON.parse(row.line_snapshot), totals_snapshot: JSON.parse(row.totals_snapshot) }));
    return { documents };
  }

  if (url.pathname === "/api/documents/printer") return { configured: false, mode: "lan" };
  return null;
}
