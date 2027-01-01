import { parseInstant } from "./billing-rental-reads.mjs";
import { CheckoutError, price } from "./sample-checkout.mjs";
import { saveCustomOrderAction } from "./custom-order-actions.mjs";

const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message, status) => json({ error: { message } }, status);
const uuid = () => crypto.randomUUID();
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const transitions = {
  confirmed: ["cutting"], cutting: ["stitching"], stitching: ["trial"],
  trial: ["alteration", "ready"], alteration: ["trial", "ready"], ready: ["alteration"],
  delivered: [], cancelled: [],
};
const paymentMethods = ["cash", "upi", "bank_other"];
const validAmount = value => Number.isSafeInteger(value) && value >= 0;
const validText = (value, limit) => typeof value === "string" && value.length <= limit;

export async function customOrderRoute(request, db, staff) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const sql = (query, ...values) => db.prepare(query).bind(...values);
  const tailor = staff.role === "tailor";
  if (path === "/api/custom-orders" && request.method === "GET") {
    const { results } = await sql(`
      SELECT o.id,o.order_number,o.customer_id,c.full_name AS customer_name,o.stage,o.design_notes,
        o.trial_due_at,o.delivery_due_at,o.delivered_at,o.assigned_tailor_id,s.full_name AS tailor_name,o.reference_file_id,
        (SELECT json_group_array(json_object('stage',h.stage,'note',h.note,'at',h.occurred_at))
          FROM (SELECT * FROM custom_order_history WHERE custom_order_id=o.id ORDER BY occurred_at,id) h) AS history,
        (SELECT json_group_array(json_object('field_name',m.field_name,'value_decimal',m.value_decimal,'unit',m.unit))
          FROM custom_order_measurements m WHERE m.custom_order_id=o.id) AS measurements,
        (SELECT json_group_array(json_object('name',m.name,'quantity',-e.signed_qty_scaled/10000.0,'unit',e.unit))
          FROM custom_order_material_issues i JOIN stock_entries e ON e.id=i.id JOIN materials m ON m.id=e.material_id
          WHERE i.custom_order_id=o.id) AS materials_used
        ${tailor ? "" : `, o.estimate_paise,o.final_price_paise,o.payment_due_at,
          COALESCE(b.charged_paise,0) AS charged_paise,COALESCE(b.settled_paise,0) AS paid_paise`}
      FROM custom_orders o JOIN customers c ON c.id=o.customer_id LEFT JOIN staff s ON s.id=o.assigned_tailor_id
      ${tailor ? "WHERE o.assigned_tailor_id=?" : "LEFT JOIN source_balances b ON b.custom_order_id=o.id"}
      ORDER BY o.delivery_due_at NULLS LAST,o.created_at DESC,o.id`, ...(tailor ? [staff.id] : [])).all();
    return json({
      orders: results.map(row => ({ ...row, history: JSON.parse(row.history), measurements: JSON.parse(row.measurements),
        materials_used: JSON.parse(row.materials_used) })),
    });
  }
  if (path === "/api/custom-orders/tailors" && request.method === "GET") {
    if (tailor) return error("Staff permission required.", 403);
    const { results } = await sql("SELECT id,full_name FROM staff WHERE role='tailor' AND is_active=1 ORDER BY full_name").all();
    return json({ tailors: results });
  }
  const action = /^\/api\/custom-orders\/([^/]+)\/(stage|schedule|materials|deliver|price|cancel)$/.exec(path);
  const creating = path === "/api/custom-orders" && request.method === "POST";
  const stage = action?.[2] === "stage" && request.method === "POST";
  const schedule = action?.[2] === "schedule" && request.method === "PATCH";
  const actionName = action?.[2];
  const completion = ["materials","deliver","cancel"].includes(actionName) && request.method === "POST" ||
    actionName === "price" && request.method === "PATCH";
  if (!creating && !stage && !schedule && !completion) return null;
  if (tailor && !stage) return error("Staff permission required.", 403);
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return error("Open Boutique OS directly before saving a custom order.", 403);
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return error("Check the custom order details.", 400);
  try {
    if (completion) {
      const outcome = await saveCustomOrderAction(request, db, sql, staff, action[1], actionName, body);
      return json(outcome, actionName === "materials" && !outcome.replayed ? 201 : 200);
    }
    return creating ? await createOrder(request, db, sql, staff, body)
      : await changeOrder(db, sql, staff, action[1], body, stage);
  } catch (failure) {
    if (failure instanceof CheckoutError) return error(failure.message, failure.status);
    throw failure;
  }
}

async function validateSchedule(sql, body) {
  const dates = [body.trialDueAt, body.deliveryDueAt, body.paymentDueAt].map(value => value == null ? null : parseInstant(value)?.toISOString());
  if (dates.includes(undefined) || dates[0] && dates[1] && dates[0] > dates[1]) {
    throw new CheckoutError("Enter valid dates with trial on or before delivery.");
  }
  const tailor = body.assignedTailorId ?? null;
  if (tailor !== null && (!validText(tailor, 100) || !await sql("SELECT id FROM staff WHERE id=? AND role='tailor' AND is_active=1", tailor).first())) {
    throw new CheckoutError("Choose an active tailor.");
  }
  return { trial: dates[0], delivery: dates[1], payment: dates[2], tailor };
}

