import { issueStaffPassword } from "./staff-auth.mjs";

const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message, status) => json({ error: { message } }, status);
const roles = new Set(["owner", "counter", "tailor"]);
const taxModes = new Set(["unconfigured", "none", "exclusive", "inclusive"]);
const bounded = (value, limit, required = false) => typeof value === "string" && value.length <= limit && (!required || value.trim().length > 0);
const integer = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
const boolean = value => typeof value === "boolean";
const editable = {
  business_name: value => bounded(value, 200, true),
  address: value => bounded(value, 500),
  phone: value => bounded(value, 40),
  email: value => bounded(value, 200),
  tax_registration_number: value => value === null || bounded(value, 60),
  tax_mode: value => taxModes.has(value),
  default_tax_rate_bps: value => integer(value, 10000),
  rental_cleaning_buffer_hours: value => integer(value, 168),
  max_counter_discount_bps: value => integer(value, 10000),
  sample_mode: boolean,
  allow_counter_credit_sales: boolean,
};
const settingsResponse = row => ({
  settings: row ? { ...row, sample_mode: Boolean(row.sample_mode), allow_counter_credit_sales: Boolean(row.allow_counter_credit_sales) } : null,
  hostedSettings: true,
});
const publicStaffFields = "id, email, full_name, role, is_active, created_at";

export async function settingsRoute(request, db, staff) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const sql = (query, ...values) => db.prepare(query).bind(...values);
  const business = path === "/api/settings";
  const accounts = path === "/api/settings/staff";
  const audit = path === "/api/audit";
  if (!business && !accounts && !audit) return null;

  if (business && request.method === "GET") {
    const row = await sql(`SELECT business_name,address,phone,email,timezone,currency,tax_registration_number,
      tax_mode,default_tax_rate_bps,sample_mode,rental_cleaning_buffer_hours,
      max_counter_discount_bps,allow_counter_credit_sales,version FROM business_settings WHERE id = 1`).first();
    return json(settingsResponse(row));
  }
  if (staff.role !== "owner") return error("Owner permission required.", 403);
  if (request.method === "GET" && audit) return json(await readHistory(db));
  if (request.method === "GET" && accounts) {
    const { results } = await sql(`SELECT ${publicStaffFields} FROM staff ORDER BY created_at, email`).all();
    return json({ staff: results.map(row => ({ ...row, is_active: Boolean(row.is_active) })) });
  }

  if (!(business && request.method === "PATCH") && !(accounts && request.method === "POST")) return null;
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return error("Open Boutique OS directly before saving settings.", 403);
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return error("Check the settings fields.", 400);
  return business ? updateBusiness(db, sql, staff, body) : createStaff(db, sql, staff, body);
}

function historyEntry(sql, actor, action, table, source, changes) {
  return sql(`INSERT INTO settings_audit (id, actor_id, action, source_table, source_id, changes_json)
    VALUES (?, ?, ?, ?, ?, ?)`, crypto.randomUUID(), actor, action, table, source, JSON.stringify(changes));
}

async function updateBusiness(db, sql, staff, body) {
  const fields = Object.entries(body);
  if (!fields.length) return error("Enter at least one setting to update.", 400);
  for (const [field, value] of fields) {
    if (!Object.hasOwn(editable, field) || !editable[field](value)) return error(`Check the setting for ${field.replaceAll("_", " ")}.`, 400);
  }
  if (body.sample_mode === false) return error("Hosted checkout currently requires sample documents.", 400);
  const current = await sql("SELECT * FROM business_settings WHERE id = 1").first();
  if (!current) return error("Business settings have not been initialized.", 404);
  const changed = fields.filter(([field, value]) => (typeof value === "boolean" ? Number(value) : value) !== current[field]);
  if (!changed.length) return json(settingsResponse(current));
  const columns = changed.map(([field]) => `${field} = ?`).join(", ");
  const values = changed.map(([, value]) => typeof value === "boolean" ? Number(value) : value);
  const [, saved] = await db.batch([
    sql(`INSERT INTO settings_audit (id,actor_id,action,source_table,source_id,changes_json)
      SELECT ?,?,'update_settings','business_settings','1',? FROM business_settings WHERE id = 1 AND version = ?`,
    crypto.randomUUID(), staff.id, JSON.stringify(Object.fromEntries(changed)), current.version),
    sql(`UPDATE business_settings SET ${columns}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
      updated_by = ?, version = version + 1 WHERE id = 1 AND version = ? RETURNING *`, ...values, staff.id, current.version),
  ]);
  if (!saved.results.length) return error("Another staff member saved settings. Reload before trying again.", 409);
  return json(settingsResponse(saved.results[0]));
}

