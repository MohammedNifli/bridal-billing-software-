const response = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const error = (message, status) => response({ error: { message } }, status);
const phoneDigits = phone => phone?.replace(/\D+/g, "") || null;

export async function customerRoute(request, db, staff) {
  const url = new URL(request.url);
  const root = url.pathname === "/api/customers" || url.pathname === "/api/customers/";
  const customerPath = /^\/api\/customers\/([^/]+)(\/history)?$/.exec(url.pathname);
  const prepare = (sql, ...args) => db.prepare(sql).bind(...args);

  if (root && request.method === "GET") {
    const query = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 160);
    const { results } = await prepare(`
      SELECT cu.id, cu.full_name, cu.phone_raw, cu.phone_normalized, cu.address, cu.notes, cu.created_at,
        MAX(COALESCE(SUM(cb.balance_paise), 0), 0) AS balance_due_paise
      FROM customers cu LEFT JOIN charge_balances cb ON cb.customer_id = cu.id
      WHERE instr(lower(cu.full_name), ?) > 0 OR instr(cu.phone_normalized, ?) > 0
      GROUP BY cu.id ORDER BY cu.full_name LIMIT 100
    `, query, phoneDigits(query)).all();
    return response({ customers: results });
  }

  if (customerPath?.[2] && request.method === "GET") {
    const id = customerPath[1];
    const results = await db.batch([
      prepare("SELECT * FROM customers WHERE id = ?", id),
      prepare(`SELECT COALESCE(SUM(amount_paise),0) AS charged, COALESCE(SUM(settled_paise),0) AS paid
        FROM charge_balances WHERE customer_id = ?`, id),
      prepare("SELECT id, status, total_paise, confirmed_at, created_at, document_id FROM sales WHERE customer_id = ? ORDER BY created_at DESC", id),
      prepare(`SELECT r.id, r.booking_number, r.status, r.scheduled_pickup_at, r.scheduled_return_at,
        r.actual_pickup_at, r.actual_return_at, r.agreed_rental_fee_paise, p.piece_code
        FROM rentals r JOIN rental_pieces p ON p.id = r.piece_id WHERE r.customer_id = ? ORDER BY r.scheduled_pickup_at DESC`, id),
      prepare(`SELECT id, order_number, stage, estimate_paise, final_price_paise, trial_due_at, delivery_due_at
        FROM custom_orders WHERE customer_id = ? ORDER BY created_at DESC`, id),
      prepare(`SELECT id, direction, method, reference_text, amount_paise, occurred_at
        FROM customer_payments WHERE customer_id = ? ORDER BY occurred_at DESC`, id),
      prepare(`SELECT de.id, de.rental_id, de.entry_type, de.amount_paise, de.method, de.occurred_at, r.booking_number
        FROM deposit_entries de JOIN rentals r ON r.id = de.rental_id WHERE r.customer_id = ? ORDER BY de.occurred_at DESC`, id),
    ]);
    const [[customer], [balance], sales, rentals, customOrders, payments, deposits] = results.map(result => result.results);
    if (!customer) return error("Customer not found.", 404);
    return response({ customer, sales, rentals, customOrders, payments, deposits, balanceSummary: {
      totalChargesPaise: balance.charged, netAllocatedPaidPaise: balance.paid,
      balanceDuePaise: Math.max(balance.charged - balance.paid, 0),
    } });
  }

  const create = root && request.method === "POST";
  const edit = customerPath && !customerPath[2] && request.method === "PATCH";
  if (!create && !edit) return null;

  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return error("Open Boutique OS directly before saving a customer.", 403);
  }
  const data = await request.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data)) return error("Check the customer details.", 400);

  const fields = [];
  const values = [];
  for (const [field, column, max] of [
    ["fullName", "full_name", 160], ["phone", "phone_raw", 40], ["address", "address", 500], ["notes", "notes", 1000],
  ]) {
    const value = data[field];
    if (value === undefined && !create) continue;
    if (field === "phone" && value == null) {
      fields.push(column, "phone_normalized");
      values.push(null, null);
      continue;
    }
    if (create && value === undefined && (field === "address" || field === "notes")) {
      fields.push(column);
      values.push("");
      continue;
    }
    if (typeof value !== "string" || value.length > max || (field === "fullName" && !value.trim())) {
      return error(`Check the customer ${field === "fullName" ? "name" : field}.`, 400);
    }
    fields.push(column);
    values.push(field === "fullName" ? value.trim() : value);
    if (field === "phone") {
      fields.push("phone_normalized");
      values.push(phoneDigits(value));
    }
  }
  const id = create ? crypto.randomUUID() : customerPath[1];
  const audit = prepare(`INSERT INTO customer_changes (id, customer_id, actor_id, action)
    SELECT ?, id, ?, ? FROM customers WHERE id = ?`, crypto.randomUUID(), staff.id, create ? "create_customer" : "update_customer", id);
  if (create) {
    const [saved, , duplicates] = await db.batch([
      prepare(`INSERT INTO customers (id, created_by, ${fields.join(", ")})
        VALUES (?, ?, ${fields.map(() => "?").join(", ")}) RETURNING *`, id, staff.id, ...values),
      audit,
      prepare("SELECT id, full_name, phone_raw FROM customers WHERE phone_normalized = ? AND id <> ? LIMIT 5", phoneDigits(data.phone), id),
    ]);
    return response({ customer: saved.results[0], possibleDuplicates: duplicates.results }, 201);
  }
  const assignments = [...fields.map(column => `${column} = ?`), "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", "version = version + 1"];
  const [saved] = await db.batch([prepare(`UPDATE customers SET ${assignments.join(", ")} WHERE id = ? RETURNING *`, ...values, id), audit]);
  return saved.results[0] ? response({ customer: saved.results[0] }) : error("Customer not found.", 404);
}
