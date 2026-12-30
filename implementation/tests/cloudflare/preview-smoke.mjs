import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../../cloudflare/worker.mjs";

const base = process.env.BOUTIQUE_CLOUDFLARE_TEST_URL ?? "http://127.0.0.1:8787";
const request = (path, options) => fetch(new URL(path, base), { signal: AbortSignal.timeout(8_000), ...options });
const login = (email = "owner@example.invalid", password = "local-worker-sample-password", headers = {}) =>
  request("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ email, password }) });

async function authorizedRequest() {
  const response = await login();
  assert.equal(response.status, 200, await response.text());
  const cookie = response.headers.get("Set-Cookie").split(";", 1)[0];
  return (path, options) => request(path, { ...options, headers: { ...options?.headers, Cookie: cookie } });
}

test("staff sessions require valid credentials, enforce roles and revoke access on logout", async () => {
  assert.equal((await request("/api/sales")).status, 401);
  assert.equal((await login("owner@example.invalid", "incorrect")).status, 401);
  assert.equal((await login(undefined, undefined, { Origin: "https://another.example" })).status, 403);

  const owner = await authorizedRequest();
  const me = await owner("/api/auth/me");
  assert.equal(me.status, 200);
  assert.deepEqual((await me.json()).staff, {
    id: "cf-local-owner", email: "owner@example.invalid", fullName: "Local Owner", role: "owner",
  });
  const logout = await owner("/api/auth/logout", { method: "POST" });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("Set-Cookie"), /Max-Age=0/);
  assert.equal((await owner("/api/auth/me")).status, 401);

  const tailor = await login("tailor@example.invalid", "local-tailor-sample-password");
  assert.equal(tailor.status, 200);
  assert.match(tailor.headers.get("Set-Cookie"), /HttpOnly; SameSite=Lax/);
  const cookie = tailor.headers.get("Set-Cookie").split(";", 1)[0];
  assert.equal((await request("/api/rentals", { headers: { Cookie: cookie } })).status, 403);
});

test("the Worker serves the built frontend and its local D1 and R2 bindings", async () => {
  const frontend = await request("/rentals", { headers: { "Sec-Fetch-Mode": "navigate" } });
  assert.equal(frontend.status, 200);
  assert.match(await frontend.text(), /<div id="root"><\/div>/);

  const health = await request("/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), {
    status: "ok", mode: "local-migration", db: "connected", photos: "connected",
  });

  const catalogue = await request("/__cloudflare/sample-catalogue");
  assert.equal(catalogue.status, 200);
  assert.deepEqual((await catalogue.json()).products, [{
    style_code: "CF-SAMPLE-01",
    name: "Sample bridal lehenga",
    default_sale_paise: 4_500_000,
    default_rental_paise: 250_000,
    default_deposit_paise: 200_000,
  }]);
});

test("the R2 test returns the sample PNG and unsupported billing actions fail closed", async () => {
  const photo = await request("/__cloudflare/photo-roundtrip", { method: "POST" });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get("content-type"), "image/png");
  const bytes = Buffer.from(await photo.arrayBuffer());
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(bytes.subarray(-8).toString("hex"), "49454e44ae426082");

  const owner = await authorizedRequest();
  const billing = await owner("/api/sales", { method: "POST" });
  assert.equal(billing.status, 503);
  assert.equal((await billing.json()).error.code, "MIGRATION_INCOMPLETE");
});

test("the migration checks are inaccessible on a hosted hostname", async () => {
  for (const path of ["/__cloudflare/sample-catalogue", "/api/sales", "/api/rentals"]) {
    const response = await worker.fetch(new Request(`https://preview.example${path}`), {});
    assert.equal(response.status, 404);
  }
  const hosted = { HOSTED_SAMPLE_PREVIEW: "true" };
  const unauthenticated = await worker.fetch(new Request("http://localhost/health"), hosted);
  assert.equal(unauthenticated.status, 403);
  const access = { access: { getIdentity: async () => ({ email: "tester@example.invalid" }) } };
  const diagnostic = await worker.fetch(new Request("https://preview.example/__cloudflare/sample-catalogue"), hosted, access);
  assert.equal(diagnostic.status, 404);
});