async function createOrder(request, db, sql, staff, body) {
  const key = request.headers.get("Idempotency-Key");
  if (!key || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) return error("A valid save request key is required.", 400);
  const { customerId, designNotes = "", estimatePaise, advancePaise = 0, paymentMethod = "cash",
    paymentReference = "", referenceFileId = null, measurements = [] } = body;
  if (!validText(customerId, 100) || !customerId || !validText(designNotes, 1500) ||
      !validAmount(estimatePaise) || !validAmount(advancePaise) || !paymentMethods.includes(paymentMethod) ||
      !validText(paymentReference, 120) || (referenceFileId !== null && !validText(referenceFileId, 100)) ||
      !Array.isArray(measurements) || measurements.length > 50 ||
      measurements.some(m => !validText(m?.fieldName, 60) || !m.fieldName.trim() || !Number.isFinite(m.value) ||
        m.value < 0 || !["cm", "inch"].includes(m.unit ?? "inch"))) return error("Check the customer, amounts and measurements.", 400);
  const fields = measurements.map(m => ({ name: m.fieldName.trim(), value: m.value, unit: m.unit ?? "inch" }));
  if (new Set(fields.map(m => m.name)).size !== fields.length) return error("Enter each measurement once.", 400);
  const input = JSON.stringify([customerId, designNotes, estimatePaise, advancePaise, paymentMethod, paymentReference,
    referenceFileId, fields, body.trialDueAt ?? null, body.deliveryDueAt ?? null, body.paymentDueAt ?? null, body.assignedTailorId ?? null]);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)));
  const fingerprint = [...hash].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const previous = () => sql("SELECT * FROM action_requests WHERE action_scope='custom_orders.create' AND idempotency_key=?", key).first();
  const replay = row => row.created_by === staff.id && row.request_fingerprint === fingerprint
    ? json({ result: JSON.parse(row.response_json), replayed: true })
    : error("This save key was already used. Refresh before trying again.", 409);
  const saved = await previous();
  if (saved) return replay(saved);
  const dates = await validateSchedule(sql, body);
  const [settings, customer] = await Promise.all([
    sql("SELECT * FROM business_settings WHERE id=1").first(),
    sql("SELECT full_name,phone_raw,address FROM customers WHERE id=?", customerId).first(),
  ]);
  if (!settings?.sample_mode) return error("Hosted orders currently require sample mode.", 409);
  if (!customer) return error("Customer not found.", 404);
  if (referenceFileId && !await sql("SELECT id FROM files WHERE id=? AND access_policy<>'owner_only'", referenceFileId).first()) {
    return error("Choose an accessible design reference.", 400);
  }
  const priced = price(estimatePaise, settings);
  if (advancePaise > priced.total) return error("Advance exceeds the bill total.", 400);

  const id = uuid();
  const actionId = uuid();
  const documentId = uuid();
  const baseId = uuid();
  const taxId = uuid();
  const next = sequence => sql(`INSERT INTO document_sequences VALUES (?,1)
    ON CONFLICT(sequence_key) DO UPDATE SET last_value=last_value+1`, sequence);
  const number = "(SELECT sequence_key || '-' || printf('%04d',last_value) FROM document_sequences WHERE sequence_key=?)";
  const year = new Date().getUTCFullYear();
  const orderSeq = `CO-${year}`;
  const receiptSeq = `CST-${year}`;
  const charge = (chargeId, category, amount, description) => sql(`INSERT INTO charges
    (id,customer_id,custom_order_id,charge_category,amount_paise,description,created_by) VALUES (?,?,?,?,?,?,?)`,
  chargeId, customerId, id, category, amount, description, staff.id);
  const commands = [
    sql(`INSERT INTO action_requests (id,action_scope,idempotency_key,request_fingerprint,result_id,created_by)
      VALUES (?,'custom_orders.create',?,?,?,?)`, actionId,key,fingerprint,id,staff.id),
    next(orderSeq), next(receiptSeq),
    sql(`INSERT INTO custom_orders (id,order_number,customer_id,reference_file_id,design_notes,stage,
      estimate_paise,final_price_paise,tax_paise,assigned_tailor_id,trial_due_at,delivery_due_at,payment_due_at,created_by)
      VALUES (?,${number},?,?,?,'confirmed',?,?,?,?,?,?,?,?)`, id,orderSeq,customerId,referenceFileId,designNotes,
    estimatePaise,priced.total,priced.tax,dates.tailor,dates.trial,dates.delivery,dates.payment ?? dates.delivery,staff.id),
    sql(`INSERT INTO custom_order_measurements (custom_order_id,field_name,value_decimal,unit)
      SELECT ?,json_extract(value,'$.name'),json_extract(value,'$.value'),json_extract(value,'$.unit') FROM json_each(?)`,
    id, JSON.stringify(fields)),
    sql("INSERT INTO custom_order_history (id,custom_order_id,stage,note,created_by) VALUES (?,?,'confirmed','Order created',?)", uuid(),id,staff.id),
    charge(baseId,"custom_order",priced.base,"Custom tailoring"),
  ];
  if (priced.tax) commands.push(charge(taxId,"tax",priced.tax,"Configured tailoring tax"));
  if (advancePaise) {
    const paymentId = uuid();
    commands.push(sql(`INSERT INTO customer_payments (id,customer_id,direction,method,reference_text,amount_paise,action_request_id,created_by)
      VALUES (?,?,'receipt',?,?,?,?,?)`, paymentId,customerId,paymentMethod,paymentReference,advancePaise,actionId,staff.id));
    const allocate = (chargeId, amount) => sql(`INSERT INTO payment_allocations (id,customer_payment_id,charge_id,amount_paise,created_by)
      VALUES (?,?,?,?,?)`, uuid(),paymentId,chargeId,amount,staff.id);
    const basePaid = Math.min(advancePaise, priced.base);
    if (basePaid) commands.push(allocate(baseId,basePaid));
    if (advancePaise > basePaid) commands.push(allocate(taxId,advancePaise-basePaid));
  }
  const { business_name, address, phone, email, tax_registration_number, currency, timezone, tax_mode } = settings;
  commands.push(
    sql(`INSERT INTO documents (id,document_number,document_type,customer_id,source_id,business_snapshot,line_snapshot,totals_snapshot,created_by)
      VALUES (?,${number},'custom_order_receipt',?,?,?,json_array(json_object('description','Custom tailoring ' || ${number},'estimatePaise',?)),?,?)`,
    documentId,receiptSeq,customerId,id,JSON.stringify({ business_name,address,phone,email,tax_registration_number,currency,timezone,tax_mode,sample_mode:true,customer }),
    orderSeq,estimatePaise,JSON.stringify({ estimatePaise,advancePaise,duePaise:priced.total-advancePaise,totalPaise:priced.total,taxPaise:priced.tax }),staff.id),
    sql(`UPDATE action_requests SET response_json=json_object('id',?,'orderNumber',${number},'documentId',?,'documentNumber',${number}) WHERE id=?`,
    id,orderSeq,documentId,receiptSeq,actionId),
  );
  try {
    await db.batch(commands);
  } catch (failure) {
    const duplicate = await previous();
    if (duplicate) return replay(duplicate);
    throw failure;
  }
  return json({ result: JSON.parse((await previous()).response_json), replayed: false }, 201);
}

