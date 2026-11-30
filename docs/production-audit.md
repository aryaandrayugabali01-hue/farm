# Cloudflare production audit

**Audit date:** 2026-11-29  
**Account:** Cloudflare Primary  
**Worker:** `telegram-farm-simulator-v21`  
**Worker URL:** https://telegram-farm-simulator-v21.premiumdigital-id.workers.dev/  
**Active version:** 22 (`2f8e1fb5-183c-4c35-97e4-e9b6b7d03440`)  
**Active deployment:** `31ca04e1-80c1-4a70-8135-e4ce89454345`, 100% traffic  
**D1:** `telegram-farm-simulator-v21-prod`

## Verified runtime facts

- The active Worker version annotation is `V2.1.15: one-hour Telegram initData expiry and one-time replay fingerprint protection`.
- The deployed multipart source contains five modules: `index.mjs`, `telegram.mjs`, `web.mjs`, `core.mjs`, and `drama.mjs`.
- Backend source contains Telegram initData verification/session code, farm actions, Official Market, P2P listing/order code, admin routes, webhook handling, and Telegram Stars invoice/payment handlers.
- Frontend source is served by `web.mjs` and includes the Three.js/WebGL mini-app interface.
- The `/api/health` route is present in source and reports version `2.1.15`. A live public HTTP health request was not independently confirmed during this migration.
- D1 has 60 application tables, 15 explicit indexes, and four append-only ledger triggers. Cloudflare internal tables are excluded from these migrations.
- Seeded content includes six crops, 18 items, six buildings, three animal types, four NPCs, 16 story events, three quests, five world regions, 15 Official Market catalog and stock rows, nine buyback rules, and three premium SKUs.
- Current production player tables `users`, `plots`, `wallets`, and `coin_ledger` are empty. `admin_users` is also empty.
- `market_economy_config` is empty. The repository preserves this state rather than inventing production economic values.
- Worker flags `P2P_STAGING_ENABLED` and `STARS_SALES_ENABLED` are both `false`.
- Secret names present: `OWNER_TELEGRAM_IDS`, `SESSION_SECRET`, `TELEGRAM_WEBHOOK_SECRET`. `TELEGRAM_BOT_TOKEN` is not present.

## Launch blockers

1. Install a valid `TELEGRAM_BOT_TOKEN` as a Worker secret. Without it, Telegram initData validation and bot API calls cannot be completed.
2. Log in with the actual owner Telegram account after setting `OWNER_TELEGRAM_IDS`. Source code creates an `OWNER` row for matching Telegram IDs; that row does not exist yet.
3. Populate and audit `market_economy_config` using the in-game admin control flow and approved economy values.
4. Replace placeholder support contact `@your_support_account` with the real support destination.
5. Execute real Telegram login, webhook, plant/water/harvest, Official Market, admin RBAC, idempotency/concurrency, backup/restore, P2P staging, and Stars sandbox/payment-support tests before opening release gates.
6. Confirm the public `/api/health` endpoint and Android Telegram WebView behaviour with a live device/browser session.

## Safety of this repository migration

- The source modules are copied from the active Worker snapshot.
- The D1 schema migration contains schema objects only.
- The seed migration contains gameplay catalogs, story/world content, Official Market catalogs/stock and buyback rules, and premium catalog entries.
- Personal player records, balances, wallets, append-only ledgers, payment transactions, secret values, and analytics events are not copied.
- The initial migrations are intended for a new/local database. The existing production D1 database is already provisioned and seeded; do not apply `0001` or `0002` to that live database.
- P2P and Stars release flags remain OFF.

## Follow-up production code audit — P2P readiness gate

- Detected a deadlocked release control: `isP2PPublicEnabled()` required `p2p_dispute_resolution_ready=true`, but `adminControlUpdate()` did not allow that key. There was no supported admin path to record dispute-resolution readiness.
- Patched the P2P readiness gate so the OWNER role can record `p2p_dispute_resolution_ready`; public P2P still requires the requested public flag, policy approval, moderation readiness, dispute-resolution readiness, and no emergency pause.
- Admin dashboard now reports dispute-resolution readiness and the configured 5% default P2P tax separately.
- A dedicated unit test covers each fail-closed condition.
- Production D1 currently has no P2P users/listings/orders, and `P2P_STAGING_ENABLED=false`; this fix does not open P2P or change player balances.

- This production patch is versioned as application `2.1.16` and will be deployed only after CI passes.


## Production remediation deployed — 2026-11-29

