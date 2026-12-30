# Cloudflare migration test

This branch contains the local Worker and the first D1 catalogue migration. It serves the React build, reads a sample product from D1, and writes, reads, and deletes a test image in R2. The Worker returns an explicit error for the Boutique OS API while that API is being migrated.

## Run locally

Run these commands in `implementation/` with Node 22 or newer and the project's pinned pnpm version. The D1 ID in `wrangler.preview.jsonc` is a placeholder for the local emulator. The config disables deployed URLs.

```powershell
pnpm install --frozen-lockfile
pnpm build
$env:CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false'
npx --yes wrangler@4.177.0 d1 migrations apply DB --local --config wrangler.preview.jsonc
npx --yes wrangler@4.177.0 d1 execute DB --local --file database/seed/cloudflare-sample.sql --config wrangler.preview.jsonc
npx --yes wrangler@4.177.0 dev --local --ip 127.0.0.1 --port 8787 --config wrangler.preview.jsonc
```

In a second terminal in `implementation/`, run `node --test tests/cloudflare/preview-smoke.mjs`. The test uses local `.wrangler/` state. The environment setting keeps the existing `.env` values out of the Worker. The test does not read the shop's PostgreSQL records or upload folder. Leave the existing Windows launcher and its configuration in place to use the full application.

## Before the first hosted preview

1. Connect identity and staff roles to D1, and migrate the app's private photo routes to the R2 binding.
2. Port billing, stock, rentals, and accounting together with their transaction guarantees. Verify concurrent bookings, failed transactions, refund limits, and reconciled ledgers with isolated sample fixtures.
3. Port the reminder job to a Worker schedule and verify that retries do not duplicate reminders.
4. Create the test Worker, D1 database and private R2 bucket in the Cloudflare account. Protect app and preview URLs with Cloudflare Access before sharing them. Configure runtime secrets there and apply D1 migrations to the test database. Start with sample records and test the complete workflows there before moving real records.
