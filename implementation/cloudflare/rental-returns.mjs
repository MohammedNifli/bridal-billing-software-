import { parseInstant } from "./billing-rental-reads.mjs";

const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message, status) => json({ error: { message } }, status);
const nowSql = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export async function rentalReturnRoute(request, db, staff) {
  const url = new URL(request.url);
  const returning = /^\/api\/rentals\/([^/]+)\/return$/.exec(url.pathname);
  const completing = /^\/api\/rentals\/pieces\/([^/]+)\/care\/complete$/.exec(url.pathname);
  if (request.method !== "POST" || (!returning && !completing)) return null;
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return error("Open Boutique OS directly before recording dress care.", 403);
  }
  const sql = (query, ...values) => db.prepare(query).bind(...values);
  return returning ? recordReturn(request, db, sql, staff, returning[1]) : completeCare(db, sql, staff, completing[1]);
}

async function recordReturn(request, db, sql, staff, id) {
  const key = request.headers.get("Idempotency-Key");
  if (!key || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) return error("A valid save request key is required.", 400);
  const body = await request.json().catch(() => null);
  const { conditionSummary, damageNotes = "", startCleaning = true, expectedReadyAt = null, photoFileIds = [] } = body ?? {};
  const ready = expectedReadyAt === null ? null : parseInstant(expectedReadyAt);
  if (typeof conditionSummary !== "string" || !conditionSummary.trim() || conditionSummary.length > 300) {
    return error("Inspect the dress and record its condition before saving.", 400);
  }
  if (typeof damageNotes !== "string" || damageNotes.length > 500 || typeof startCleaning !== "boolean" ||
      (expectedReadyAt !== null && !ready) || !Array.isArray(photoFileIds) || photoFileIds.length > 10 ||
      !photoFileIds.every(fileId => typeof fileId === "string" && /^[a-f0-9-]{36}$/i.test(fileId))) {
    return error("Check the damage notes, cleaning time and attached photos.", 400);
  }
  const photoIds = [...new Set(photoFileIds)].sort();
  const input = JSON.stringify([id, conditionSummary.trim(), damageNotes, startCleaning, ready?.toISOString() ?? null, photoIds]);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)));
  const fingerprint = [...hash].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const findAction = () => sql(`SELECT created_by, request_fingerprint, response_json FROM action_requests
    WHERE action_scope = 'rentals.return' AND idempotency_key = ?`, key).first();
  const replay = action => action.created_by === staff.id && action.request_fingerprint === fingerprint
    ? json({ result: JSON.parse(action.response_json), replayed: true })
    : error("This save key was already used for a different request.", 409);
  const previous = await findAction();
  if (previous) return replay(previous);

  const rental = await sql("SELECT * FROM rentals WHERE id = ?", id).first();
  if (!rental) return error("Booking not found.", 404);
  if (rental.status !== "picked_up") return error("Only a dress that was handed over can be returned.", 409);
  const now = new Date();
  if (startCleaning && ready && ready <= now) return error("Enter a cleaning completion time in the future.", 400);
  const readyAt = startCleaning ? (ready ?? new Date(now.getTime() + rental.cleaning_buffer_hours * 3_600_000)).toJSON() : null;
  if (startCleaning && (!readyAt || readyAt.length !== 24)) return error("The cleaning completion time is outside the supported range.", 400);
  if (photoIds.length) {
    const allowed = await sql(`SELECT COUNT(*) AS count FROM files WHERE id IN (SELECT value FROM json_each(?))
      AND mime_type IN ('image/png','image/jpeg','image/webp')
      AND (access_policy = 'staff' OR (? = 'owner' AND access_policy = 'owner_only'))`,
    JSON.stringify(photoIds), staff.role).first();
    if (allowed.count !== photoIds.length) return error("One or more inspection photos are unavailable.", 400);
  }

  const actionId = crypto.randomUUID();
  const result = { id, status: "returned", bookingNumber: rental.booking_number };
  const commands = [
    sql(`INSERT INTO action_requests (id, action_scope, idempotency_key, request_fingerprint, result_id, response_json, created_by)
      VALUES (?, 'rentals.return', ?, ?, ?, ?, ?)`, actionId, key, fingerprint, id, JSON.stringify(result), staff.id),
    sql(`INSERT INTO rental_return_inspections (id, rental_id, condition_summary, damage_notes, created_by)
      VALUES (?, ?, ?, ?, ?)`, actionId, id, conditionSummary.trim(), damageNotes, staff.id),
    ...photoIds.map(photo => sql("INSERT INTO rental_return_photos (inspection_id,file_id) VALUES (?,?)", actionId, photo)),
    sql(`UPDATE rentals SET status = 'returned', actual_return_at = ${nowSql}, updated_at = ${nowSql}, version = version + 1
      WHERE id = ?`, id),
    sql(`INSERT INTO rental_piece_events (id, piece_id, rental_id, event_type, note, created_by)
      VALUES (?, ?, ?, 'returned', ?, ?)`, crypto.randomUUID(), rental.piece_id, id, conditionSummary.trim(), staff.id),
  ];
  if (startCleaning) commands.push(
    sql(`INSERT INTO piece_care_records (id,piece_id,rental_id,care_type,expected_ready_at,notes,created_by)
      VALUES (?, ?, ?, 'cleaning', ?, 'Post-rental cleaning', ?)`, crypto.randomUUID(), rental.piece_id, id, readyAt, staff.id),
    sql(`UPDATE rental_pieces SET maintenance_state = 'cleaning', updated_at = ${nowSql}, version = version + 1 WHERE id = ?`, rental.piece_id),
    sql(`INSERT INTO rental_piece_events (id, piece_id, rental_id, event_type, note, created_by)
      VALUES (?, ?, ?, 'care_started', 'Post-rental cleaning started', ?)`, crypto.randomUUID(), rental.piece_id, id, staff.id),
  );
  try {
    await db.batch(commands);
    return json({ result, replayed: false });
  } catch (failure) {
    const duplicate = await findAction();
    if (duplicate) return replay(duplicate);
    if (/RENTAL_NOT_OUT|UNIQUE constraint failed: rental_return_inspections\.rental_id/.test(failure?.message ?? "")) {
      return error("This booking was already returned. Refresh to see its current status.", 409);
    }
    if (/UNIQUE constraint failed: piece_care_records\.piece_id/.test(failure?.message ?? "")) return error("This dress already has an active care record.", 409);
    throw failure;
  }
}

