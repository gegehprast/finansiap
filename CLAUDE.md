# Finansiap: notes for AI agents

Offline personal finance app for Android (Capacitor). The "server" runs inside the app. See README.md for the product and architecture.

## Layout

- `packages/core`: the engine. It used to be the backend and now runs in the app's WebView, and in Bun for tests.
  - `src/app.ts`: `startCore()`, `localFetch()` (answers a `Request` in-process via BunKit's `handleRequest`), `onEvent()`, `onResume()`.
  - `src/routes/`: thin handlers. They validate with Zod, call a service, and map `AppError` → response via `fail()`. The UI calls these paths exactly as if they were HTTP.
  - `src/services/`: business logic, one module per area: `transactions`, `wallets`, `reports`, `receipts`, `users`, `prices`, `recurring`, `settings`, `backup`/`device-backup`.
  - `src/services/inference/`: the scanner client (`client.ts`: Ollama native or OpenAI-compatible, auto-detected), extraction schema, prompt, and resolver (extraction → draft).
  - `src/workers/inference-worker.ts`: drains the in-memory queue, one job at a time. Queued scans are re-queued from the DB on start.
  - `src/db/`: PGlite client and migrator. `migrations.generated.ts` is generated from `drizzle/*.sql`; never edit it.
  - `src/core/redis.ts`: an in-memory stand-in for the few Redis commands used (locks, cache, queue). It isn't Redis.
  - `src/core/net.ts`: `outboundFetch`. The app swaps in native HTTP on the phone. All calls that leave the device go through it.
  - `tests/integration/routes/finance.routes.test.ts`: the end-to-end ledger behaviour, through `localFetch` on an in-memory PGlite. Keep it green.
  - `scripts/export-server.ts`: a one-time export from the old server's Postgres into a backup zip.
- `apps/frontend`: the React UI and the Capacitor wrapper (`android/`, `capacitor.config.ts`).
  - `src/lib/engine.ts`: starts the engine (PGlite at `idb://finansiap`, receipt files via Capacitor Filesystem, native HTTP), and `engineFetch`.
  - `src/lib/api.ts`: the typed openapi-fetch client over `engineFetch`. `appFetch` makes raw requests (multipart, blobs).
  - `src/components/TxForm.tsx` is the single form for manual entry, editing and scan confirmation.
  - Global sheets are opened through `useUi()` (`components/app-state.tsx`).
  - `src/pages/DevicePages.tsx`: the Scanner settings and Backup & move pages.
- `packages/shared`: money math (`parseAmount`, `toDecimalString`) and enums used on both sides.
- `packages/server` / `packages/result`: the BunKit framework. This repo owns them now; fixes go in directly. Only the route builder and request handling are used at runtime; `Bun.serve` is never called.

## Rules

- **Bun only** (`bun`, `bun test`, `bunx`). Run scripts from the repo root (`bun run <script>`).
- **Engine code must run in a browser.** No `Bun.*`, `node:*`, `process` or filesystem in `packages/core/src` (scripts and tests are exempt). Use `crypto.subtle`, `setTimeout`, the `FileStore` in `services/storage.ts`, and `outboundFetch`.
- **Money is never a float in storage.** Amounts are bigint atomic units (`numeric(78,0)`). Parse and format with `@finansiap/shared`. Floats are only for display and reporting (USD values, charts). Backups move rows as Postgres JSON (`json_agg` / `json_populate_recordset`); never route amounts through `JSON.parse`.
- **Single user, no login.** `authMiddleware()` sets `ctx.userId` to the installation's user (`services/users.ts`). Wallet access still goes through `wallet_members` (`services/access.ts`), and imported data keeps those rows.
- **Result pattern at boundaries.** Services return `Result<T, AppError>`. Inside a `dbTry(...)` callback, throwing an `AppError` is allowed and is the way to abort a `db.transaction()`. `dbTry` converts it back into a Result. Don't add Result wrappers to small pure helpers.
- Explicit access modifiers on class members. No `any` (scratch scripts excepted).
- After changing routes, regenerate the UI's types: `bun run openapi:generate`.
- After changing schemas: `bun run db:generate`. This writes the SQL and bundles it into `migrations.generated.ts`. The app migrates itself on start.
- **Data leaves the phone only to:** the scanner endpoint the user configured (receipt images and text, for reading), and public price feeds (`services/prices.ts`). Don't add any other outbound call. Keep the API key out of backups.
- When a backup format change can't be read by older or newer versions, bump `BACKUP_FORMAT` in `services/backup.ts`.

## Testing

- `bun run test` runs every workspace. Engine tests need no infrastructure: each run gets a fresh in-memory PGlite, with background jobs off.
- Tests never call a scanner. Scan tests only cover upload, dedupe and access.
- In-app behaviour: `bun run dev` (desktop browser), or build the debug APK (app ID `app.finansiap.debug`, "Finansiap Dev", separate from the release app's data) and drive the WebView over CDP (`adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`; Playwright's `connectOverCDP` doesn't work with WebViews, so use raw `Runtime.evaluate`).