async function changeOrder(db, sql, staff, id, body, isStage) {
  const order = await sql("SELECT * FROM custom_orders WHERE id=?", id).first();
  if (!order || staff.role === "tailor" && order.assigned_tailor_id !== staff.id) return error("Custom order not found.", 404);
  let note;
  let nextStage = order.stage;
  let update;
  if (isStage) {
    nextStage = body.toStage;
    if (!transitions[order.stage].includes(nextStage)) return error("Choose an available next stage.", 409);
    if (staff.role === "tailor" && nextStage === "ready") return error("Ask counter staff to mark the order ready.", 403);
    note = body.note ?? "";
    if (!validText(note, 500)) return error("Use up to 500 characters for the work note.", 400);
    update = sql(`UPDATE custom_orders SET stage=?,updated_at=${now},version=version+1 WHERE id=? AND version=? RETURNING id,order_number,stage`,
    nextStage,id,order.version);
  } else {
    if (["delivered", "cancelled"].includes(order.stage)) return error("This order is closed.", 409);
    const dates = await validateSchedule(sql, body);
    if (dates.trial === order.trial_due_at && dates.delivery === order.delivery_due_at && dates.tailor === order.assigned_tailor_id) {
      return json({ order: { id, order_number: order.order_number, stage: order.stage } });
    }
    note = "Trial date, delivery date or tailor updated";
    update = sql(`UPDATE custom_orders SET trial_due_at=?,delivery_due_at=?,assigned_tailor_id=?,
      schedule_revision=schedule_revision+1,updated_at=${now},version=version+1
      WHERE id=? AND version=? RETURNING id,order_number,stage`, dates.trial,dates.delivery,dates.tailor,id,order.version);
  }
  const [, saved] = await db.batch([
    sql(`INSERT INTO custom_order_history (id,custom_order_id,stage,note,created_by)
      SELECT ?,id,?,?,? FROM custom_orders WHERE id=? AND version=?`, uuid(),nextStage,note,staff.id,id,order.version),
    update,
  ]);
  if (!saved.results.length) return error("Another staff member changed this order. Refresh and try again.", 409);
  return json({ order: saved.results[0] });
}
