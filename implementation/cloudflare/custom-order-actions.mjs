import { CheckoutError, price } from "./sample-checkout.mjs";

const uuid = () => crypto.randomUUID();
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const money = amount => Number.isSafeInteger(amount) && amount >= 0;
const methods = ["cash", "upi", "bank_other"];
const validate = (condition, message, status = 400) => {
  if (!condition) throw new CheckoutError(message, status);
};

export async function saveCustomOrderAction(request, db, sql, staff, id, action, body) {
  const key = request.headers.get("Idempotency-Key");
  validate(key && /^[a-zA-Z0-9_-]{1,128}$/.test(key), "A valid save request key is required.");
  validate(staff.role === "owner" || !["cancel", "price"].includes(action), "Owner permission required.", 403);
  const scope = `custom_orders.${action}`;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([id, body]))));
  const fingerprint = [...hash].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const previous = () => sql("SELECT * FROM action_requests WHERE action_scope=? AND idempotency_key=?", scope, key).first();
  const replay = row => {
    validate(row.created_by === staff.id && row.request_fingerprint === fingerprint, "That save key has already been used.", 409);
    return { result: JSON.parse(row.response_json), replayed: true };
  };
  const saved = await previous();
  if (saved) return replay(saved);
  const order = await sql(`SELECT o.*,b.charged_paise,b.settled_paise,b.due_paise FROM custom_orders o
    LEFT JOIN source_balances b ON b.custom_order_id=o.id WHERE o.id=?`, id).first();
  validate(order, "Custom order not found.", 404);
  validate(!["delivered", "cancelled"].includes(order.stage), "This order is closed.", 409);
  validate(order.charged_paise !== null, "Order charges are missing.", 409);

  const actionId = uuid();
  const commands = [
    sql(`INSERT INTO action_requests (id,action_scope,idempotency_key,request_fingerprint,result_id,created_by)
      VALUES (?,?,?,?,?,?)`, actionId,scope,key,fingerprint,id,staff.id),
    sql(`INSERT INTO custom_order_operations VALUES (?,?,?,?,?)`,
      actionId,id,order.version,order.charged_paise,order.settled_paise),
  ];
  const result = { id };
  let note;
  let stage = order.stage;
  if (action === "materials") {
    const material = await sql("SELECT id,name,base_unit FROM materials WHERE id=?", typeof body.materialId === "string" ? body.materialId : "").first();
    const scaled = Math.round(body.quantity * 10000);
    validate(material && material.base_unit === body.unit && Number.isSafeInteger(scaled) && scaled > 0 &&
      scaled / 10000 === body.quantity, "Choose a stock material and a positive quantity in its stock unit.");
    note = `Issued ${body.quantity} ${material.base_unit} of ${material.name}`;
    commands.push(
      sql(`INSERT INTO stock_entries (id,material_id,signed_qty_scaled,unit,movement_type,reason,created_by)
        VALUES (?,?,?,?,'adjustment',?,?)`, actionId,material.id,-scaled,material.base_unit,note,staff.id),
      sql("INSERT INTO custom_order_material_issues VALUES (?,?)", actionId,id),
    );
    result.stockMovementId = actionId;
  } else {
    const settings = await sql("SELECT * FROM business_settings WHERE id=1").first();
    validate(settings?.sample_mode, "Hosted tailoring payments currently require sample mode.", 409);
    const { reason, approvedChargePaise = 0, refundPaise = 0, collectNowPaise = 0 } = body;
    if (action !== "deliver") validate(typeof reason === "string" && reason.trim().length >= 2 && reason.length <= 400, "Enter the reason.");
    if (action === "price") {
      validate(money(body.amountPaise), "Enter a valid agreed price.");
      const priced = price(body.amountPaise, settings);
      validate(priced.total >= order.settled_paise, "The price cannot be reduced below the amount collected.");
      const baseDifference = priced.base - (order.charged_paise - order.tax_paise);
      const taxDifference = priced.tax - order.tax_paise;
      addChargeAdjustment(commands, sql, order, staff, "custom_order", baseDifference, reason);
      addChargeAdjustment(commands, sql, order, staff, "tax", taxDifference, reason);
      commands.push(sql("UPDATE custom_orders SET final_price_paise=?,tax_paise=? WHERE id=?", priced.total,priced.tax,id));
      result.totalPaise = priced.total;
      note = `Final price updated. ${reason}`;
    } else {
      const delivery = action === "deliver";
      const method = (delivery ? body.paymentMethod : body.method) ?? "cash";
      const reference = body.paymentReference ?? "";
      validate(methods.includes(method) && typeof reference === "string" && reference.length <= 120, "Check the payment details.");
      if (delivery) {
        validate(order.stage === "ready", "Mark the order ready before delivery.", 409);
        validate(money(collectNowPaise) && collectNowPaise === order.due_paise, "Collect the exact balance before delivery.");
        await addPayment(commands, sql, order, staff, actionId, "receipt", collectNowPaise, method, reference || `Delivery ${order.order_number}`);
        stage = "delivered";
        note = "Delivered to customer";
      } else {
        validate(money(approvedChargePaise) && approvedChargePaise <= order.charged_paise, "Check the approved charge.");
        validate(money(refundPaise) && refundPaise === Math.max(0, order.settled_paise - approvedChargePaise), "Check the required refund for the approved charge.");
        await addPayment(commands, sql, order, staff, actionId, "refund", refundPaise, method, reason);
        addChargeAdjustment(commands, sql, order, staff, "custom_order", approvedChargePaise - order.charged_paise, reason);
        stage = "cancelled";
        note = reason;
      }
      const totals = delivery ? { totalPaise:order.charged_paise,priorAdvancePaise:order.settled_paise,collectedAtDeliveryPaise:collectNowPaise,duePaise:0 }
        : { approvedChargePaise,refundPaise };
      result.documentId = addDocument(commands, sql, order, settings, staff, delivery, note, totals);
      result.stage = stage;
    }
  }
  commands.push(
    sql(`UPDATE custom_orders SET stage=?,updated_at=${now},version=version+1,
      delivered_at=CASE WHEN ?='delivered' THEN ${now} ELSE delivered_at END,
      schedule_revision=schedule_revision+? WHERE id=?`, stage,stage,stage === "cancelled" ? 1 : 0,id),
    sql("INSERT INTO custom_order_history (id,custom_order_id,stage,note,created_by) VALUES (?,?,?,?,?)",
      uuid(),id,stage,note,staff.id),
    sql("UPDATE action_requests SET response_json=? WHERE id=?", JSON.stringify(result),actionId),
  );
  try {
    await db.batch(commands);
  } catch (failure) {
    const duplicate = await previous();
    if (duplicate) return replay(duplicate);
    if (/CUSTOM_ORDER_CHANGED/.test(failure.message)) throw new CheckoutError("This order changed. Refresh and retry.", 409);
    if (/INSUFFICIENT_STOCK/.test(failure.message)) throw new CheckoutError("There is insufficient material stock.", 409);
    if (/INVALID_STOCK_UNIT/.test(failure.message)) throw new CheckoutError("Choose the material’s stock unit.");
    throw failure;
  }
  return { result, replayed: false };
}