test("sales and rentals show sample balances in paise, with deposits separate", async () => {
  const owner = await authorizedRequest();
  const sales = await owner("/api/sales");
  assert.equal(sales.status, 200);
  const [sale] = (await sales.json()).sales;
  assert.equal(sale.subtotal_paise, 4_500_000);
  assert.equal(sale.discount_paise, 500_000);
  assert.equal(sale.total_paise, 4_000_000);
  assert.equal(sale.charged_paise - sale.paid_paise, 0);

  const rentals = await owner("/api/rentals?status=reserved");
  assert.equal(rentals.status, 200);
  const [rental] = (await rentals.json()).rentals;
  assert.equal(rental.total_paid_paise, 100_000);
  assert.equal(rental.customer_due_paise, 150_000);
  assert.equal(rental.deposit_held_paise, 200_000);
});

test("the rental availability API includes the cleaning buffer", async () => {
  const owner = await authorizedRequest();
  const availability = async (pickup, returnAt) => {
    const params = new URLSearchParams({ pieceId: "cf-test-piece", pickup, return: returnAt });
    const response = await owner(`/api/rentals/availability?${params}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const overlap = await availability("2030-01-02T12:00:00Z", "2030-01-03T12:00:00Z");
  assert.equal(overlap.available, false);
  assert.equal(overlap.cleaningBufferHours, 24);
  assert.equal(overlap.conflicts[0].booking_number, "RB-CF-SAMPLE-01");

  const adjacent = await availability("2030-01-03T09:00:00Z", "2030-01-04T09:00:00Z");
  assert.equal(adjacent.available, true);
  assert.deepEqual(adjacent.conflicts, []);

  const invalid = await owner("/api/rentals/availability?pieceId=cf-test-piece&pickup=2030-02-30T09:00:00Z&return=2030-03-04T09:00:00Z");
  assert.equal(invalid.status, 400);
  const reserve = await owner("/api/rentals/reserve", { method: "POST" });
  assert.equal(reserve.status, 400);
});

test("a saved sample invoice deducts stock once and an overlapping booking is rejected", async () => {
  const owner = await authorizedRequest();
  const save = (path, data, key = crypto.randomUUID()) => owner(path, {
    method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(data),
  });
  const bill = { customerId: "cf-test-customer", paidNowPaise: 4_000_000,
    lines: [{ variantId: "cf-test-variant", quantity: 1, unitPricePaise: 4_500_000, discountPaise: 500_000 }] };
  const key = crypto.randomUUID();
  const [first, retry] = await Promise.all([save("/api/sales/confirm", bill, key), save("/api/sales/confirm", bill, key)]);
  assert.deepEqual([first.status, retry.status].sort(), [200, 201]);
  const firstBill = (await first.json()).result;
  assert.equal(firstBill.id, (await retry.json()).result.id);
  assert.equal(firstBill.duePaise, 0);
  assert.match(firstBill.documentNumber, /^INV-\d{4}-\d{4}$/);
  assert.equal((await save("/api/sales/confirm", { ...bill, paidNowPaise: 0 }, key)).status, 409);
  const stock = await owner("/api/inventory/balances");
  assert.equal((await stock.json()).variants[0].quantity, 2);
  const overstock = { ...bill, paidNowPaise: 0, lines: [{ ...bill.lines[0], quantity: 3 }] };
  assert.equal((await save("/api/sales/confirm", overstock)).status, 409);

  const booking = { customerId: "cf-test-customer", pieceId: "cf-test-piece", agreedRentalFeePaise: 250_000,
    advancePaise: 100_000, depositPaise: 200_000, scheduledPickupAt: "2030-01-04T09:00:00.000Z", scheduledReturnAt: "2030-01-05T09:00:00.000Z" };
  const reservations = await Promise.all([save("/api/rentals/reserve", booking), save("/api/rentals/reserve", booking)]);
  assert.deepEqual(reservations.map(response => response.status).sort(), [201, 409]);
  const saved = (await reservations.find(response => response.status === 201).json()).result;
  const receipt = await owner(`/api/documents?sourceId=${saved.id}`);
  const [doc] = (await receipt.json()).documents;
  assert.equal(doc.totals_snapshot.feeBalanceDuePaise, 150_000);
  assert.equal(doc.totals_snapshot.depositHeldPaise, 200_000);
});