async function completeCare(db, sql, staff, pieceId) {
  const piece = await sql("SELECT id, version, maintenance_state FROM rental_pieces WHERE id = ?", pieceId).first();
  if (!piece) return error("Dress not found.", 404);
  if (!["cleaning","repair"].includes(piece.maintenance_state)) return error("This dress is not in care.", 409);
  try {
    await db.batch([
      sql(`INSERT INTO rental_piece_events (id,piece_id,event_type,note,created_by)
        VALUES (?, (SELECT id FROM rental_pieces p WHERE p.id = ? AND p.version = ?
          AND NOT EXISTS (SELECT 1 FROM rentals r WHERE r.piece_id = p.id AND r.status = 'picked_up')),
          'care_completed','Care completed after inspection',?)`, crypto.randomUUID(), pieceId, piece.version, staff.id),
      sql(`UPDATE piece_care_records SET state = 'completed', completed_at = ${nowSql}, completed_by = ?
        WHERE piece_id = ? AND state = 'in_progress'`, staff.id, pieceId),
      sql(`UPDATE rental_pieces SET maintenance_state = 'available', updated_at = ${nowSql}, version = version + 1 WHERE id = ?`, pieceId),
    ]);
    return json({ pieceId, maintenanceState: "available" });
  } catch (failure) {
    if (/NOT NULL constraint failed: rental_piece_events\.piece_id/.test(failure?.message ?? "")) {
      return error("The dress is out or its status changed. Refresh and check it before completing care.", 409);
    }
    throw failure;
  }
}
