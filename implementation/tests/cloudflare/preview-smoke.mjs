import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../../cloudflare/worker.mjs";

const base = process.env.BOUTIQUE_CLOUDFLARE_TEST_URL ?? "http://127.0.0.1:8787";
const request = (path, options) => fetch(new URL(path, base), { signal: AbortSignal.timeout(8_000), ...options });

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

test("the R2 test returns the sample PNG and the unfinished billing API fails closed", async () => {
  const photo = await request("/__cloudflare/photo-roundtrip", { method: "POST" });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get("content-type"), "image/png");
  const bytes = Buffer.from(await photo.arrayBuffer());
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(bytes.subarray(-8).toString("hex"), "49454e44ae426082");

  const billing = await request("/api/sales", { method: "POST" });
  assert.equal(billing.status, 503);
  assert.equal((await billing.json()).error.code, "MIGRATION_INCOMPLETE");
});

test("the migration checks are inaccessible on a hosted hostname", async () => {
  const response = await worker.fetch(new Request("https://preview.example/__cloudflare/sample-catalogue"), {});
  assert.equal(response.status, 404);
});
