const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message, status) => json({ error: { message } }, status);
const units = new Set(["metre", "piece", "gram", "spool", "pack"]);
const text = (value, limit) => typeof value === "string" && value.length <= limit;
const scaleQuantity = value => {
  if (typeof value !== "number") return null;
  const scaled = Math.round(value * 10000);
  return Number.isSafeInteger(scaled) && scaled / 10000 === value ? scaled : null;
};

export async function inventoryRoute(request, db, staff) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const prepare = (sql, ...args) => db.prepare(sql).bind(...args);
  const materials = () => db.prepare(`SELECT id, material_code, name, base_unit, created_at,
    reorder_qty_scaled / 10000.0 AS reorder_level_qty, quantity_scaled / 10000.0 AS stock_qty,
    quantity_scaled / 10000.0 AS quantity FROM materials ORDER BY name`).all();

  if (request.method === "GET") {
    if (path === "/api/catalogue/materials") return json({ materials: (await materials()).results });
    if (path === "/api/inventory/balances") {
      const [variants, stock] = await Promise.all([db.prepare(`SELECT v.id, v.sku, v.size_label, v.colour_label, v.reorder_level_qty,
        COALESCE(v.sale_price_paise,p.default_sale_paise) AS sale_price_paise,
        COALESCE(v.rental_fee_paise,p.default_rental_paise) AS rental_fee_paise,
        p.can_sell,p.can_rent, p.id AS product_id, p.style_code, p.name AS product_name, COALESCE(s.quantity,0) AS quantity
        FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN retail_stock s ON s.variant_id = v.id
        WHERE p.is_active = 1 AND v.is_active = 1 ORDER BY p.name,v.sku`).all(), materials()]);
      return json({ variants: variants.results.map(row => ({ ...row, can_sell: Boolean(row.can_sell), can_rent: Boolean(row.can_rent) })), materials: stock.results });
    }
    if (path === "/api/inventory/movements") {
      const { results } = await db.prepare(`SELECT x.*, v.sku, m.material_code, s.full_name AS actor_name FROM (
        SELECT e.id, e.variant_id, e.material_id, e.signed_qty_scaled / 10000.0 AS signed_qty, e.unit, e.unit_cost_paise,
          CASE WHEN i.id IS NULL THEN e.movement_type ELSE 'material_issue' END AS movement_type,
          COALESCE(i.custom_order_id,e.id) AS source_id,
          CASE WHEN o.id IS NULL THEN e.reason ELSE o.order_number || ' · ' || e.reason END AS reason, e.occurred_at, e.created_by
          FROM stock_entries e LEFT JOIN custom_order_material_issues i ON i.id=e.id LEFT JOIN custom_orders o ON o.id=i.custom_order_id
        UNION ALL
        SELECT mv.sale_line_id, mv.variant_id, NULL, mv.signed_qty, 'unit', NULL, 'sale', sale.id,
          COALESCE(doc.document_number, 'Retail sale'), mv.occurred_at, sale.created_by
          FROM retail_stock_movements mv JOIN sale_lines sl ON sl.id = mv.sale_line_id
          JOIN sales sale ON sale.id = sl.sale_id LEFT JOIN documents doc ON doc.id = sale.document_id
      ) x LEFT JOIN variants v ON v.id = x.variant_id LEFT JOIN materials m ON m.id = x.material_id
        JOIN staff s ON s.id = x.created_by ORDER BY x.occurred_at DESC, x.id LIMIT 200`).all();
      return json({ movements: staff.role === "owner" ? results : results.map(({ unit_cost_paise, ...row }) => row) });
    }
    if (path === "/api/inventory/pieces") {
      const acquisition = staff.role === "owner" ? ", a.allocated_cost_paise, a.cost_completeness, a.payment_allocation_status" : "";
      const { results } = await db.prepare(`SELECT r.*, p.id AS product_id, p.name AS product_name, p.style_code,
        v.sku, v.size_label, v.colour_label, COALESCE(v.rental_fee_paise,p.default_rental_paise) AS rental_fee_paise,
        COALESCE(v.deposit_paise,p.default_deposit_paise) AS deposit_paise,
        EXISTS(SELECT 1 FROM rentals b WHERE b.piece_id = r.id AND b.status = 'picked_up') AS is_out,
        EXISTS(SELECT 1 FROM rentals b WHERE b.piece_id = r.id AND b.status = 'picked_up'
          AND b.scheduled_return_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')) AS is_overdue,
        (SELECT COUNT(*) FROM rental_piece_events e WHERE e.piece_id = r.id AND e.event_type = 'handover'
          AND NOT EXISTS (SELECT 1 FROM rental_piece_events rev WHERE rev.reverses_event_id = e.id AND rev.event_type = 'handover_reversal')) AS times_rented
        ${acquisition} FROM rental_pieces r JOIN variants v ON v.id = r.variant_id JOIN products p ON p.id = v.product_id
        LEFT JOIN piece_acquisitions a ON a.piece_id = r.id ORDER BY r.piece_code`).all();
      return json({ pieces: results.map(row => ({ ...row, accessories_json: JSON.parse(row.accessories_json),
        is_out: Boolean(row.is_out), is_currently_out: Boolean(row.is_out), is_overdue: Boolean(row.is_overdue) })) });
    }
    return null;
  }

  const opening = path === "/api/inventory/opening-stock";
  const adjustment = path === "/api/inventory/adjust";
  const material = path === "/api/catalogue/materials";
  const piece = path === "/api/inventory/pieces";
  if (request.method !== "POST" || !(opening || adjustment || material || piece)) return null;
  if (staff.role !== "owner") return error("Owner permission required to change inventory.", 403);
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") return error("Open Boutique OS directly before saving inventory.", 403);
  const data = await request.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data)) return error("Check the inventory details.", 400);

  try {
    if (material) {
      const { materialCode, name, baseUnit } = data;
      const reorder = scaleQuantity(data.reorderLevelQty ?? 0);
      if (!text(materialCode, 60) || !materialCode.trim() || !text(name, 160) || !name.trim() || !units.has(baseUnit) || reorder == null || reorder < 0) {
        return error("Check the material code, name, stock unit and reorder quantity.", 400);
      }
      const result = await prepare(`INSERT INTO materials (id, material_code, name, base_unit, reorder_qty_scaled, created_by)
        VALUES (?, ?, ?, ?, ?, ?) RETURNING id, material_code, name, base_unit, reorder_qty_scaled / 10000.0 AS reorder_level_qty`,
      crypto.randomUUID(), materialCode.trim().toUpperCase(), name.trim(), baseUnit, reorder, staff.id).first();
      return json({ material: result }, 201);
    }

    if (piece) {
      const { variantId, pieceCode, conditionNotes = "Good", accessories = [], allocatedCostPaise = null,
        costCompleteness = "unknown", paymentAllocationStatus = "unknown" } = data;
      const acquisitionDate = data.acquisitionDate ?? new Date().toISOString().slice(0, 10);
      if (!text(variantId, 100) || !text(pieceCode, 60) || !pieceCode.trim() || !text(conditionNotes, 500) ||
          !Array.isArray(accessories) || accessories.length > 50 || !accessories.every(item => text(item, 160)) ||
          (allocatedCostPaise !== null && (!Number.isSafeInteger(allocatedCostPaise) || allocatedCostPaise < 0)) ||
          !["complete", "partial", "unknown"].includes(costCompleteness) ||
          !["allocated", "partially_allocated", "unallocated", "unknown", "not_applicable"].includes(paymentAllocationStatus) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(acquisitionDate) || new Date(`${acquisitionDate}T00:00Z`).toJSON()?.slice(0, 10) !== acquisitionDate) {
        return error("Check the piece code, acquisition details and condition.", 400);
      }
      if (!await prepare("SELECT id FROM variants WHERE id = ?", variantId).first()) return error("Variant not found.", 404);
      const id = crypto.randomUUID();
      const [saved] = await db.batch([
        prepare(`INSERT INTO rental_pieces (id,variant_id,piece_code,condition_notes,accessories_json,created_by)
          VALUES (?,?,?,?,?,?) RETURNING *`, id, variantId, pieceCode.trim().toUpperCase(), conditionNotes, JSON.stringify(accessories), staff.id),
        prepare(`INSERT INTO piece_acquisitions (piece_id,source_type,acquisition_date,allocated_cost_paise,cost_completeness,payment_allocation_status,created_by)
          VALUES (?, 'opening_stock', ?, ?, ?, ?, ?)`, id, acquisitionDate, allocatedCostPaise, costCompleteness, paymentAllocationStatus, staff.id),
        prepare(`INSERT INTO rental_piece_events (id,piece_id,event_type,note,created_by) VALUES (?,?,'registered','Physical rental piece registered',?)`, crypto.randomUUID(), id, staff.id),
      ]);
      return json({ piece: { ...saved.results[0], accessories_json: accessories } }, 201);
    }

    return await saveStock(request, db, prepare, staff, data, opening);
  } catch (failure) {
    if (/UNIQUE constraint failed: (materials\.material_code|rental_pieces\.piece_code)/.test(failure?.message ?? "")) return error("That inventory code is already in use.", 409);
    throw failure;
  }
}

