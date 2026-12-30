# Cloudflare migration test

The Worker serves the React build and supports sample sign-in, invoice confirmation, reservation, and document readback. It uses one D1 batch per save so a failed stock deduction or reservation conflict rolls back the whole operation. Payment allocations and refundable deposits are recorded separately. Use only sample data with this Worker. Returns, rental pickup and settlement, reporting, scheduled reminders, and the regular product photo upload flow are outside this preview.

## Run locally

Run these commands in `implementation/` with Node 22 or newer and the project's pinned pnpm version. The D1 ID in `wrangler.preview.jsonc` is a placeholder for the local emulator. The config disables deployed URLs.

```powershell
pnpm install --frozen-lockfile
pnpm build
$env:CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false'
npx --yes wrangler@4.177.0 d1 migrations apply DB --local --config wrangler.preview.jsonc
npx --yes wrangler@4.177.0 d1 execute DB --local --file database/seed/cloudflare-sample.sql --config wrangler.preview.jsonc
npx --yes wrangler@4.177.0 d1 execute DB --local --file tests/cloudflare/local-staff.sql --config wrangler.preview.jsonc
npx --yes wrangler@4.177.0 dev --local --ip 127.0.0.1 --port 8787 --config wrangler.preview.jsonc
```

In a second terminal in `implementation/`, run `node --test tests/cloudflare/preview-smoke.mjs` against Wrangler and `node --test tests/cloudflare/d1-models.mjs` for the SQLite reservation constraints. Start Wrangler and apply the migrations and both seeds with a fresh `--persist-to` directory for each HTTP test run, since the tests consume stock and reserve sample dates. The environment setting keeps the existing `.env` values out of the Worker. The tests do not read the shop's PostgreSQL records or upload folder. Leave the existing Windows launcher and its configuration in place to use the full application.

## Before the first hosted preview

1. Authorize Wrangler on the Cloudflare account that owns the test resources. Confirm the Worker is protected by Cloudflare Access for all traffic before enabling a route.
2. Apply the D1 migrations and sample records to the test database. Add each approved Cloudflare email to D1 `staff` with the appropriate role and an active status. Hosted staff sign in through Cloudflare Access. Keep `tests/cloudflare/local-staff.sql` in local tests.
3. Verify the hosted URL requires Cloudflare Access and staff authorization. Test invoice and reservation saves with sample data before sharing the link.
4. Before hosting real records, port and verify the remaining finance, inventory, rental, reporting, photo upload, and reminder workflows.

### Hosted test resources

| Worker binding | Cloudflare resource | Database ID |
| --- | --- | --- |
| `DB` | D1 database `boutique-os-test` | `925cf5fb-b4dd-4e59-83bf-3ba6830d7688` |
| `PRODUCT_PHOTOS` | Private R2 bucket `boutique-os-test-photos` | |

The account’s all-traffic Cloudflare Access policy protects the primary Worker URL. `wrangler.hosted-preview.jsonc` enables that URL and leaves version preview URLs disabled. Every hosted request, including static assets, goes through the Worker and must carry an authenticated Access identity. The Worker checks the signed Access assertion for this application when the runtime identity is unavailable. The local configuration uses separate emulator resources.
