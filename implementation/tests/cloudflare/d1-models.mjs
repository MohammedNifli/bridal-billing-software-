import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createHash } from "node:crypto";
import worker from "../../cloudflare/worker.mjs";
import { readDashboard } from "../../cloudflare/dashboard.mjs";
import { rentalReminderRoute } from "../../cloudflare/rental-reminders.mjs";

const migrations = new URL("../../database/d1-migrations/", import.meta.url);
const seed = readFileSync(new URL("../../database/seed/cloudflare-sample.sql", import.meta.url), "utf8");
const demoSeed = readFileSync(new URL("../../database/seed/cloudflare-dashboard-demo.sql", import.meta.url), "utf8");

test("the SQLite rental guard protects creation and rescheduling at the cleaning boundary", (context) => {
  const db = createSampleDatabase(context);
  db.exec(seed);

  const create = db.prepare(`
    INSERT INTO rentals (id, booking_number, customer_id, piece_id, status, scheduled_pickup_at,
      scheduled_return_at, blocked_until_at, agreed_rental_fee_paise, created_by)
    VALUES (?1, ?1, 'cf-test-customer', 'cf-test-piece', 'reserved', ?2, ?3, ?4, 250000, 'cf-test-staff')
  `);
  assert.throws(() => create.run("overlap", "2030-01-02T12:00:00.000Z", "2030-01-03T12:00:00.000Z", "2030-01-04T12:00:00.000Z"), /RENTAL_OVERLAP/);
  assert.throws(() => create.run("no-buffer", "2030-01-03T09:00:00.000Z", "2030-01-04T09:00:00.000Z", "2030-01-04T09:00:00.000Z"), /CHECK constraint failed/);
  create.run("adjacent", "2030-01-03T09:00:00.000Z", "2030-01-04T09:00:00.000Z", "2030-01-05T09:00:00.000Z");
  assert.throws(() => db.exec("UPDATE rentals SET scheduled_pickup_at = '2030-01-03T08:59:59.999Z' WHERE id = 'adjacent'"), /RENTAL_OVERLAP/);
  db.exec("UPDATE rentals SET status = 'cancelled' WHERE id = 'cf-test-rental'");
  db.exec("UPDATE rentals SET scheduled_pickup_at = '2030-01-03T08:59:59.999Z' WHERE id = 'adjacent'");
});

test("applying an existing deposit settles part of a rental without changing its cash receipts", (context) => {
  const db = createSampleDatabase(context);
  db.exec(`INSERT INTO deposit_entries (id, rental_id, entry_type, amount_paise, linked_charge_id, created_by)
          VALUES ('cf-test-deduction', 'cf-test-rental', 'deduction', 30000, 'cf-test-rental-charge', 'cf-test-staff')`);
  const charge = db.prepare("SELECT cash_paid_paise, deposit_paid_paise, settled_paise FROM charge_balances WHERE id = ?")
    .get("cf-test-rental-charge");
  assert.deepEqual({ ...charge }, { cash_paid_paise: 100_000, deposit_paid_paise: 30_000, settled_paise: 130_000 });
  assert.equal(db.prepare("SELECT due_paise FROM source_balances WHERE rental_id = ?").get("cf-test-rental").due_paise, 120_000);
});