- **Application version:** `2.1.16`
- **Cloudflare Worker version:** `23` (`6084f805-a7b9-4d5a-baee-6d3cde0b155e`)
- **Deployment:** `f84487a9-d289-4bdb-aaa3-e3317c0ade1d`
- **Traffic:** 100% routed to version 23
- **Source verification:** deployed `index.mjs` reports `2.1.16`; `isP2PPublicReady` helper and OWNER-only dispute readiness configuration are present.
- **Live configuration verification:** D1 binding, compatibility date/flags, and existing secret bindings remained present after source-only update. `P2P_STAGING_ENABLED=false` and `STARS_SALES_ENABLED=false` remain unchanged.
- **Post-deploy health evidence:** Cloudflare Observability reported zero active issues and zero error events in the latest one-hour audit window. The latest root-page request in telemetry returned HTTP 200. No request to `/api/health` or Telegram authentication endpoint was observed, so those routes are not marked as live-smoke-tested.
- **Production D1 snapshot:** 0 users, 0 plots, 0 wallets, 0 coin-ledger rows, 0 admin users; 15 Official Market catalog/stock rows remain seeded. P2P listings/orders/escrows/disputes and Stars orders/transactions/entitlements remain empty. No production rows were modified during remediation.
- **CI:** final GitHub run `46227820763` passed; 7 unit tests passed, 0 failed; syntax checks and both local D1 migrations passed.

### Remaining go-live blockers

- A valid `TELEGRAM_BOT_TOKEN` is still missing from Cloudflare Worker secrets. Telegram initData login and Bot API calls cannot be end-to-end tested until it is installed.
- The `admin_users` table remains empty. After installing the Bot Token, verify `OWNER_TELEGRAM_IDS` contains the actual owner Telegram numeric ID, then sign in once to trigger OWNER bootstrap.
- `SUPPORT_CONTACT` remains `@your_support_account` and needs the real support account before public release.
- P2P public and Stars sales remain disabled. Keep them closed until GRD V2.1 policy, dispute, moderation, refund, and payment acceptance checks are completed.

## Follow-up security remediation — database-backed rate limiting

- Production source inspection confirmed that transaction endpoints had idempotency protection but no request-rate limit.
- Added an atomic D1 fixed-window counter keyed by request subject and action class.
- Initial per-minute thresholds: Telegram login 12 per edge IP; gameplay writes 30 per player; Official Market writes 20; social writes 20; admin writes 20; P2P writes 10; authenticated Telegram webhook updates 120 globally after secret verification.
- Rate-limit records older than one hour are removed by the existing 15-minute scheduled task.
- HTTP 429 responses include a retry delay; rate-limit checks happen before any gameplay mutation.
- The additive D1 migration creates only the rate-limit table and its cleanup index. It does not alter player balances, inventories, ledgers, listings, or payments.
- Application version for this patch: `2.1.17`.

## Latest production remediation — 2026-11-29, 2.1.17

- **Application version:** `2.1.17`
- **Cloudflare Worker version:** `24` (`1cdfd9ed-0f93-4836-a863-8222253f3255`)
- **Deployment:** `f35a84da-2096-43a8-9cf6-320e48a9faba`
- **Traffic:** 100% routed to version 24.
- **GitHub head containing deployed source:** `20a92bc268396a2d0c13c8d8385703c5f5fbadad`
- **CI:** run `46239275413` passed. 19 unit tests passed, 0 failed; all source syntax checks and D1 migrations `0001`, `0002`, and `0003` passed locally.
- **Rate-limit D1 migration:** `api_rate_limits` and `idx_api_rate_limits_window_start` were created successfully in production using additive `CREATE ... IF NOT EXISTS` statements. The live SQL upsert was exercised with a temporary audit key: first and second requests were accepted at a test threshold of 2, third was rejected, and the temporary row was deleted.
- **Rate-limit coverage:** login 12/minute/IP; gameplay 30/minute/player; Official Market 20/minute/player; social 20/minute/player; admin 20/minute/player; P2P 10/minute/player; Telegram webhook 120/minute after secret verification. Counters use fixed UTC-aligned windows and are purged by the 15-minute scheduled task after one hour.
- **Post-deploy verification:** Worker version 24 is active at 100%; D1 rate-limit table exists and is empty after audit; Cloudflare Observability returned zero active issues and zero error events in the latest one-hour window.
- **Production D1 remains:** 0 player accounts, 0 admin rows, 0 economy config overrides, 15 Official Market catalog rows and 15 stock rows. The only live data/schema change in this patch is the new empty rate-limit table and index.
- **Flags preserved:** `P2P_STAGING_ENABLED=false`; `STARS_SALES_ENABLED=false`. Existing D1 binding, compatibility settings, and existing secret names remain present.
- **Not yet smoke-tested:** player-authenticated gameplay endpoints and Telegram login/webhook. The production Worker still has no `TELEGRAM_BOT_TOKEN`, and `admin_users` has no OWNER row. No player account was created for testing.
- **Public HTTP direct checks:** Cloudflare connector egress blocks direct requests to the `workers.dev` host; therefore this audit relies on deployment routing, D1 checks, and Cloudflare Observability data rather than claiming an HTTP smoke test against version 24.

