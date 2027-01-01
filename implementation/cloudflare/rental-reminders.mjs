import { businessDateFormatter, firstInstantOfDay } from "./dashboard.mjs";
import { parseInstant } from "./billing-rental-reads.mjs";

const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message, status) => json({ error: { message } }, status);
const filters = new Set(["all", "active", "unread", "overdue", "resolved", "today", "upcoming"]);
const eligible = `c.is_enabled = 1 AND EXISTS (SELECT 1 FROM json_each(c.recipient_roles) WHERE value = ?1)
  AND c.due_at <= strftime('%Y-%m-%dT%H:%M:%fZ', ?3, '+' || c.lead_time_minutes || ' minutes')`;
const matching = `FROM rental_reminder_candidates c LEFT JOIN rental_reminder_preferences pref
  ON pref.notification_id=c.id AND pref.staff_id=?2 WHERE ${eligible}`;
const notSnoozed = "(pref.snoozed_until IS NULL OR pref.snoozed_until <= ?3)";
const ruleFields = "id,id AS event_type,lead_time_minutes,recipient_roles,is_enabled,updated_at";
const formatRule = row => ({ ...row, is_enabled: Boolean(row.is_enabled), recipient_roles: JSON.parse(row.recipient_roles) });

export async function rentalReminderRoute(request, db, staff, clock = new Date()) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const sql = (query, ...values) => db.prepare(query).bind(...values);
  const now = clock.toISOString();
  if (request.method === "GET" && path === "/api/notifications") {
    const filter = url.searchParams.get("filter") ?? "active";
    if (!filters.has(filter)) return error("Choose a valid reminders filter.", 400);
    if (staff.role === "tailor") return json({ notifications: [], unreadCount: 0 });
    const selection = {
      all: "1",
      active: `c.resolved = 0 AND ${notSnoozed}`,
      unread: `c.resolved = 0 AND pref.read_at IS NULL AND ${notSnoozed}`,
      overdue: "c.resolved = 0 AND c.due_at < ?3",
      resolved: "c.resolved = 1",
      today: `c.resolved = 0 AND c.due_at >= ?4 AND c.due_at < ?5 AND ${notSnoozed}`,
      upcoming: `c.resolved = 0 AND c.due_at >= ?3 AND ${notSnoozed}`,
    };
    const params = [staff.role, staff.id, now];
    if (filter === "today") {
      const settings = await sql("SELECT timezone FROM business_settings WHERE id = 1").first();
      const businessDate = businessDateFormatter(settings?.timezone ?? "Asia/Kolkata");
      const date = businessDate(clock);
      const tomorrow = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      params.push(firstInstantOfDay(date, businessDate), firstInstantOfDay(tomorrow, businessDate));
    }
    const [list, count] = await db.batch([
      sql(`SELECT c.id,c.event_type,'rentals' AS source_table,c.source_id,c.source_link,c.summary_text,c.due_at,
        c.created_at, pref.read_at,pref.snoozed_until, CASE WHEN c.resolved = 1 THEN 'resolved' ELSE 'active' END AS state,
        CASE WHEN c.resolved = 0 AND c.due_at < ?3 THEN 'urgent' ELSE 'info' END AS severity
        ${matching} AND (${selection[filter]}) ORDER BY c.resolved,c.due_at,c.id LIMIT 100`, ...params),
      sql(`SELECT COUNT(*) AS count ${matching} AND c.resolved = 0 AND pref.read_at IS NULL AND ${notSnoozed}`, ...params.slice(0, 3)),
    ]);
    return json({ notifications: list.results, unreadCount: count.results[0].count });
  }
  if (request.method === "GET" && path === "/api/notifications/health") {
    await sql("SELECT id FROM rental_reminder_rules LIMIT 1").first();
    return json({ healthy: true, mode: "live_rentals" });
  }
  if (request.method === "GET" && path === "/api/notifications/rules") {
    if (staff.role !== "owner") return error("Owner permission required.", 403);
    const { results } = await sql(`SELECT ${ruleFields} FROM rental_reminder_rules ORDER BY id`).all();
    return json({ rules: results.map(formatRule) });
  }
  const rule = /^\/api\/notifications\/rules\/(rental_pickup|rental_return)$/.exec(path);
  const interaction = /^\/api\/notifications\/([^/]+)\/(read|snooze)$/.exec(path);
  if (!(rule && request.method === "PATCH") && !(interaction && request.method === "POST")) return null;
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return error("Open Boutique OS directly before changing reminders.", 403);
  }
  if (rule) {
    if (staff.role !== "owner") return error("Owner permission required.", 403);
    const body = await request.json().catch(() => null);
    if (!Number.isInteger(body?.leadTimeMinutes) || body.leadTimeMinutes < 0 || body.leadTimeMinutes > 43200 ||
        typeof body.isEnabled !== "boolean" || !Array.isArray(body.recipientRoles) || !body.recipientRoles.length ||
        body.recipientRoles.length > 2 || !body.recipientRoles.every(role => ["owner","counter"].includes(role))) {
      return error("Check the lead time and choose at least one recipient role.", 400);
    }
    const recipientRoles = [...new Set(body.recipientRoles)];
    const [saved] = await db.batch([
      sql(`UPDATE rental_reminder_rules SET lead_time_minutes=?,recipient_roles=?,is_enabled=?,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? RETURNING ${ruleFields}`,
      body.leadTimeMinutes, JSON.stringify(recipientRoles), Number(body.isEnabled), rule[1]),
      sql(`INSERT INTO settings_audit(id,actor_id,action,source_table,source_id,changes_json)
        VALUES (?,?,'update_settings','rental_reminder_rules',?,?)`, crypto.randomUUID(), staff.id, rule[1],
      JSON.stringify({ leadTimeMinutes: body.leadTimeMinutes, isEnabled: body.isEnabled, recipientRoles })),
    ]);
    return json({ rule: formatRule(saved.results[0]) });
  }
  const [, id, action] = interaction;
  const accessible = await sql(`SELECT c.resolved ${matching} AND c.id = ?4`, staff.role, staff.id, now, id).first();
  if (!accessible) return error("This reminder is unavailable.", 404);
  if (action === "read") {
    await sql(`INSERT INTO rental_reminder_preferences (notification_id,staff_id,read_at) VALUES (?,?,?)
      ON CONFLICT(notification_id,staff_id) DO UPDATE SET read_at=COALESCE(read_at,excluded.read_at)`, id, staff.id, now).run();
    return json({ ok: true });
  }
  if (accessible.resolved) return error("This reminder has already been resolved.", 409);
  const body = await request.json().catch(() => null);
  const snooze = parseInstant(body?.snoozedUntil);
  if (!snooze || snooze <= clock || snooze.getTime() - clock.getTime() > 7 * 86_400_000) {
    return error("Choose a snooze time within the next seven days.", 400);
  }
  await sql(`INSERT INTO rental_reminder_preferences (notification_id,staff_id,snoozed_until) VALUES (?,?,?)
    ON CONFLICT(notification_id,staff_id) DO UPDATE SET snoozed_until=excluded.snoozed_until`, id, staff.id, snooze.toISOString()).run();
  return json({ ok: true });
}