async function saveStock(request, db, prepare, staff, data, opening) {
  const key = request.headers.get("Idempotency-Key");
  const { variantId = null, materialId = null, unit = "unit", reason = opening ? "Opening stock" : "", unitCostPaise = null } = data;
  const scaled = scaleQuantity(opening ? data.quantity : data.signedQty);
  if (!key || !/^[a-zA-Z0-9_-]{1,128}$/.test(key) || Boolean(variantId) === Boolean(materialId) || !text(variantId || materialId, 100) ||
      scaled == null || scaled === 0 || (opening && scaled < 0) || (variantId && (scaled % 10000 !== 0 || unit !== "unit")) ||
      !text(unit, 20) || !unit || !text(reason, 300) || (!opening && reason.trim().length < 3) ||
      (unitCostPaise !== null && (!Number.isSafeInteger(unitCostPaise) || unitCostPaise < 0))) return error("Check the stock item, quantity, unit and reason.", 400);

  const scope = opening ? "inventory.opening_stock" : "inventory.adjust";
  const fingerprint = JSON.stringify([variantId, materialId, scaled, unit, reason, unitCostPaise]);
  const existing = () => prepare("SELECT request_fingerprint,created_by,response_json FROM action_requests WHERE action_scope = ? AND idempotency_key = ?", scope, key).first();
  const replay = row => row.created_by === staff.id && row.request_fingerprint === fingerprint
    ? json({ result: JSON.parse(row.response_json), replayed: true }) : error("This save key was already used for a different request.", 409);
  const previous = await existing();
  if (previous) return replay(previous);
  if (!await prepare(`SELECT id FROM ${variantId ? "variants" : "materials"} WHERE id = ?`, variantId || materialId).first()) return error("Stock item not found.", 404);
  const id = crypto.randomUUID();
  try {
    await db.batch([
      prepare("INSERT INTO action_requests (id,action_scope,idempotency_key,request_fingerprint,result_id,created_by) VALUES (?,?,?,?,?,?)", id, scope, key, fingerprint, id, staff.id),
      prepare(`INSERT INTO stock_entries (id,variant_id,material_id,signed_qty_scaled,unit,unit_cost_paise,movement_type,reason,created_by)
        VALUES (?,?,?,?,?,?,?,?,?)`, id, variantId, materialId, scaled, unit, unitCostPaise, opening ? "opening_receipt" : "adjustment", reason, staff.id),
      prepare(`UPDATE action_requests SET response_json = json_object('id',id,'movementId',id,'newQuantity',
        COALESCE((SELECT quantity FROM retail_stock WHERE variant_id = ?), (SELECT quantity_scaled / 10000.0 FROM materials WHERE id = ?))) WHERE id = ?`, variantId, materialId, id),
    ]);
  } catch (failure) {
    const duplicate = await existing();
    if (duplicate) return replay(duplicate);
    if (/INSUFFICIENT_STOCK/.test(failure.message)) return error("This adjustment would make stock negative.", 409);
    if (/INVALID_STOCK_UNIT/.test(failure.message)) return error("Use the material's stock unit.", 400);
    throw failure;
  }
  return json({ result: JSON.parse((await existing()).response_json), replayed: false }, 201);
}
