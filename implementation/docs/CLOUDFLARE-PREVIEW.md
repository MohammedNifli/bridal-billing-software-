# Cloudflare migration test

The local Worker serves the React build, signs in local test accounts, reads sample catalogue, sales, and rental data from D1, and round-trips a test image in R2. The sales list, rental list, and rental availability endpoint require an owner or counter session. Transaction writes return a migration error until their D1 implementations are ready. The hosted preview is gated on staff provisioning and the write workflows.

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

In a second terminal in `implementation/`, run `node --test tests/cloudflare/preview-smoke.mjs` against Wrangler and `node --test tests/cloudflare/d1-models.mjs` for the SQLite reservation constraints. The tests use isolated state. The environment setting keeps the existing `.env` values out of the Worker. The tests do not read the shop's PostgreSQL records or upload folder. Leave the existing Windows launcher and its configuration in place to use the full application.

## Before the first hosted preview

1. Provision separate hosted staff identities and protect their sign-in with Cloudflare Access. Keep `tests/cloudflare/local-staff.sql` in local tests. Migrate the app's private photo routes to the R2 binding.
2. Port billing, stock, rentals, and accounting together with their transaction guarantees. Verify concurrent bookings, failed transactions, refund limits, and reconciled ledgers with isolated sample fixtures.
3. Port the reminder job to a Worker schedule and verify that retries do not duplicate reminders.
4. Configure the test Worker to use the hosted resources below. Protect app and preview URLs with Cloudflare Access before sharing them. Configure runtime secrets and apply D1 migrations to the test database. Start with sample records and test the complete workflows there before moving real records.

### Hosted test resources

| Worker binding | Cloudflare resource | Database ID |
| --- | --- | --- |
| `DB` | D1 database `boutique-os-test` | `925cf5fb-b4dd-4e59-83bf-3ba6830d7688` |
| `PRODUCT_PHOTOS` | Private R2 bucket `boutique-os-test-photos` | |

`wrangler.hosted-preview.jsonc` records these bindings. It keeps the public Worker and preview URLs disabled while the write workflows are being migrated. The local configuration uses separate emulator resources.
