export async function listSales(db) {
  const { results } = await db.prepare(`
    SELECT s.*, cu.full_name AS customer_name, d.document_number,
           COALESCE(sb.charged_paise, 0) AS charged_paise,
           COALESCE(sb.cash_paid_paise, 0) AS paid_paise
    FROM sales s
    JOIN customers cu ON cu.id = s.customer_id
    LEFT JOIN documents d ON d.id = s.document_id
    LEFT JOIN (
      SELECT sale_id, SUM(amount_paise) AS charged_paise, SUM(cash_paid_paise) AS cash_paid_paise
      FROM charge_balances WHERE sale_id IS NOT NULL GROUP BY sale_id
    ) sb ON sb.sale_id = s.id
    ORDER BY s.created_at DESC LIMIT 100
  `).all();
  return { sales: results };
}

export async function listRentals(db, status) {
  const { results } = await db.prepare(`
    WITH fees AS (
      SELECT rental_id,
        SUM(CASE WHEN charge_category IN ('rental_fee', 'credit_reversal') THEN amount_paise ELSE 0 END) AS net_fee_paise,
        SUM(CASE WHEN charge_category IN ('rental_extra_damage', 'rental_extra_late') THEN amount_paise ELSE 0 END) AS extra_charges_paise
      FROM charges WHERE rental_id IS NOT NULL GROUP BY rental_id
    ), deposits AS (
      SELECT rental_id, SUM(CASE WHEN entry_type = 'receipt' THEN amount_paise ELSE -amount_paise END) AS held
      FROM deposit_entries GROUP BY rental_id
    )
    SELECT r.*, cu.full_name AS customer_name, cu.phone_raw AS customer_phone,
           rp.piece_code, rp.maintenance_state, p.name AS product_name,
           COALESCE(f.net_fee_paise, 0) AS net_fee_paise,
           COALESCE(f.extra_charges_paise, 0) AS extra_charges_paise,
           COALESCE(sb.settled_paise, 0) AS total_paid_paise,
           COALESCE(sb.due_paise, 0) AS customer_due_paise,
           COALESCE(dep.held, 0) AS deposit_held_paise
    FROM rentals r
    JOIN customers cu ON cu.id = r.customer_id
    JOIN rental_pieces rp ON rp.id = r.piece_id
    JOIN variants v ON v.id = rp.variant_id
    JOIN products p ON p.id = v.product_id
    LEFT JOIN fees f ON f.rental_id = r.id
    LEFT JOIN source_balances sb ON sb.rental_id = r.id
    LEFT JOIN deposits dep ON dep.rental_id = r.id
    WHERE (r.status = ? OR ? = '')
    ORDER BY r.scheduled_pickup_at DESC LIMIT 200
  `).bind(status, status).all();
  return { rentals: results };
}

export async function rentalAvailability(db, params) {
  const pieceId = params.get("pieceId");
  const pickup = parseInstant(params.get("pickup"));
  const due = parseInstant(params.get("return"));
  if (!pieceId || !pickup || !due) return [400, { error: { message: "Choose a dress and supply pickup and return timestamps." } }];
  if (due <= pickup) return [400, { error: { message: "Return must be after pickup." } }];

  const piece = await db.prepare(`
    SELECT maintenance_state, COALESCE((SELECT rental_cleaning_buffer_hours FROM business_settings WHERE id = 1), 24) AS buffer
    FROM rental_pieces WHERE id = ?
  `).bind(pieceId).first();
  if (!piece) return [404, { error: { message: "Rental piece not found" } }];

  const blockedUntilAt = new Date(due.getTime() + piece.buffer * 3_600_000).toISOString();
  if (blockedUntilAt.startsWith("+")) return [400, { error: { message: "Return date is outside the supported range." } }];
  const { results: conflicts } = await db.prepare(`
    SELECT id, booking_number, status, scheduled_pickup_at, scheduled_return_at, blocked_until_at
    FROM rentals WHERE piece_id = ? AND status IN ('reserved', 'picked_up')
      AND blocked_until_at > ? AND scheduled_pickup_at < ?
    ORDER BY scheduled_pickup_at
  `).bind(pieceId, pickup.toISOString(), blockedUntilAt).all();
  return [200, {
    available: conflicts.length === 0 && piece.maintenance_state !== "retired",
    maintenanceState: piece.maintenance_state,
    cleaningBufferHours: piece.buffer,
    blockedUntilAt,
    conflicts,
  }];
}

export function parseInstant(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value.slice(0, 10)) return null;
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime()) || instant.toISOString().length !== 24) return null;
  return instant;
}
