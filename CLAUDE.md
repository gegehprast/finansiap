# Finansiap — notes for AI agents

Multi-user finance tracker built on the BunKit template. See README.md for the product and architecture.

## Layout

- `apps/backend`: Bun API, `/ws` push channel, inference worker, recurring scheduler. It also serves the built SPA.
  - `src/services/`: business logic. Each area has one module: `transactions`, `wallets`, `reports`, `receipts`, `users`, `prices`, `recurring`.
  - `src/services/inference/`: the Ollama client, extraction schema, prompt, and resolver (extraction → draft).
  - `src/workers/inference-worker.ts`: drains the Redis queue, one job at a time.
  - `src/routes/`: thin HTTP handlers. They validate with Zod, call a service, and map `AppError` → response via `fail()`.
  - `tests/integration/routes/finance.routes.test.ts`: the end-to-end ledger behaviour. Keep it green.
- `apps/frontend`: React PWA.
  - `src/components/TxForm.tsx` is the single form for manual entry, editing and scan confirmation.
  - Global sheets are opened through `useUi()` (`components/app-state.tsx`).
- `packages/shared`: money math (`parseAmount`, `toDecimalString`) and enums used on both sides.
- `packages/server` / `packages/result`: the BunKit framework. This repo owns them now; fixes go in directly.

## Rules

- **Bun only** (`bun`, `bun test`, `bunx`). Run scripts from the repo root (`bun run <script>`).
- **Money is never a float in storage.** Amounts are bigint atomic units (`numeric(78,0)`). Parse and format with `@finansiap/shared`. Floats are only for display and reporting (USD values, charts).
- **Access control goes through wallets.** Every money query must be scoped by `wallet_members` (`services/access.ts`). A transaction is visible only if all of its legs are in the user's wallets.
- **Result pattern at boundaries.** Services return `Result<T, AppError>`. Inside a `dbTry(...)` callback, throwing an `AppError` is allowed and is the way to abort a `db.transaction()`. `dbTry` converts it back into a Result. Don't add Result wrappers to small pure helpers.
- Explicit access modifiers on class members. No `any` (scratch scripts excepted).
- After changing routes, regenerate frontend types: `bun run openapi:generate`.
- After changing schemas: `bun run backend:db:generate`, then `bun run backend:db:migrate`.
- Inference must stay local (Ollama). Don't add calls that send user data to outside services. The only outbound calls are public price feeds (`services/prices.ts`).

## Testing

- `bun run test` runs every workspace from its own directory (plain `bun test` at the root would not load `apps/backend/.env.test`, and the integration tests refuse to run without it). Backend integration tests use `finansiap_test` and Redis db 1 (`apps/backend/.env.test`), and wipe them first.
- Infra must be running: `docker compose up -d postgres redis`.
- Tests never call Ollama. Scan tests only cover upload, dedupe and access.
