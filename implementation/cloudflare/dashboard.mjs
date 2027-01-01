export function businessDateFormatter(timezone) {
  const options = { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" };
  const formatter = new Intl.DateTimeFormat("en-CA", options);
  return date => {
    const parts = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
}

export function firstInstantOfDay(day, businessDate) {
  const utc = Date.parse(`${day}T00:00:00Z`);
  let low = utc - 86_400_000;
  let high = utc + 86_400_000;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (businessDate(new Date(middle)) < day) low = middle + 1;
    else high = middle;
  }
  return new Date(low).toISOString();
}

export async function readDashboard(db, role, now = new Date()) {
  const settings = await db.prepare("SELECT timezone FROM business_settings WHERE id = 1").first();
  const businessDate = businessDateFormatter(settings?.timezone ?? "Asia/Kolkata");
  const today = businessDate(now);
  const addDays = days => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const start = firstInstantOfDay(today, businessDate);
  const tomorrow = firstInstantOfDay(addDays(1), businessDate);
  const weekEnd = firstInstantOfDay(addDays(7), businessDate);
  const instant = now.toISOString();
  const owner = role === "owner";

  const [dressRows, totals, taskRows, billing] = await db.batch([
    db.prepare(`WITH clock AS (SELECT ? AS now), rental_states AS (
      SELECT piece_id, MAX(status = 'picked_up') AS out,
        MAX(status = 'picked_up' AND scheduled_return_at < clock.now) AS overdue,
        MAX(status = 'reserved' AND scheduled_pickup_at <= clock.now AND blocked_until_at > clock.now) AS blocked,
        SUM(status = 'reserved' AND scheduled_pickup_at >= clock.now) AS upcoming,
        MIN(CASE WHEN status = 'reserved' AND scheduled_pickup_at >= clock.now THEN scheduled_pickup_at END) AS next_booking
      FROM rentals CROSS JOIN clock GROUP BY piece_id
    ), fee_amounts AS (
      SELECT r.piece_id, SUM(c.amount_paise) AS billed, SUM(c.cash_paid_paise) AS collected
      FROM rentals r JOIN charge_balances c ON c.rental_id = r.id
      WHERE r.actual_pickup_at IS NOT NULL AND c.charge_category IN ('rental_fee', 'credit_reversal') GROUP BY r.piece_id
    ), balances AS (
      SELECT r.piece_id, SUM(b.due_paise) AS due
      FROM rentals r JOIN source_balances b ON b.rental_id = r.id GROUP BY r.piece_id
    ), handovers AS (
      SELECT e.piece_id, COUNT(DISTINCT e.rental_id) AS count FROM rental_piece_events e
      WHERE e.event_type = 'handover' AND NOT EXISTS (
        SELECT 1 FROM rental_piece_events reversal WHERE reversal.reverses_event_id = e.id AND reversal.event_type = 'handover_reversal'
      ) GROUP BY e.piece_id
    )
    SELECT rp.id, rp.piece_code AS pieceCode, p.name AS productName, rp.maintenance_state AS maintenanceState,
      COALESCE(h.count, 0) AS timesRented, COALESCE(rs.out, 0) AS isCurrentlyOut,
      COALESCE(rs.overdue, 0) AS hasOverdueReturn,
      (rp.maintenance_state = 'available' AND p.can_rent = 1 AND p.is_active = 1 AND v.is_active = 1
        AND COALESCE(rs.out, 0) = 0 AND COALESCE(rs.blocked, 0) = 0) AS isAvailableNow,
      COALESCE(rs.upcoming, 0) AS upcomingBookingsCount, rs.next_booking AS nextBookingAt,
      COALESCE(f.billed, 0) AS rentalFeeBilledPaise, COALESCE(f.collected, 0) AS performedFeeCollectedPaise,
      COALESCE(b.due, 0) AS customerTotalDuePaise
      ${owner ? ", a.allocated_cost_paise AS acquisitionCostPaise" : ""}
    FROM rental_pieces rp JOIN variants v ON v.id = rp.variant_id JOIN products p ON p.id = v.product_id
    LEFT JOIN rental_states rs ON rs.piece_id = rp.id LEFT JOIN fee_amounts f ON f.piece_id = rp.id
    LEFT JOIN balances b ON b.piece_id = rp.id LEFT JOIN handovers h ON h.piece_id = rp.id
    ${owner ? "LEFT JOIN piece_acquisitions a ON a.piece_id = rp.id" : ""}
    ORDER BY rp.piece_code`).bind(instant),
    db.prepare(`SELECT
      COALESCE((SELECT SUM(due_paise) FROM source_balances), 0) AS customerDuePaise,
      COALESCE((SELECT SUM(CASE WHEN entry_type = 'receipt' THEN amount_paise ELSE -amount_paise END) FROM deposit_entries), 0) AS depositsHeldPaise`),
    db.prepare(`WITH tasks AS (
      SELECT r.id, r.booking_number AS reference, c.full_name AS customer, p.piece_code AS detail,
        CASE WHEN r.status = 'reserved' THEN 'Pickup' ELSE 'Return' END AS kind,
        CASE WHEN r.status = 'reserved' THEN r.scheduled_pickup_at ELSE r.scheduled_return_at END AS due_at,
        '/rentals?booking=' || r.id AS href
      FROM rentals r JOIN customers c ON c.id = r.customer_id JOIN rental_pieces p ON p.id = r.piece_id
      WHERE r.status IN ('reserved', 'picked_up')
    ), categorized AS (
      SELECT *, (due_at < ?1) AS overdue, (due_at >= ?1 AND due_at < ?2) AS today
      FROM tasks WHERE due_at < ?3
    ), ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY overdue, today ORDER BY due_at, id) AS rank FROM categorized
    )
    SELECT id, reference, customer, detail, kind, due_at, href, overdue, today
    FROM ranked WHERE rank <= 30 ORDER BY due_at, id`).bind(start, tomorrow, weekEnd),
    db.prepare(`SELECT COALESCE(SUM(amount_paise), 0) AS billedTodayPaise FROM charges
      WHERE posted_at >= ? AND posted_at < ?`).bind(start, tomorrow),
  ]);
  const dresses = dressRows.results.map(row => ({
    ...row,
    isCurrentlyOut: Boolean(row.isCurrentlyOut),
    isAvailableNow: Boolean(row.isAvailableNow),
    hasOverdueReturn: Boolean(row.hasOverdueReturn),
  }));
  return {
    summary: {
      ...totals.results[0],
      totalPieces: dresses.length,
      availableNow: dresses.filter(dress => dress.isAvailableNow).length,
      currentlyOut: dresses.filter(dress => dress.isCurrentlyOut).length,
      overdueReturns: dresses.filter(dress => dress.hasOverdueReturn).length,
      upcomingPickups: dresses.reduce((sum, dress) => sum + dress.upcomingBookingsCount, 0),
    },
    dresses,
    attention: dresses.filter(dress => dress.hasOverdueReturn || dress.customerTotalDuePaise > 0 ||
      ["cleaning", "repair"].includes(dress.maintenanceState)),
    workerHealth: null,
    activity: {
      ...billing.results[0],
      tasks: taskRows.results.map(row => ({ ...row, overdue: Boolean(row.overdue), today: Boolean(row.today) })),
    },
  };
}
