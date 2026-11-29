# Telegram Farm Simulator V2.1

Telegram Mini App farming RPG built from the active Cloudflare Worker deployment and aligned to **MASTER GRD V2.1**.

## Runtime

- Worker: https://telegram-farm-simulator-v21.premiumdigital-id.workers.dev/
- Health route: `GET /api/health`
- D1 database: `telegram-farm-simulator-v21-prod`
- Backend modules: `src/index.mjs`, `src/telegram.mjs`, `src/core.mjs`, `src/drama.mjs`, `src/rate-limit.mjs`
- Mini App frontend: `src/web.mjs`
- Database migrations: `migrations/`

This repository is a source-control migration of the active Worker snapshot. It is not a statement that every GRD acceptance criterion has passed. Production currently runs Worker version 26 with application version `2.1.19`.

## Local development

Requirements: Node.js 22+ and npm.

```sh
npm install
cp .dev.vars.example .dev.vars
# Fill local-only Telegram credentials in .dev.vars
npm run check
npm test
npm run migrations:local
npm run dev
```

The local D1 migration recreates the application schema and baseline catalogs. It does not copy player accounts, balances, wallets, transaction ledgers, payment transactions, or production telemetry.

## Cloudflare configuration

`wrangler.toml` records the Worker name, compatibility settings, D1 binding, production database ID, and currently closed release flags.

Production secrets are not tracked here. Set them through Wrangler or the Cloudflare dashboard:

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_WEBHOOK_SECRET`
- `SESSION_SECRET`
- `OWNER_TELEGRAM_IDS`

Example command for each secret:

```sh
npx wrangler secret put TELEGRAM_BOT_TOKEN
```

The current production Worker is missing `TELEGRAM_BOT_TOKEN`; the owner/admin row is also not provisioned yet. See [Production audit](docs/production-audit.md).

## Database migrations

`migrations/0003_api_rate_limits.sql` adds atomic database-backed API rate-limit counters. It is additive and does not change player state.

`migrations/0004_p2p_escrow_settlement.sql` adds immutable P2P tax terms and settlement deadlines to orders. P2P orders reserve coins and item escrow before automatic settlement.

`migrations/0001_initial_schema.sql` creates the application schema, indexes, and ledger immutability triggers.

`migrations/0002_seed_catalog.sql` restores the baseline crop, item, building, animal, NPC, story, quest, region, Official Market, buyback-rule, premium, and world-event catalogs.

The existing production D1 database is already provisioned and seeded. **Do not apply the initial migrations to that live database.** Use local migration commands while developing; production deployment/migration requires a reviewed release procedure.

## Release gates

- `P2P_STAGING_ENABLED=false`
- `STARS_SALES_ENABLED=false`

Keep P2P public access closed until policy review, escrow, disputes, fraud controls, moderation, and emergency controls are verified. Keep Stars sales closed until invoice, pre-checkout, successful-payment idempotency, charge IDs, refunds, premium entitlement, and support flows pass.

## CI

GitHub Actions runs syntax checks, core unit tests, and local D1 migration validation on pushes and pull requests.

## Manual production deployment

A guarded GitHub Actions workflow is available under **Actions → Deploy Cloudflare Worker**. It only runs when manually dispatched with the exact confirmation input `DEPLOY`. Before dispatching:

1. Add a GitHub Actions repository secret named `CLOUDFLARE_API_TOKEN` with Cloudflare Workers Scripts write permission for the Primary account.
2. Confirm the required Telegram secrets are installed on the Worker and that the production owner ID/admin flow is ready.
3. Confirm the P2P and Stars release flags should remain closed for the deployment.

The workflow repeats syntax checks and unit tests before `wrangler deploy`. It does not apply SQL migrations to the production D1 database.
