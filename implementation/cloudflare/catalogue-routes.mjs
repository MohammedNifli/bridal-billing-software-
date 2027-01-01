const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message, status) => json({ error: { message } }, status);
const text = (value, limit, required = true) => typeof value === "string" && value.length <= limit && (!required || value.trim());
const money = value => value == null || (Number.isSafeInteger(value) && value >= 0);
const switches = { canSell: "can_sell", canRent: "can_rent", canCustomize: "can_customize" };
const prices = { defaultSalePaise: "default_sale_paise", defaultRentalPaise: "default_rental_paise",
  defaultCustomPaise: "default_custom_paise", defaultDepositPaise: "default_deposit_paise" };
const activeFlags = row => ({ ...row, can_sell: Boolean(row.can_sell), can_rent: Boolean(row.can_rent),
  can_customize: Boolean(row.can_customize), is_active: Boolean(row.is_active) });

export async function catalogueRoute(request, db, staff) {
  const url = new URL(request.url);
  const root = /^\/api\/catalogue\/products\/?$/.test(url.pathname);
  const item = /^\/api\/catalogue\/products\/([^/]+)(\/variants)?$/.exec(url.pathname);
  const query = (sql, ...args) => db.prepare(sql).bind(...args);

  if (root && request.method === "GET") {
    const filter = (url.searchParams.get("q") ?? "").toLowerCase().trim().slice(0, 200);
    const { results } = await query(`SELECT p.*, (
      SELECT json_group_array(json_object('id', v.id, 'sku', v.sku, 'size_label', v.size_label,
        'colour_label', v.colour_label, 'stock_qty', COALESCE(s.quantity, 0), 'sale_price_paise', v.sale_price_paise,
        'rental_fee_paise', v.rental_fee_paise, 'deposit_paise', v.deposit_paise, 'reorder_level_qty', v.reorder_level_qty,
        'rental_piece_count', (SELECT COUNT(*) FROM rental_pieces r WHERE r.variant_id = v.id)) ORDER BY v.sku)
      FROM variants v LEFT JOIN retail_stock s ON s.variant_id = v.id WHERE v.product_id = p.id
    ) AS variants FROM products p WHERE instr(lower(p.name), ?) > 0 OR instr(lower(p.style_code), ?) > 0 ORDER BY p.name`, filter, filter).all();
    return json({ products: results.map(row => ({ ...activeFlags(row), variants: JSON.parse(row.variants) })) });
  }

  const create = root && request.method === "POST";
  const variant = Boolean(item?.[2]) && request.method === "POST";
  const edit = Boolean(item && !item[2]) && request.method === "PATCH";
  if (!create && !variant && !edit) return null;
  if (staff.role !== "owner") return error("Owner permission required to edit the catalogue.", 403);
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return error("Open Boutique OS directly before saving a product.", 403);
  }
  const data = await request.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data)) return error("Check the product details.", 400);

  const id = edit ? item[1] : crypto.randomUUID();
  const action = variant ? "create_variant" : create ? "create_product" : "update_product";
  const table = variant ? "variants" : "products";
  const audit = query(`INSERT INTO catalogue_changes (id, record_id, actor_id, action)
    SELECT ?, id, ?, ? FROM ${table} WHERE id = ?`, crypto.randomUUID(), staff.id, action, id);
  let write;
  if (variant) {
    const { sku, sizeLabel = "", colourLabel = "", salePricePaise = null, rentalFeePaise = null, depositPaise = null, reorderLevelQty = 0 } = data;
    if (!text(sku, 80) || !text(sizeLabel, 40, false) || !text(colourLabel, 40, false) ||
        ![salePricePaise, rentalFeePaise, depositPaise].every(money) || !Number.isFinite(reorderLevelQty) || reorderLevelQty < 0) {
      return error("Check the SKU, variant details and prices.", 400);
    }
    write = query(`INSERT INTO variants (id, sku, product_id, size_label, colour_label, sale_price_paise, rental_fee_paise,
      deposit_paise, reorder_level_qty, created_by) SELECT ?, ?, id, ?, ?, ?, ?, ?, ?, ? FROM products WHERE id = ? RETURNING *`,
    id, sku.trim().toUpperCase(), sizeLabel, colourLabel, salePricePaise, rentalFeePaise, depositPaise, reorderLevelQty, staff.id, item[1]);
  } else {
    if ((create && !text(data.styleCode, 60)) ||
        ((create || data.name !== undefined) && !text(data.name, 200)) ||
        ((create || data.category !== undefined) && !text(data.category, 80)) ||
        (data.description !== undefined && !text(data.description, 1000, false))) return error("Check the product name, code and category.", 400);
    const values = {};
    if (create) Object.assign(values, { id, style_code: data.styleCode.trim().toUpperCase(), created_by: staff.id });
    for (const field of ["name", "category", "description"]) if (data[field] !== undefined) values[field] = data[field].trim();
    for (const [field, column] of Object.entries(switches)) {
      if (data[field] === undefined) continue;
      if (typeof data[field] !== "boolean") return error("Choose valid service options.", 400);
      values[column] = Number(data[field]);
    }
    for (const [field, column] of Object.entries(prices)) {
      if (data[field] === undefined) continue;
      if (!money(data[field])) return error("Enter prices in whole paise.", 400);
      values[column] = data[field];
    }
    if (data.photoFileId !== undefined) {
      if (data.photoFileId !== null) {
        if (typeof data.photoFileId !== "string") return error("Choose a product photo.", 400);
        const photo = await query("SELECT id FROM files WHERE id = ? AND access_policy = 'staff' AND mime_type LIKE 'image/%'", data.photoFileId).first();
        if (!photo) return error("Choose an uploaded product image.", 400);
      }
      values.photo_file_id = data.photoFileId;
    }
    const fields = Object.keys(values);
    write = create ? query(`INSERT INTO products (${fields.join(", ")}) VALUES (${fields.map(() => "?").join(", ")}) RETURNING *`, ...Object.values(values))
      : query(`UPDATE products SET ${[...fields.map(column => `${column} = ?`), "version = version + 1",
        "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"].join(", ")} WHERE id = ? RETURNING *`, ...Object.values(values), id);
  }

  try {
    const [saved] = await db.batch([write, audit]);
    const record = saved.results[0];
    if (!record) return error("Product not found.", 404);
    return variant ? json({ variant: record }, 201) : json({ product: activeFlags(record) }, create ? 201 : 200);
  } catch (failure) {
    if (/UNIQUE constraint failed: (products\.style_code|variants\.sku)/.test(failure?.message ?? "")) {
      return error("That product code or SKU is already in use.", 409);
    }
    throw failure;
  }
}
