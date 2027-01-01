import { parseInstant } from "./billing-rental-reads.mjs";

export class CheckoutError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const uuid = () => crypto.randomUUID();
const json = (body, status) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (message, status) => json({ error: { message } }, status);
const paise = (value, label) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new CheckoutError(`${label} must be a non-negative whole number in paise.`);
  return value;
};
const text = (value, limit, label) => {
  if (typeof value !== "string" || value.length > limit) throw new CheckoutError(`Check ${label}.`);
  return value;
};
const date = value => {
  const instant = parseInstant(value);
  if (!instant) throw new CheckoutError("Enter a valid date and time.");
  return instant.toISOString();
};

export function price(amount, settings) {
  const rate = BigInt(settings.default_tax_rate_bps);
  const mode = settings.tax_mode;
  const divisor = mode === "inclusive" ? 10_000n + rate : 10_000n;
  const tax = ["inclusive", "exclusive"].includes(mode)
    ? Number((BigInt(amount) * rate + divisor / 2n) / divisor) : 0;
  return { base: mode === "inclusive" ? amount - tax : amount, tax, total: paise(mode === "exclusive" ? amount + tax : amount, "Total") };
}

function normalize(body, sale) {
  const paymentMethod = body.paymentMethod ?? "cash";
  if (!["cash", "upi", "bank_other"].includes(paymentMethod)) throw new CheckoutError("Choose a payment method.");
  const common = {
    customerId: text(body.customerId, 100, "the customer"), paymentMethod,
    paymentReference: text(body.paymentReference ?? "", 120, "the payment reference"),
    paymentDueAt: body.paymentDueAt == null ? null : date(body.paymentDueAt),
  };
  if (sale) {
    if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 20) throw new CheckoutError("A sample invoice needs 1 to 20 lines.");
    const lines = body.lines.map(line => {
      if (!Number.isSafeInteger(line?.quantity) || line.quantity <= 0) throw new CheckoutError("Enter a positive whole quantity.");
      return { variantId: text(line.variantId, 100, "the product"), quantity: line.quantity,
        unitPricePaise: paise(line.unitPricePaise, "Price"), discountPaise: paise(line.discountPaise ?? 0, "Discount") };
    });
    return { ...common, lines, paid: paise(body.paidNowPaise ?? 0, "Payment") };
  }
  const pickup = date(body.scheduledPickupAt);
  const due = date(body.scheduledReturnAt);
  if (due <= pickup) throw new CheckoutError("Return must be after pickup.");
  return { ...common, pieceId: text(body.pieceId, 100, "the dress"), pickup, due,
    fee: paise(body.agreedRentalFeePaise, "Rental fee"), paid: paise(body.advancePaise ?? 0, "Advance"),
    deposit: paise(body.depositPaise ?? 0, "Deposit"), notes: text(body.notes ?? "", 1000, "the notes") };
}

