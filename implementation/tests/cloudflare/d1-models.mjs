import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createHash } from "node:crypto";
import worker from "../../cloudflare/worker.mjs";

const migrations = new URL("../../database/d1-migrations/", import.meta.url);
const seed = readFileSync(new URL("../../database/seed/cloudflare-sample.sql", import.meta.url), "utf8");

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

test("the local Worker reads sample sales, rentals and date conflicts from SQLite", async (context) => {
  const sqlite = createSampleDatabase(context);
  const token = "a".repeat(64);
  sqlite.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(
    createHash("sha256").update(token).digest("hex"), "cf-local-owner", "2099-01-01T00:00:00.000Z",
  );
  const db = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      const wrap = values => ({
        bind: (...next) => wrap(next),
        all: () => ({ results: statement.all(...values) }),
        first: () => statement.get(...values),
      });
      return wrap([]);
    },
  };
  const fetchLocal = path => worker.fetch(new Request(`http://127.0.0.1${path}`, {
    headers: { Cookie: `boutique_session=${token}` },
  }), { DB: db });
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

  const fetchHosted = (path, email, method = "GET") => worker.fetch(new Request(`https://preview.example${path}`, { method }),
    { DB: db, HOSTED_SAMPLE_PREVIEW: "true" }, { access: { getIdentity: async () => ({ email }) } });
  const hostedOwner = await fetchHosted("/api/auth/me", "OWNER@example.invalid");
  assert.equal(hostedOwner.status, 200);
  assert.equal((await hostedOwner.json()).staff.role, "owner");
  assert.equal((await fetchHosted("/api/sales", "visitor@example.invalid")).status, 401);
  assert.equal((await fetchHosted("/api/rentals", "tailor@example.invalid")).status, 403);
  const logout = await fetchHosted("/api/auth/logout", "owner@example.invalid", "POST");
  assert.deepEqual(await logout.json(), { ok: true, accessLogout: true });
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
