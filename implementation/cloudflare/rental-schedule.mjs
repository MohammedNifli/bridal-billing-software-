import { parseInstant } from "./billing-rental-reads.mjs";

const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message, status) => json({ error: { message } }, status);

export async function rescheduleRental(request, db, staff, id) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return error("Open Boutique OS directly before changing a booking.", 403);
  }
  const body = await request.json().catch(() => null);
  const pickup = parseInstant(body?.scheduledPickupAt);
  const due = parseInstant(body?.scheduledReturnAt);
  const reason = body?.reason ?? "Rescheduled by staff";
  if (!pickup || !due || due <= pickup) return error("Enter valid dates with return after pickup.", 400);
  if (typeof reason !== "string" || reason.length > 400) return error("Keep the reason within 400 characters.", 400);

  const sql = (query, ...values) => db.prepare(query).bind(...values);
  const rental = await sql("SELECT * FROM rentals WHERE id = ?", id).first();
  if (!rental) return error("Booking not found.", 404);
  if (!["reserved", "picked_up"].includes(rental.status)) return error("Only an active booking can be rescheduled.", 409);
  const pickupAt = pickup.toISOString();
  const returnAt = due.toISOString();
  if (rental.status === "picked_up" && pickupAt !== rental.scheduled_pickup_at) {
    return error("Keep the original pickup date when extending a dress that is out.", 400);
  }
  if (pickupAt === rental.scheduled_pickup_at && returnAt === rental.scheduled_return_at) return json({ rental });
  const blockedUntil = new Date(due.getTime() + rental.cleaning_buffer_hours * 3_600_000).toJSON();
  if (!blockedUntil || blockedUntil.length !== 24) return error("Return date is outside the supported range.", 400);

  try {
    const [, updated] = await db.batch([
      // The required piece ID prevents a stale write, even if another request changed
      // the booking between the read and this atomic batch.
      sql(`INSERT INTO rental_piece_events (id, piece_id, rental_id, event_type, note, created_by)
        VALUES (?, (SELECT piece_id FROM rentals WHERE id = ? AND version = ?), ?, 'rescheduled', ?, ?)`,
      crypto.randomUUID(), id, rental.version, id, reason, staff.id),
      sql(`UPDATE rentals SET scheduled_pickup_at = ?, scheduled_return_at = ?, blocked_until_at = ?,
        schedule_revision = schedule_revision + 1, version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? RETURNING *`, pickupAt, returnAt, blockedUntil, id),
    ]);
    return json({ rental: updated.results[0] });
  } catch (failure) {
    if (/RENTAL_OVERLAP/.test(failure?.message ?? "")) return error("These dates conflict with another booking or its cleaning buffer.", 409);
    if (/NOT NULL constraint failed: rental_piece_events\.piece_id/.test(failure?.message ?? "")) {
      return error("Another staff member changed this booking. Refresh it before trying again.", 409);
    }
    throw failure;
  }
}