async function createStaff(db, sql, owner, body) {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
  if (!bounded(email, 254, true) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !bounded(fullName, 120, true) || !roles.has(body.role)) return error("Enter a staff name, valid email and role.", 400);
  if (body.password !== undefined) return error("Hosted staff accounts use a generated password.", 400);
  if (await sql("SELECT id FROM staff WHERE lower(email) = ?", email).first()) return error("That email already has a staff account.", 409);
  const id = crypto.randomUUID();
  const { password, passwordHash } = await issueStaffPassword();
  try {
    const [saved] = await db.batch([
      sql(`INSERT INTO staff (id,email,full_name,role,password_hash) VALUES (?,?,?,?,?) RETURNING ${publicStaffFields}`,
      id, email, fullName, body.role, passwordHash),
      historyEntry(sql, owner.id, "create_staff", "staff", id, { email, role: body.role }),
    ]);
    return json({ staff: { ...saved.results[0], is_active: true }, generatedPassword: password }, 201);
  } catch (failure) {
    if (/UNIQUE constraint failed: staff\.email/.test(failure?.message ?? "")) return error("That email already has a staff account.", 409);
    throw failure;
  }
}

async function readHistory(db) {
  const limit = 150;
  const sources = [
    `SELECT id,actor_id,action,source_table,source_id,source_id AS source_reference,changes_json,occurred_at FROM settings_audit`,
    `SELECT c.id,c.actor_id,c.action,'customers' AS source_table,c.customer_id AS source_id,
      u.full_name AS source_reference,'{}' AS changes_json,c.occurred_at
      FROM customer_changes c JOIN customers u ON u.id=c.customer_id`,
    `SELECT c.id,c.actor_id,c.action,CASE WHEN v.id IS NULL THEN 'products' ELSE 'variants' END AS source_table,
      c.record_id AS source_id,COALESCE(p.style_code,v.sku,c.record_id) AS source_reference,'{}' AS changes_json,c.occurred_at
      FROM catalogue_changes c LEFT JOIN products p ON p.id=c.record_id LEFT JOIN variants v ON v.id=c.record_id`,
    `SELECT a.action_id AS id,a.actor_id,a.action,CASE WHEN s.id IS NULL THEN 'rentals' ELSE 'sales' END AS source_table,
      a.source_id,COALESCE(r.booking_number,d.document_number,a.source_id) AS source_reference,'{}' AS changes_json,a.occurred_at
      FROM checkout_audit a LEFT JOIN sales s ON s.id=a.source_id LEFT JOIN rentals r ON r.id=a.source_id
      LEFT JOIN documents d ON d.id=s.document_id`,
    `SELECT e.id,e.created_by AS actor_id,e.event_type AS action,'rental_pieces' AS source_table,e.piece_id AS source_id,
      COALESCE(r.booking_number,p.piece_code) AS source_reference,json_object('note',e.note) AS changes_json,e.occurred_at
      FROM rental_piece_events e JOIN rental_pieces p ON p.id=e.piece_id LEFT JOIN rentals r ON r.id=e.rental_id`,
    `SELECT e.id,e.created_by AS actor_id,e.movement_type AS action,'stock_entries' AS source_table,e.id AS source_id,
      COALESCE(v.sku,m.material_code) AS source_reference,json_object('reason',e.reason) AS changes_json,e.occurred_at
      FROM stock_entries e LEFT JOIN variants v ON v.id=e.variant_id LEFT JOIN materials m ON m.id=e.material_id`,
    `SELECT h.id,h.created_by AS actor_id,'custom_order_update' AS action,'custom_orders' AS source_table,
      h.custom_order_id AS source_id,o.order_number AS source_reference,json_object('stage',h.stage,'note',h.note) AS changes_json,h.occurred_at
      FROM custom_order_history h JOIN custom_orders o ON o.id=h.custom_order_id`,
  ];
  // Keep the reads in one snapshot without exceeding D1's compound SELECT limit.
  const batches = await db.batch(sources.map(query => db.prepare(`SELECT e.*, s.full_name AS actor_name
    FROM (${query} ORDER BY 8 DESC, 1 LIMIT ?) e
    LEFT JOIN staff s ON s.id=e.actor_id`).bind(limit)));
  const events = batches.flatMap(batch => batch.results);
  events.sort((left, right) => right.occurred_at.localeCompare(left.occurred_at) || left.id.localeCompare(right.id));
  return { events: events.slice(0, limit).map(row => ({ ...row, changes_json: JSON.parse(row.changes_json) })) };
}