## P2P dispute safety gate — follow-up audit

- Deep inspection found that P2P order settlement transfers buyer coins, seller proceeds, and the item atomically at purchase time. The current `adminResolveDispute()` only changes dispute status and writes an audit record; it does not reverse item or coin settlement.
- Therefore `p2p_dispute_resolution_ready=true` is not supportable yet. The admin config endpoint now rejects attempts to mark it ready, even for OWNER.
- Admin resolution actions `RESOLVED_BUYER` and `RESOLVED_SELLER` are rejected until reversible settlement is implemented and tested. `REJECTED` remains available for a dispute that is dismissed without reversing settlement.
- The P2P public gate requires dispute readiness, so this defect keeps public P2P fail-closed. Production flags remain OFF.
- Added endpoint-level unit tests using a database stub that proves these blocked decisions do not write to D1.

## P2P safety patch — application 2.1.18

- The admin API now rejects `p2p_dispute_resolution_ready=true` because settlement reversal is not implemented.
- `RESOLVED_BUYER` and `RESOLVED_SELLER` dispute decisions now return HTTP 409 instead of recording an outcome without returning funds/items. Dismissal as `REJECTED` remains available with audit logging.
- The public P2P readiness gate stays false until an actual escrow hold/reversal implementation and tests are added.
- This source patch is application version `2.1.18`; it is deployed only after CI passes.

## Authentication endpoint status handling — application 2.1.18

- The Telegram auth route now returns HTTP 503 when `TELEGRAM_BOT_TOKEN` or a sufficiently long `SESSION_SECRET` is not configured.
- Invalid, expired, or malformed Telegram `initData` now returns HTTP 401 instead of being misreported as HTTP 500.
- Added Worker-handler integration tests for health version reporting and these authentication response cases.

## Final production deployment — 2026-11-29

- **Application:** `2.1.18`
- **Cloudflare Worker version:** `25` (`5d681992-c38c-46d0-ab5d-45e83ad30a3a`)
- **Deployment:** `c43e8454-f5c9-42f8-a990-41e97812b8c5`
- **Traffic:** 100% version 25.
- **Source commit:** `16424d66c9c54b8c59ff2dd6b235a0b99fca17c5` contains the deployed six modules.
- **CI:** run `46239677315` passed. 26 tests passed, 0 failed; syntax and migrations 0001–0003 passed locally.
- **New auth HTTP semantics:** missing `TELEGRAM_BOT_TOKEN` or weak session secret returns HTTP 503; invalid/expired Telegram initData returns HTTP 401. The Worker route tests cover both cases and the health endpoint.
- **Rate-limit storage:** `api_rate_limits` and its cleanup index exist in production D1; table is empty after successful SQL behavior test.
- **P2P dispute controls:** admin cannot set dispute readiness true; buyer/seller-win decisions return HTTP 409 until settlement reversal exists. Public gate therefore remains closed.
- **Database after deployment:** 0 users, 0 admins, 0 economy overrides, 15 Official Market catalog rows and 15 stock rows; rate-limit table empty. No player or coin data created/changed by this release.
- **Configuration preserved:** D1 binding and compatibility settings present; secret names still only `OWNER_TELEGRAM_IDS`, `SESSION_SECRET`, and `TELEGRAM_WEBHOOK_SECRET`; `TELEGRAM_BOT_TOKEN` still missing. `P2P_STAGING_ENABLED=false` and `STARS_SALES_ENABLED=false`.
- **Observability:** last sampled query around deployment returned zero Worker error events. The connector cannot reach the workers.dev hostname for direct external fetch, so live HTTP smoke testing is not claimed.

## P2P escrow workflow — application 2.1.19

- P2P purchase reserves buyer coins and the selected quantity of the seller item escrow, then creates per-order ITEM and COIN escrow rows. Order status is `PENDING`; buyer inventory and seller proceeds are unchanged before settlement.
- Each order stores tax basis points and a settlement deadline. Default hold is 24 hours; authorized admin configuration can set a 1–7 day window.
- The scheduled handler settles due, undisputed orders atomically. It debits reserved buyer coins, credits seller gross, records tax sink, delivers inventory, updates escrow/order states, and appends coin/inventory ledgers and trade history.
- Disputes can be filed only while a PENDING order is held in escrow. Both escrow assets freeze and order status becomes DISPUTED. Buyer resolution refunds reserved coins and returns item to seller; seller/rejected resolution settles the funds and item. Decision and audit log are committed in the same D1 batch.
- Listing cancel/expiry affects listing-level escrow only (`order_id IS NULL`), preserving pending order escrow.
- Mini App adds P2P order history, settlement deadline, and dispute action. Staging access appears only when the staging flag is enabled.
- Public P2P remains OFF until Telegram policy review, moderation and release approvals.
- Migration `0004_p2p_escrow_settlement.sql` adds tax terms, settlement deadline, and pending-settlement index to `p2p_orders`.