function sqliteBinding(sqlite) {
  return {
    batch(commands) {
      sqlite.exec("BEGIN");
      try {
        const results = commands.map(command => command.all());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      const wrap = values => ({
        bind: (...next) => wrap(next),
        all: () => ({ results: statement.all(...values) }),
        first: () => statement.get(...values),
        run: () => statement.run(...values),
      });
      return wrap([]);
    },
  };
}

test("the dashboard separates advances and deposits from earned collections and uses the boutique's local day", async (context) => {
  const sqlite = createSampleDatabase(context);
  sqlite.exec(`UPDATE charges SET posted_at = '2030-01-01T18:29:59.999Z' WHERE id = 'cf-test-sale-charge';
    UPDATE charges SET posted_at = '2030-01-01T18:30:00.000Z' WHERE id = 'cf-test-rental-charge';`);
  const db = sqliteBinding(sqlite);
  const now = new Date("2030-01-01T18:45:00.000Z");
  const before = await readDashboard(db, "owner", now);
  assert.equal(before.activity.billedTodayPaise, 250_000);
  assert.equal(before.activity.tasks[0].overdue, true);
  assert.equal(before.summary.availableNow, 0);
  assert.equal(before.summary.depositsHeldPaise, 200_000);
  assert.equal(before.dresses[0].performedFeeCollectedPaise, 0);
  assert.equal(before.dresses[0].customerTotalDuePaise, 150_000);

  sqlite.exec(`UPDATE rentals SET status = 'picked_up', actual_pickup_at = '2030-01-01T10:00:00.000Z';
    INSERT INTO rental_piece_events (id,piece_id,rental_id,event_type,created_by)
    VALUES ('dash-test-handover','cf-test-piece','cf-test-rental','handover','cf-test-staff');`);
  const after = await readDashboard(db, "counter", new Date("2030-01-02T09:30:00.000Z"));
  assert.equal(after.summary.overdueReturns, 1);
  assert.equal(after.activity.tasks[0].kind, "Return");
  assert.equal(after.dresses[0].performedFeeCollectedPaise, 100_000);
  assert.equal(after.dresses[0].timesRented, 1);
  assert.equal(Object.hasOwn(after.dresses[0], "acquisitionCostPaise"), false);
  assert.equal(Object.hasOwn(after.summary, "supplierDuePaise"), false);

  sqlite.exec(demoSeed);
  sqlite.exec(demoSeed);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM rentals WHERE id LIKE 'dash-sample-%'").get().count, 2);
  assert.equal(sqlite.prepare("SELECT SUM(amount_paise) AS total FROM deposit_entries WHERE id LIKE 'deposit-dash-sample-%'").get().total, 300_000);
});

test("rental reminders honor lead times and roles, track individual snoozes, and resolve from booking status", async context => {
  const sqlite = createSampleDatabase(context);
  const db = sqliteBinding(sqlite);
  const owner = { id: "cf-local-owner", role: "owner" };
  const counter = { id: "cf-test-staff", role: "counter" };
  const at = atTime => new Date(atTime);
  const route = (path, staff, clock, method = "GET", body) => rentalReminderRoute(
    new Request(`https://test.example/api/notifications${path}`, { method, body: body && JSON.stringify(body) }), db, staff, clock,
  );
  assert.equal((await route("/rules", counter, at("2029-12-30T09:00:00Z"))).status, 403);
  const before = await route("", owner, at("2029-12-30T09:00:00Z"));
  assert.equal((await before.json()).unreadCount, 0);
  const due = at("2029-12-31T09:00:00Z");
  const active = await route("?filter=upcoming", owner, due);
  const body = await active.json();
  assert.equal(body.unreadCount, 1);
  assert.equal(body.notifications[0].event_type, "rental_pickup");
  const id = body.notifications[0].id;
  assert.equal((await route(`/${id}/read`, owner, due, "POST")).status, 200);
  assert.equal((await (await route("", owner, due)).json()).unreadCount, 0);
  assert.equal((await (await route("", counter, due)).json()).unreadCount, 1);
  assert.equal((await route(`/${id}/snooze`, owner, due, "POST", { snoozedUntil: "2029-12-31T10:00:00Z" })).status, 200);
  assert.deepEqual((await (await route("", owner, due)).json()).notifications, []);
  assert.equal((await (await route("", owner, at("2029-12-31T10:00:00Z"))).json()).notifications.length, 1);
  sqlite.exec("UPDATE rentals SET status = 'picked_up', actual_pickup_at = '2030-01-01T09:00:00.000Z'");
  const pickup = at("2030-01-01T10:00:00Z");
  assert.equal((await (await route("?filter=resolved", owner, pickup)).json()).notifications[0].id, id);
  assert.equal((await (await route("", owner, pickup)).json()).notifications[0].event_type, "rental_return");
  assert.equal((await route("/rules/rental_return", owner, pickup, "PATCH", {
    leadTimeMinutes: 0, isEnabled: true, recipientRoles: ["owner"],
  })).status, 200);
  assert.equal((await (await route("", counter, at("2030-01-02T10:00:00Z"))).json()).unreadCount, 0);
  assert.equal((await (await route("?filter=overdue", owner, at("2030-01-02T10:00:00Z"))).json()).notifications.length, 1);
});

test("the local Worker reads sample sales, rentals and date conflicts from SQLite", async (context) => {
  const sqlite = createSampleDatabase(context);
  sqlite.exec("INSERT INTO staff (id,email,password_hash,full_name,role) VALUES ('cf-test-counter','counter@example.invalid','access fixture','Test Counter','counter')");
  const token = "a".repeat(64);
  sqlite.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(
    createHash("sha256").update(token).digest("hex"), "cf-local-owner", "2099-01-01T00:00:00.000Z",
  );
  const db = sqliteBinding(sqlite);
  const fetchLocal = (path, method = "GET", body, headers = {}) => worker.fetch(new Request(`http://127.0.0.1${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { Cookie: `boutique_session=${token}`, "Content-Type": "application/json", ...headers },
  }), { DB: db });
  const customInput = { customerId: "cf-test-customer", estimatePaise: 100000, advancePaise: 25000,
    assignedTailorId: "cf-local-tailor", measurements: [{ fieldName: "Bust", value: 91.25, unit: "cm" }] };
  const orderKey = { "Idempotency-Key": "tailoring-fixture" };
  const invalidOrder = await fetchLocal("/api/custom-orders", "POST", { ...customInput, advancePaise: 100001 }, orderKey);
  assert.equal(invalidOrder.status, 400, await invalidOrder.text());
  const orderResponse = await fetchLocal("/api/custom-orders", "POST", customInput, orderKey);
  assert.equal(orderResponse.status, 201);
  const { result: customOrder } = await orderResponse.json();
  assert.equal((await (await fetchLocal("/api/custom-orders", "POST", customInput, orderKey)).json()).replayed, true);
  assert.equal((await fetchLocal("/api/custom-orders", "POST", { ...customInput, estimatePaise: 200000 }, orderKey)).status, 409);
  const orderList = (await (await fetchLocal("/api/custom-orders")).json()).orders;
  assert.equal(orderList.length, 1);
  assert.deepEqual(orderList[0].measurements, [{ field_name: "Bust", value_decimal: 91.25, unit: "cm" }]);
  assert.equal(orderList[0].paid_paise, 25000);
  assert.equal(orderList[0].charged_paise, 100000);
  assert.equal((await (await fetchLocal(`/api/documents?sourceId=${customOrder.id}`)).json()).documents[0].totals_snapshot.duePaise, 75000);
  assert.equal((await fetchLocal(`/api/custom-orders/${customOrder.id}/stage`, "POST", { toStage: "ready" })).status, 409);
  assert.equal((await fetchLocal(`/api/custom-orders/${customOrder.id}/stage`, "POST", { toStage: "cutting" })).status, 200);
  assert.equal((await fetchLocal(`/api/custom-orders/${customOrder.id}/schedule`, "PATCH", {
    trialDueAt: "2030-01-03T10:00:00Z", deliveryDueAt: "2030-01-04T10:00:00Z", assignedTailorId: "cf-local-tailor",
  })).status, 200);
  const sale = await fetchLocal("/api/sales");
  assert.equal(sale.status, 200);
  const [record] = (await sale.json()).sales;
  assert.equal(record.discount_paise, 500_000);
  assert.equal(record.paid_paise, 4_000_000);
  assert.equal(record.charged_paise, record.paid_paise);

  const reservations = await fetchLocal("/api/rentals?status=reserved");
  assert.equal(reservations.status, 200);
  const [rental] = (await reservations.json()).rentals;
  assert.equal(rental.customer_due_paise, 150_000);
  assert.equal(rental.deposit_held_paise, 200_000);

  const params = "pieceId=cf-test-piece&pickup=2030-01-02T12:00:00Z&return=2030-01-03T12:00:00Z";
  const availability = await fetchLocal(`/api/rentals/availability?${params}`);
  assert.equal(availability.status, 200);
  assert.equal((await availability.json()).conflicts[0].booking_number, "RB-CF-SAMPLE-01");

  sqlite.exec(`INSERT INTO rentals (id,booking_number,customer_id,piece_id,status,scheduled_pickup_at,scheduled_return_at,blocked_until_at,
    agreed_rental_fee_paise,created_by) VALUES ('next-booking','NEXT-BOOKING','cf-test-customer','cf-test-piece','reserved',
    '2030-01-04T09:00:00.000Z','2030-01-05T09:00:00.000Z','2030-01-06T09:00:00.000Z',250000,'cf-test-staff')`);
  const changeDates = "/api/rentals/cf-test-rental/reschedule";
  const changed = { scheduledPickupAt: "2030-01-01T09:00:00Z", scheduledReturnAt: "2030-01-03T09:00:00Z" };
  assert.equal((await fetchLocal(changeDates, "POST", { ...changed, scheduledReturnAt: "2030-01-03T09:00:01Z" })).status, 409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM rental_piece_events").get().count, 0);
  const rescheduled = await fetchLocal(changeDates, "POST", changed);
  assert.equal(rescheduled.status, 200);
  assert.equal((await rescheduled.json()).rental.blocked_until_at, "2030-01-04T09:00:00.000Z");
  assert.equal((await fetchLocal(changeDates, "POST", changed)).status, 200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM rental_piece_events").get().count, 1);

  const fetchHosted = (path, email, method = "GET") => worker.fetch(new Request(`https://preview.example${path}`, { method }),
    { DB: db, HOSTED_SAMPLE_PREVIEW: "true" }, { access: { getIdentity: async () => ({ email }) } });
  const hostedOwner = await fetchHosted("/api/auth/me", "OWNER@example.invalid");
  const tailorOrder = (await (await fetchHosted("/api/custom-orders", "tailor@example.invalid")).json()).orders[0];
  assert.equal(tailorOrder.id, customOrder.id);
  assert.equal(Object.hasOwn(tailorOrder, "charged_paise"), false);
  assert.equal(hostedOwner.status, 200);
  assert.equal((await hostedOwner.json()).staff.role, "owner");
  assert.equal((await fetchHosted("/api/sales", "visitor@example.invalid")).status, 401);
  assert.equal((await fetchHosted("/api/rentals", "tailor@example.invalid")).status, 403);
  assert.equal((await fetchHosted("/api/reports/dashboard", "tailor@example.invalid")).status, 403);
  const dashboard = await fetchHosted("/api/reports/dashboard", "counter@example.invalid");
  assert.equal(dashboard.status, 200);
  assert.equal((await dashboard.json()).summary.customerDuePaise, 225_000);
  const logout = await fetchHosted("/api/auth/logout", "owner@example.invalid", "POST");
  assert.deepEqual(await logout.json(), { ok: true, accessLogout: true });

  const issued = "a".repeat(43);
  sqlite.prepare("UPDATE staff SET password_hash = ? WHERE id = 'cf-local-owner'")
    .run(`issued-sha256$${createHash("sha256").update(issued).digest("hex")}`);
  const appLoginEnv = {
    DB: db, HOSTED_SAMPLE_PREVIEW: "true", BOUTIQUE_STAFF_LOGIN: "true",
    STAFF_LOGIN_LIMIT: { limit: async () => ({ success: true }) },
    ASSETS: { fetch: () => new Response("Boutique OS application") },
  };
  const appRequest = (path, init, vars = {}) => worker.fetch(new Request(`https://preview.example${path}`, init), { ...appLoginEnv, ...vars });
  assert.equal((await appRequest("/")).status, 200);
  assert.equal((await appRequest("/api/sales")).status, 401);
  assert.equal((await appRequest("/api/reports/dashboard")).status, 401);
  const login = { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "owner@example.invalid", password: issued }) };
  assert.equal((await appRequest("/api/auth/login", login, { STAFF_LOGIN_LIMIT: { limit: async () => ({ success: false }) } })).status, 429);
  const signedIn = await appRequest("/api/auth/login", login);
  assert.equal(signedIn.status, 200);
  assert.equal((await signedIn.json()).staff.checkoutOnly, undefined);
  const cookie = signedIn.headers.get("Set-Cookie");
  assert.match(cookie, /HttpOnly; SameSite=Lax; Max-Age=43200; Secure/);
  const signedInRequest = { headers: { Cookie: cookie.split(";")[0] } };
  assert.equal((await appRequest("/api/sales", signedInRequest)).status, 200);
  const checkoutMe = await appRequest("/api/auth/me", signedInRequest, { CHECKOUT_ONLY: "true" });
  assert.equal((await checkoutMe.json()).staff.checkoutOnly, true);
  const patchSettings = (body, headers = {}) => fetchLocal("/api/settings", "PATCH", body, headers);
  assert.equal((await appRequest("/api/settings/staff")).status, 401);
  assert.equal((await fetchHosted("/api/settings/staff", "counter@example.invalid")).status, 403);
  assert.equal((await fetchHosted("/api/audit", "counter@example.invalid")).status, 403);
  assert.equal((await fetchHosted("/api/diagnostics", "counter@example.invalid")).status, 403);
  assert.equal((await patchSettings({ rental_cleaning_buffer_hours: 169 })).status, 400);
  assert.equal((await patchSettings({ sample_mode: false })).status, 400);
  assert.equal((await patchSettings({ tax_mode: "none" }, { Origin: "https://other.invalid" })).status, 403);
  const editedSettings = await patchSettings({ tax_registration_number: "SAMPLE-TAX", rental_cleaning_buffer_hours: 36, allow_counter_credit_sales: true });
  assert.equal(editedSettings.status, 200);
  assert.equal((await editedSettings.json()).settings.allow_counter_credit_sales, true);
  const savedSettings = await (await fetchLocal("/api/settings")).json();
  assert.equal(savedSettings.settings.tax_registration_number, "SAMPLE-TAX");
  assert.equal(savedSettings.settings.rental_cleaning_buffer_hours, 36);
  assert.equal(savedSettings.hostedSettings, true);
  assert.equal((await patchSettings({ rental_cleaning_buffer_hours: 36 })).status, 200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM settings_audit").get().count, 1);
  assert.equal(sqlite.prepare("SELECT cleaning_buffer_hours FROM rentals WHERE id = 'cf-test-rental'").get().cleaning_buffer_hours, 24);

  const newStaff = { fullName: "Example Staff", email: "Example-Staff@example.invalid", role: "counter" };
  const createStaff = await fetchLocal("/api/settings/staff", "POST", newStaff);
  assert.equal(createStaff.status, 201);
  const createdStaff = await createStaff.json();
  assert.match(createdStaff.generatedPassword, /^[a-zA-Z0-9_-]{43}$/);
  assert.equal(createdStaff.staff.email, "example-staff@example.invalid");
  assert.equal((await fetchLocal("/api/settings/staff", "POST", newStaff)).status, 409);
  const staffLogin = await appRequest("/api/auth/login", { ...login, body: JSON.stringify({
    email: createdStaff.staff.email, password: createdStaff.generatedPassword,
  }) });
  assert.equal(staffLogin.status, 200);
  const staffRows = (await (await fetchLocal("/api/settings/staff")).json()).staff;
  assert.ok(staffRows.every(row => !Object.hasOwn(row, "password_hash")));
  const historyResponse = await fetchLocal("/api/audit");
  assert.equal(historyResponse.status, 200);
  const { events } = await historyResponse.json();
  assert.ok(events.some(event => event.source_reference === customOrder.orderNumber && event.source_table === "custom_orders"));
  assert.ok(events.some(event => event.action === "create_staff" && event.source_id === createdStaff.staff.id));
  assert.ok(events.some(event => event.action === "update_settings" && event.changes_json.rental_cleaning_buffer_hours === 36));
  assert.equal(JSON.stringify(events).includes(createdStaff.generatedPassword), false);
  const diagnostics = await (await fetchLocal("/api/diagnostics")).json();
  assert.equal(diagnostics.scope, "worker_instance");
  assert.ok(diagnostics.routes.some(route => route.route === "PATCH /api/settings" && route.rejected >= 2));
  sqlite.exec(`INSERT INTO staff (id,email,password_hash,full_name,role)
    VALUES ('cf-public-sample-counter','test@example.invalid','sample-only','Sample Counter','counter');`);
  const sampleLogin = { ...login, body: JSON.stringify({ email: "test@example.invalid", password: "example-password" }) };
  assert.equal((await appRequest("/api/auth/login", sampleLogin)).status, 401);
  const sampleVars = { SAMPLE_TEST_PASSWORD: "example-password" };
  assert.equal((await appRequest("/api/auth/login", sampleLogin, sampleVars)).status, 200);
  sqlite.exec("UPDATE business_settings SET sample_mode = 0");
  assert.equal((await appRequest("/api/auth/login", sampleLogin, sampleVars)).status, 401);
  sqlite.exec("UPDATE business_settings SET sample_mode = 1");

  const added = await fetchLocal("/api/customers", "POST", { fullName: "Test Contact", phone: "+91 55501" });
  assert.equal(added.status, 201);
  const { customer } = await added.json();
  const duplicate = await fetchLocal("/api/customers", "POST", { fullName: "Another Contact", phone: "9155501" });
  assert.equal((await duplicate.json()).possibleDuplicates[0].id, customer.id);
  const search = await fetchLocal("/api/customers?q=%2B91%2055501");
  assert.equal((await search.json()).customers.length, 2);
  const edited = await fetchLocal(`/api/customers/${customer.id}`, "PATCH", { address: "Sample address" });
  assert.equal((await edited.json()).customer.address, "Sample address");
  const history = await fetchLocal("/api/customers/cf-test-customer/history");
  assert.equal(history.status, 200);
  const ledger = await history.json();
  assert.equal(ledger.balanceSummary.balanceDuePaise, 225_000);
  assert.equal(ledger.deposits[0].amount_paise, 200_000);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS changes FROM customer_changes WHERE customer_id = ?").get(customer.id).changes, 2);

  const objects = new Map();
  const bucket = {
    put: async (key, file) => objects.set(key, file),
    get: async key => objects.has(key) ? { body: objects.get(key).stream() } : null,
  };
  const uploadAuth = { Cookie: `boutique_session=${token}` };
  const fileForm = new FormData();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMo1rYDAAHxAN1JlUoaAAAAAElFTkSuQmCC", "base64");
  fileForm.append("file", new File([png], "lehenga.png", { type: "image/png" }));
  const upload = await worker.fetch(new Request("http://127.0.0.1/api/files", { method: "POST", body: fileForm, headers: uploadAuth }), { DB: db, PRODUCT_PHOTOS: bucket });
  assert.equal(upload.status, 201);
  const { file } = await upload.json();
  const unauthenticated = await worker.fetch(new Request(`http://127.0.0.1/api/files/${file.id}`), { DB: db, PRODUCT_PHOTOS: bucket });
  assert.equal(unauthenticated.status, 401);
  const download = await worker.fetch(new Request(`http://127.0.0.1/api/files/${file.id}`, { headers: uploadAuth }), { DB: db, PRODUCT_PHOTOS: bucket });
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), png);

  const productInput = { styleCode: "cf-photo-style", name: "Photographed dress", category: "Bridal", canSell: true, photoFileId: file.id };
  const created = await fetchLocal("/api/catalogue/products", "POST", productInput);
  assert.equal(created.status, 201);
  const { product } = await created.json();
  assert.equal(product.can_sell, true);
  assert.equal((await fetchLocal("/api/catalogue/products", "POST", productInput)).status, 409);
  const newVariant = await fetchLocal(`/api/catalogue/products/${product.id}/variants`, "POST", { sku: "cf-photo-m", sizeLabel: "M" });
  assert.equal(newVariant.status, 201);
  const catalogue = await fetchLocal("/api/catalogue/products?q=photographed");
  assert.equal(catalogue.status, 200);
  const [dress] = (await catalogue.json()).products;
  assert.equal(dress.photo_file_id, file.id);
  assert.equal(dress.variants[0].stock_qty, 0);
  assert.equal((await fetchLocal(`/api/catalogue/products/${product.id}`, "PATCH", { photoFileId: null })).status, 200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS changes FROM catalogue_changes").get().changes, 3);

  const createMaterial = await fetchLocal("/api/catalogue/materials", "POST", {
    materialCode: "cf-fabric", name: "Test fabric", baseUnit: "metre", reorderLevelQty: 0.125,
  });
  assert.equal(createMaterial.status, 201);
  const { material } = await createMaterial.json();
  const opening = { materialId: material.id, quantity: 1.2345, unit: "metre", unitCostPaise: 10000 };
  const key = { "Idempotency-Key": "inventory-opening-test" };
  const received = await fetchLocal("/api/inventory/opening-stock", "POST", opening, key);
  assert.equal(received.status, 201);
  assert.equal((await received.json()).result.newQuantity, 1.2345);
  assert.equal((await (await fetchLocal("/api/inventory/opening-stock", "POST", opening, key)).json()).replayed, true);
  assert.equal((await fetchLocal("/api/inventory/opening-stock", "POST", { ...opening, quantity: 2 }, key)).status, 409);

  const adjust = { materialId: material.id, signedQty: -1.2346, unit: "metre", reason: "Stock count" };
  const adjustKey = { "Idempotency-Key": "inventory-adjust-test" };
  assert.equal((await fetchLocal("/api/inventory/adjust", "POST", adjust, adjustKey)).status, 409);
  assert.equal((await fetchLocal("/api/inventory/adjust", "POST", { ...adjust, signedQty: -0.2345, unit: "piece" }, adjustKey)).status, 400);
  const adjusted = await fetchLocal("/api/inventory/adjust", "POST", { ...adjust, signedQty: -0.2345 }, adjustKey);
  assert.equal(adjusted.status, 201);
  assert.equal((await adjusted.json()).result.newQuantity, 1);
  const stock = await fetchLocal("/api/inventory/balances");
  assert.equal((await stock.json()).materials.find(row => row.id === material.id).stock_qty, 1);
  const movements = (await (await fetchLocal("/api/inventory/movements")).json()).movements;
  assert.equal(movements.filter(row => row.material_id === material.id).length, 2);
  assert.ok(movements.some(row => row.material_id === material.id && row.reason === "Stock count" && row.actor_name));
  assert.equal((await fetchHosted("/api/inventory/movements", "counter@example.invalid")).status, 200);
  const counterMovements = (await (await fetchHosted("/api/inventory/movements", "counter@example.invalid")).json()).movements;
  assert.ok(counterMovements.every(row => !Object.hasOwn(row, "unit_cost_paise")));

  const registered = await fetchLocal("/api/inventory/pieces", "POST", {
    variantId: "cf-test-variant", pieceCode: "cf-registered", accessories: ["Veil"], allocatedCostPaise: 125000,
  });
  assert.equal(registered.status, 201);
  const { piece } = await registered.json();
  const pieces = (await (await fetchLocal("/api/inventory/pieces")).json()).pieces;
  assert.deepEqual(pieces.find(row => row.id === piece.id).accessories_json, ["Veil"]);
  assert.equal(pieces.find(row => row.id === piece.id).allocated_cost_paise, 125000);
  assert.equal(sqlite.prepare("SELECT event_type FROM rental_piece_events WHERE piece_id = ?").get(piece.id).event_type, "registered");

  const returnPath = "/api/rentals/cf-test-rental/return";
  const returnKey = { "Idempotency-Key": "return-fixture" };
  const inspected = { conditionSummary: "Hem checked, veil present.", photoFileIds: [file.id], startCleaning: true };
  assert.equal((await fetchLocal(returnPath, "POST", inspected, returnKey)).status, 409);
  sqlite.exec("UPDATE rentals SET status = 'picked_up', actual_pickup_at = '2030-01-01T09:00:00.000Z' WHERE id = 'cf-test-rental'");
  assert.equal((await fetchLocal(returnPath, "POST", { ...inspected, conditionSummary: "  " }, returnKey)).status, 400);
  assert.equal((await fetchLocal(returnPath, "POST", { ...inspected, photoFileIds: ["00000000-0000-4000-8000-000000000001"] }, returnKey)).status, 400);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM rental_return_inspections").get().count, 0);
  const returned = await fetchLocal(returnPath, "POST", inspected, returnKey);
  assert.equal(returned.status, 200);
  assert.equal((await returned.json()).result.status, "returned");
  assert.equal((await (await fetchLocal(returnPath, "POST", inspected, returnKey)).json()).replayed, true);
  assert.equal((await fetchLocal(returnPath, "POST", { ...inspected, damageNotes: "Different note" }, returnKey)).status, 409);
  assert.equal((await fetchLocal(returnPath, "POST", inspected, { "Idempotency-Key": "duplicate-return" })).status, 409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM rental_return_photos").get().count, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM piece_care_records WHERE state = 'in_progress'").get().count, 1);
  const returnedList = (await (await fetchLocal("/api/rentals?status=returned")).json()).rentals;
  assert.equal(returnedList[0].maintenance_state, "cleaning");
  assert.equal(returnedList[0].deposit_held_paise, 200_000);
  assert.equal(returnedList[0].customer_due_paise, 150_000);

  sqlite.exec(`INSERT INTO materials (id,material_code,name,base_unit,reorder_qty_scaled,quantity_scaled,created_by)
    VALUES ('tailoring-cloth','TAILOR-CLOTH','Test cloth','metre',0,20000,'cf-test-staff')`);
  const action = (kind, body, key, method = "POST", orderId = customOrder.id) =>
    fetchLocal(`/api/custom-orders/${orderId}/${kind}`, method, body, { "Idempotency-Key": key });
  const issuance = { materialId: "tailoring-cloth", quantity: 1.25, unit: "metre" };
  assert.equal((await action("materials", { ...issuance, quantity: 3 }, "material-too-much")).status, 409);
  assert.equal((await action("materials", issuance, "material-once")).status, 201);
  assert.equal((await (await action("materials", issuance, "material-once")).json()).replayed, true);
  assert.equal(sqlite.prepare("SELECT quantity_scaled AS q FROM materials WHERE id='tailoring-cloth'").get().q, 7500);
  assert.equal((await action("price", { amountPaise: 24000, reason: "Below advance" }, "price-invalid", "PATCH")).status, 400);
  assert.equal((await action("price", { amountPaise: 90000, reason: "Agreed correction" }, "price-change", "PATCH")).status, 200);
  assert.equal((await action("deliver", { collectNowPaise: 65000 }, "not-ready")).status, 409);
  for (const toStage of ["stitching", "trial", "ready"]) {
    assert.equal((await action("stage", { toStage }, `stage-${toStage}`)).status, 200);
  }
  assert.equal((await action("deliver", { collectNowPaise: 64000 }, "wrong-balance")).status, 400);
  const delivery = await action("deliver", { collectNowPaise: 65000, paymentMethod: "upi" }, "deliver-once");
  assert.equal(delivery.status, 200);
  assert.equal((await (await action("deliver", { collectNowPaise: 65000, paymentMethod: "upi" }, "deliver-once")).json()).replayed, true);
  const deliveredDoc = (await (await fetchLocal(`/api/documents?sourceId=${customOrder.id}`)).json()).documents;
  assert.equal(deliveredDoc.find(doc => doc.document_type === "custom_final_invoice").totals_snapshot.duePaise, 0);
  assert.equal(sqlite.prepare("SELECT due_paise FROM source_balances WHERE custom_order_id=?").get(customOrder.id).due_paise, 0);

  const otherOrder = (await (await fetchLocal("/api/custom-orders", "POST", customInput, { "Idempotency-Key": "tailoring-cancel-fixture" })).json()).result.id;
  const cancellation = { reason: "Customer requested cancellation", approvedChargePaise: 10000, refundPaise: 15000 };
  assert.equal((await action("cancel", { ...cancellation, refundPaise: 20000 }, "wrong-refund", "POST", otherOrder)).status, 400);
  assert.equal((await action("cancel", cancellation, "cancel-once", "POST", otherOrder)).status, 200);
  const cancelledBalance = sqlite.prepare("SELECT charged_paise,settled_paise,due_paise FROM source_balances WHERE custom_order_id=?").get(otherOrder);
  assert.deepEqual({ ...cancelledBalance }, { charged_paise: 10000, settled_paise: 10000, due_paise: 0 });
  const carePath = "/api/rentals/pieces/cf-test-piece/care/complete";
  assert.equal((await fetchLocal(carePath, "POST")).status, 200);
  assert.equal((await fetchLocal(carePath, "POST")).status, 409);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM piece_care_records WHERE state = 'completed'").get().count, 1);
});

function createSampleDatabase(context) {
  const db = new DatabaseSync(":memory:");
  context.after(() => db.close());
  for (const name of readdirSync(migrations).filter(name => name.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  db.exec(seed);
  db.exec(readFileSync(new URL("local-staff.sql", import.meta.url), "utf8"));
  return db;
}