function addChargeAdjustment(commands, sql, order, staff, category, delta, reason) {
  if (!delta) return;
  commands.push(sql(`INSERT INTO charges (id,customer_id,custom_order_id,charge_category,amount_paise,description,reverses_charge_id,created_by)
    VALUES (?,?,?,?,?,?,(SELECT id FROM charges WHERE custom_order_id=? AND charge_category=? AND ?<0 ORDER BY posted_at,id LIMIT 1),?)`,
  uuid(),order.customer_id,order.id,delta < 0 ? "credit_reversal" : category,delta,reason,order.id,category,delta,staff.id));
}

async function addPayment(commands, sql, order, staff, actionId, direction, amount, method, reference) {
  if (!amount) return;
  const paymentId = uuid();
  const value = direction === "receipt" ? "balance_paise" : "cash_paid_paise";
  const { results } = await sql(`SELECT id,${value} AS available FROM charge_balances
    WHERE custom_order_id=? AND ${value}>0 ORDER BY posted_at,id`, order.id).all();
  commands.push(sql(`INSERT INTO customer_payments (id,customer_id,direction,method,reference_text,amount_paise,action_request_id,created_by)
    VALUES (?,?,?,?,?,?,?,?)`, paymentId,order.customer_id,direction,method,reference,amount,actionId,staff.id));
  let remaining = amount;
  for (const charge of results) {
    const allocated = Math.min(remaining,charge.available);
    commands.push(sql(`INSERT INTO payment_allocations (id,customer_payment_id,charge_id,amount_paise,created_by)
      VALUES (?,?,?,?,?)`, uuid(),paymentId,charge.id,allocated,staff.id));
    remaining -= allocated;
    if (!remaining) break;
  }
  validate(remaining === 0, "The payment could not be allocated to this order.", 409);
}

function addDocument(commands, sql, order, settings, staff, delivery, description, totals) {
  const id = uuid();
  const sequence = `${delivery ? "CFI" : "CCN"}-${new Date().getUTCFullYear()}`;
  const { business_name,address,phone,email,tax_registration_number,currency,timezone,tax_mode } = settings;
  commands.push(
    sql("INSERT INTO document_sequences VALUES (?,1) ON CONFLICT(sequence_key) DO UPDATE SET last_value=last_value+1", sequence),
    sql(`INSERT INTO documents (id,document_number,document_type,customer_id,source_id,business_snapshot,line_snapshot,totals_snapshot,created_by)
      VALUES (?,(SELECT sequence_key || '-' || printf('%04d',last_value) FROM document_sequences WHERE sequence_key=?),?,?,?,
      json_set(?, '$.customer', (SELECT json_object('full_name',full_name,'phone_raw',phone_raw,'address',address) FROM customers WHERE id=?)),?,?,?)`,
    id,sequence,delivery ? "custom_final_invoice" : "custom_cancellation_note",order.customer_id,order.id,
    JSON.stringify({ business_name,address,phone,email,tax_registration_number,currency,timezone,tax_mode,sample_mode:true }),
    order.customer_id,JSON.stringify([{ description }]),JSON.stringify(totals),staff.id),
  );
  return id;
}