## P2P implementation verification notes

- Bootstrap now passes the runtime environment into the response and includes `stagingEnabled`; the Mini App can distinguish explicitly enabled staging from the public P2P gate.
- P2P escrow settlement writes seller gross ledger balance immediately after the gross credit, and the tax sink ledger records the post-tax balance. A new integration assertion checks the correct balance-after values.
- The 15-minute scheduled settlement loop isolates order failures: an invalid escrow/order logs an error and is retried later without blocking other due orders. D1 batch assertions preserve rollback for each affected order.

## Production deployment — V2.1.19 / Worker version 26

- GitHub commit with deployed source: `a1b02da5126da9b104dbefa4b1fca74b169de7b4`.
- CI run: `46241043113` — success; 30 tests passed, 0 failed; syntax checks passed; D1 migrations `0001` through `0004` passed on the local CI database.
- Cloudflare Worker version: `7ffa7755-3089-406f-935a-b38416f79ff3` (version number `26`).
- Active deployment: `b921b274-e17d-4f8b-b03e-25bbfd366261`; 100% traffic routed to version 26.
- D1 Time Travel bookmark immediately before migration 0004: `00000054-00000000-00005132-a1261fc0f671291c4edca155b0995ca1`.
- Production D1 schema now includes `p2p_orders.tax_bps`, `p2p_orders.settles_at`, and `idx_p2p_orders_pending_settlement`.
- Live data after migration/deploy: 0 users, admins, wallets, coin/inventory ledger rows, P2P listings/orders/escrows/disputes, Stars orders/transactions, and economy config overrides. Official Market catalog and stock seed rows remain present.
- D1 binding, compatibility date/flags and existing secret names preserved. `P2P_STAGING_ENABLED=false`, `STARS_SALES_ENABLED=false`.
- Last post-deploy Observability check: 0 active issues and 0 error events in sampled period. Direct HTTP smoke test against `workers.dev` is unavailable from connector egress; no claim of authenticated live gameplay is made.
- Telegram integration remains blocked: `TELEGRAM_BOT_TOKEN` is absent, `admin_users` is empty, and support contact is still placeholder.


## Follow-up production audit — Worker v26 and D1 market baseline

- Cloudflare Worker is now version **26**, application health version **2.1.19**, with 100% traffic on deployment `b921b274-e17d-4f8b-b03e-25bbfd366261`.
- All five deployed source modules (`index.mjs`, `telegram.mjs`, `web.mjs`, `core.mjs`, `drama.mjs`) were SHA-256 compared against GitHub `main`; all five match exactly.
- Latest GitHub validation run `46241256100` completed successfully: syntax checks, unit tests, and local D1 migrations all passed.
- Cloudflare Observability reports zero active issues. The latest scheduled runs complete with outcome `ok`; their D1 batch, all, and first operations are logged as OK.
- D1 Official Market integrity: 15 catalog entries, 15 stock rows, 9 buyback rules, zero catalog entries missing stock, zero orphan buyback rules. All 15 catalog entries currently have status `AVAILABLE`.
- Production D1 still has zero player users, wallets, plots, inventory, coin-ledger rows, and admin users.
- Seeded eight version-1 economy control records and matching system audit entries: Official Market unpaused; P2P public, policy approval, moderation readiness, dispute readiness, and emergency pause all false; P2P tax 500 bps (5%); settlement hold 86,400 seconds.
- Added idempotent migration `0005_grd_v21_market_baseline.sql` so fresh environments receive the same documented defaults. Production seed and audit entries were written successfully.
- No player balances, catalog prices, stock quantities, or buyback prices were changed. P2P and Stars feature flags remain disabled.
- A direct HTTP smoke request from the Cloudflare connector execution sandbox was blocked by that sandbox's outbound request policy (403); this is not evidence of an application-origin 403. Runtime HTTP smoke remains unverified from this execution environment.

### Remaining owner-dependent launch gates

- Install a valid `TELEGRAM_BOT_TOKEN` as a Worker secret.
- Verify `OWNER_TELEGRAM_IDS` contains the real owner Telegram numeric ID and complete the first owner login/bootstrap; `admin_users` currently has no rows.
- Replace `SUPPORT_CONTACT` with the real support account.
- Complete Telegram webhook, Mini App login, Android gameplay, payment/refund, and policy acceptance tests before public launch.