export async function saveSampleCheckout(request, db, staff, sale) {
  const origin = request.headers.get("Origin");
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") return fail("Open Boutique OS directly before saving.", 403);
  const key = request.headers.get("Idempotency-Key");
  if (!key || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) return fail("A valid save request key is required.", 400);
  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload !== "object") return fail("Check the information entered.", 400);

  const sql = (query, ...params) => db.prepare(query).bind(...params);
  const scope = sale ? "sales.confirm" : "rentals.reserve";
  const findAction = () => sql(`SELECT created_by, request_fingerprint, response_json FROM action_requests
    WHERE action_scope = ? AND idempotency_key = ?`, scope, key).first();

  try {
    const body = normalize(payload, sale);
    const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)))),
      byte => byte.toString(16).padStart(2, "0")).join("");
    const replay = existing => existing.created_by === staff.id && existing.request_fingerprint === fingerprint
      ? json({ result: JSON.parse(existing.response_json), replayed: true }, 200)
      : fail("This save key was already used for a different request.", 409);
    const previous = await findAction();
    if (previous) return replay(previous);

    const settings = await db.prepare("SELECT * FROM business_settings WHERE id = 1").first();
    if (!settings || settings.sample_mode !== 1) throw new CheckoutError("This checkout currently supports sample data only.", 403);
    const customer = await sql("SELECT full_name, phone_raw, address FROM customers WHERE id = ?", body.customerId).first();
    if (!customer) throw new CheckoutError("Customer not found.", 404);

    const id = uuid();
    const action = uuid();
    const documentId = uuid();
    const year = new Date().getUTCFullYear();
    const docSequence = `${sale ? "INV" : "RNT"}-${year}`;
    const bookingSequence = `RB-${year}`;
    const sequenceValue = "(SELECT sequence_key || '-' || printf('%04d', last_value) FROM document_sequences WHERE sequence_key = ?)";
    const nextSequence = key => sql(`INSERT INTO document_sequences VALUES (?, 1)
      ON CONFLICT(sequence_key) DO UPDATE SET last_value = last_value + 1`, key);

    const commands = [sql(`INSERT INTO action_requests (id, action_scope, idempotency_key, request_fingerprint, result_id, created_by)
      VALUES (?, ?, ?, ?, ?, ?)`, action, scope, key, fingerprint, id, staff.id), nextSequence(docSequence)];
    const chargeIds = [];
    const charges = (amount, category, description) => {
      const chargeId = uuid();
      chargeIds.push({ chargeId, amount });
      commands.push(sql(`INSERT INTO charges (id, customer_id, ${sale ? "sale_id" : "rental_id"}, charge_category, amount_paise, description, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, chargeId, body.customerId, id, category, amount, description, staff.id));
    };
    let lines;
    let totals;

    if (sale) {
      lines = [];
      let subtotal = 0, discount = 0, tax = 0, total = 0;
      for (const line of body.lines) {
        const variant = await sql(`SELECT v.sku, p.name FROM variants v JOIN products p ON p.id = v.product_id
          WHERE v.id = ? AND v.is_active = 1 AND p.is_active = 1 AND p.can_sell = 1`, line.variantId).first();
        if (!variant) throw new CheckoutError("This variant is not offered for sale.", 409);
        const gross = paise(line.quantity * line.unitPricePaise, "Line subtotal");
        if (line.discountPaise > gross) throw new CheckoutError("Discount exceeds the line subtotal.");
        if (staff.role === "counter" && gross > 0 && Math.round(line.discountPaise / gross * 10_000) > settings.max_counter_discount_bps) {
          throw new CheckoutError("Discount exceeds your staff limit.", 403);
        }
        const priced = price(gross - line.discountPaise, settings);
        subtotal = paise(subtotal + gross, "Subtotal");
        discount = paise(discount + line.discountPaise, "Discount");
        tax = paise(tax + priced.tax, "Tax");
        total = paise(total + priced.total, "Total");
        lines.push({ ...line, description: `${variant.name} (${variant.sku})`, taxPaise: priced.tax, lineTotalPaise: priced.total });
      }
      if (body.paid > total) throw new CheckoutError("Payment exceeds the invoice total.");
      if (body.paid < total && staff.role === "counter" && !settings.allow_counter_credit_sales) throw new CheckoutError("Credit sales require owner permission.", 403);
      totals = { subtotalPaise: subtotal, discountPaise: discount, taxPaise: tax, totalPaise: total,
        taxIncluded: settings.tax_mode === "inclusive", paidNowPaise: body.paid, duePaise: total - body.paid };
      commands.push(sql(`INSERT INTO sales (id, customer_id, status, subtotal_paise, discount_paise, tax_paise, total_paise, payment_due_at, confirmed_at, created_by)
        VALUES (?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?)`, id, body.customerId, subtotal, discount, tax, total, body.paymentDueAt, new Date().toISOString(), staff.id));
      for (const line of lines) commands.push(sql(`INSERT INTO sale_lines (id, sale_id, variant_id, description_snap, quantity, unit_price_paise, discount_paise, tax_rate_bps, tax_paise, line_total_paise)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, uuid(), id, line.variantId, line.description, line.quantity,
        line.unitPricePaise, line.discountPaise, settings.tax_mode === "inclusive" || settings.tax_mode === "exclusive" ? settings.default_tax_rate_bps : 0, line.taxPaise, line.lineTotalPaise));
      charges(total, "retail_sale", "Retail sale invoice");
    } else {
      const piece = await sql(`SELECT rp.piece_code FROM rental_pieces rp JOIN variants v ON v.id = rp.variant_id
        JOIN products p ON p.id = v.product_id WHERE rp.id = ? AND rp.maintenance_state <> 'retired' AND p.is_active = 1 AND p.can_rent = 1`, body.pieceId).first();
      if (!piece) throw new CheckoutError("This dress is not offered for rental.", 409);
      const priced = price(body.fee, settings);
      if (body.paid > priced.total) throw new CheckoutError("Advance exceeds the rental fee and tax.");
      const blocked = new Date(Date.parse(body.due) + settings.rental_cleaning_buffer_hours * 3_600_000).toISOString();
      if (blocked.length !== 24) throw new CheckoutError("Return date is outside the supported range.");
      commands.push(nextSequence(bookingSequence));
      commands.push(sql(`INSERT INTO rentals (id, booking_number, customer_id, piece_id, status, scheduled_pickup_at,
        scheduled_return_at, cleaning_buffer_hours, blocked_until_at, agreed_rental_fee_paise, tax_paise, deposit_target_paise, payment_due_at, notes, created_by)
        VALUES (?, ${sequenceValue}, ?, ?, 'reserved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, bookingSequence, body.customerId,
        body.pieceId, body.pickup, body.due, settings.rental_cleaning_buffer_hours, blocked, body.fee, priced.tax, body.deposit, body.paymentDueAt ?? body.pickup, body.notes, staff.id));
      charges(priced.base, "rental_fee", `Rental fee for ${piece.piece_code}`);
      if (priced.tax) charges(priced.tax, "tax", "Configured rental tax");
      if (body.deposit) commands.push(sql(`INSERT INTO deposit_entries (id, rental_id, entry_type, method, reference_text, amount_paise, created_by)
        VALUES (?, ?, 'receipt', ?, ?, ?, ?)`, uuid(), id, body.paymentMethod, body.paymentReference, body.deposit, staff.id));
      lines = [{ description: `Rental reservation ${piece.piece_code}`, pickupAt: body.pickup, returnAt: body.due,
        agreedRentalFeePaise: body.fee, depositTargetPaise: body.deposit }];
      totals = { agreedRentalFeePaise: body.fee, advancePaise: body.paid, depositHeldPaise: body.deposit,
        feeBalanceDuePaise: priced.total - body.paid, totalPaise: priced.total, taxPaise: priced.tax };
    }

    if (body.paid) {
      const payment = uuid();
      commands.push(sql(`INSERT INTO customer_payments (id, customer_id, direction, method, reference_text, amount_paise, action_request_id, created_by)
        VALUES (?, ?, 'receipt', ?, ?, ?, ?, ?)`, payment, body.customerId, body.paymentMethod, body.paymentReference, body.paid, action, staff.id));
      let remaining = body.paid;
      for (const { chargeId, amount } of chargeIds) {
        const allocated = Math.min(remaining, amount);
        if (!allocated) continue;
        remaining -= allocated;
        commands.push(sql(`INSERT INTO payment_allocations (id, customer_payment_id, charge_id, amount_paise, created_by)
          VALUES (?, ?, ?, ?, ?)`, uuid(), payment, chargeId, allocated, staff.id));
      }
    }

    commands.push(sql(`INSERT INTO documents (id, document_number, document_type, is_sample, customer_id, source_id,
      business_snapshot, line_snapshot, totals_snapshot, created_by) VALUES (?, ${sequenceValue}, ?, 1, ?, ?, ?, ?, ?, ?)`,
    documentId, docSequence, sale ? "retail_invoice" : "rental_reservation_receipt", body.customerId, id,
    JSON.stringify({ business_name: settings.business_name, address: settings.address, phone: settings.phone, email: settings.email,
      tax_registration_number: settings.tax_registration_number, currency: settings.currency, timezone: settings.timezone,
      tax_mode: settings.tax_mode, sample_mode: true, customer }), JSON.stringify(lines), JSON.stringify(totals), staff.id));
    if (sale) commands.push(sql("UPDATE sales SET document_id = ? WHERE id = ?", documentId, id));
    commands.push(sql("INSERT INTO checkout_audit (action_id, actor_id, source_id, action) VALUES (?, ?, ?, ?)", action, staff.id, id, scope));
    const snapshot = sale ? { id, documentId, ...totals } : { id, documentId };
    commands.push(sql(`UPDATE action_requests SET response_json = json_patch(?, json_object(
      'documentNumber', (SELECT document_number FROM documents WHERE id = ?),
      'bookingNumber', (SELECT booking_number FROM rentals WHERE id = ?))) WHERE id = ?`,
    JSON.stringify(snapshot), documentId, id, action));

    try {
      await db.batch(commands);
    } catch (error) {
      const duplicate = await findAction();
      if (duplicate) return replay(duplicate);
      if (/RENTAL_OVERLAP/.test(error.message)) return fail("This dress is already booked for those dates, including its cleaning buffer.", 409);
      if (/INSUFFICIENT_STOCK/.test(error.message)) return fail("Not enough stock. Refresh the invoice and check the quantities.", 409);
      throw error;
    }
    return json({ result: JSON.parse((await findAction()).response_json), replayed: false }, 201);
  } catch (error) {
    if (error instanceof CheckoutError) return fail(error.message, error.status);
    throw error;
  }
}
