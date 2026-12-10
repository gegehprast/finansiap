# Finansiap

A multi-user finance tracker that reads receipts with a model running on your own machine.

- **Every wallet:** cash, bank accounts, e-wallets, credit cards, loans, and crypto addresses with one balance per token.
- **Scan anything:** camera photo, screenshot, PDF, pasted text or email, or a file shared from another app. A local vision model (Ollama) extracts the merchant, amount, date, items and payment method, then matches them to your wallets and categories.
- **Confirm before saving:** every scan opens a prefilled form. Uncertain fields are marked **check**. Choose **Save**, or **Save & flag** to fix it later from the review inbox.
- **Balance screenshots:** scan an exchange or wallet screen and the app shows the difference per token, then reconciles in one tap. It never connects to a chain.
- **Minimal taps:** quick add (`coffee 35k gopay`), paste or drop a receipt anywhere, hold **+** to open the camera, undo instead of confirm dialogs.

Also included:
- Shared wallets (owner / editor / viewer) and invite-only sign-up
- Budgets, recurring transactions, reports, search, CSV export
- Real-time sync between devices
- Installable PWA with a share target
- Dark mode

Built on [BunKit](https://github.com/gegehprast/bunkit): Bun, a custom type-safe HTTP/WS framework, Drizzle + Postgres, React 19 + Tailwind 4.

## Run it

You need Docker and [Ollama](https://ollama.com) with a vision model:

```bash
ollama pull qwen3.5:4b               # ~3.3 GB; vision + (disabled) thinking
cp .env.example .env                 # then fill in the secrets (see below)
bun run up                           # postgres + redis + app
```

Open http://127.0.0.1:3001. The first account you create becomes the admin. Invite others from **More → Users & invites**.

Generate the secrets with `openssl rand -base64 48`.

### Firewalls (ufw / firewalld)

The app container reaches Ollama on the host at `host.docker.internal:11434`. If a host firewall blocks Docker's bridge, allow the app network (fixed at `10.201.0.0/24`, see `COMPOSE_SUBNET`):

```bash
sudo ufw allow from 10.201.0.0/24 to any port 11434 proto tcp
```

### Phone access over Tailscale

The app's port 3001 is published on 127.0.0.1 only. The recommended setup is the HTTPS proxy below on your Tailscale IP. For a quick plain-HTTP test, publish port 3001 on the Tailscale IP in `.env` instead, so only devices in your tailnet can reach it:

```bash
APP_HTTP_BIND=100.x.y.z    # your machine's Tailscale IP (tailscale ip -4)
```

Then open `http://100.x.y.z:3001` on the phone. Docker publishes the port itself, so no firewall rule for 3001 is needed.

Over plain HTTP everything works except installing the app, the share target, the offline cache and one-tap paste (they need HTTPS).

### HTTPS

`tailscale serve --bg 3001` works if your control server issues certificates (Tailscale does; Headscale doesn't). Otherwise use the bundled Caddy proxy (compose profile `https`). It listens on `APP_BIND:443` (set `APP_BIND` to your Tailscale IP) and talks to the app over the compose network. It gets a certificate in one of three ways (`TLS_MODE`), and [docs/tailscale-https.md](docs/tailscale-https.md) walks through the whole setup:

- `dns`: automatic Let's Encrypt certificates through the DNS-01 challenge. Caddy writes a temporary TXT record with your DNS provider's API, so nothing has to be reachable from the internet. The provider is configuration, not code: `DNS_PLUGIN` is any module from [caddy-dns](https://github.com/caddy-dns), `DNS_PROVIDER` its name, `DNS_API_TOKEN` a token that can edit the domain's records.
- `internal`: Caddy's private CA. Install its root certificate on each device once.
- `files`: your own `certs/cert.pem` and `certs/key.pem`.

Setup for `dns`:

1. Add an A record `APP_DOMAIN` → your Tailscale IP. Only tailnet devices can connect to it.
2. Fill in the HTTPS block of `.env` (see `.env.example`) and set `COMPOSE_PROFILES=https`.
3. `bun run rebuild`, then open `https://APP_DOMAIN`. Set `APP_URL` and `CORS_ORIGIN` to it once it works.

## Develop

```bash
bun install
bun run dev        # postgres + redis in Docker, API on :3001 with hot reload, Vite on :5173
```

Open http://localhost:5173. The dev server proxies `/api`, `/auth` and `/ws` to the backend, and accepts `*.ts.net` hosts, so `tailscale serve 5173` also works for testing on a phone.

`bun run dev` stops the `app` container first, because both use port 3001.

| Command | What it does |
|---|---|
| `bun run dev` | Infra + backend + frontend with reload |
| `bun run up` / `down` / `logs` | Start / stop / follow the full Docker stack (builds only if no image exists) |
| `bun run rebuild` | Rebuild the app image and restart it, after changing code |
| `bun run test` | All tests (backend integration tests use the `finansiap_test` database and refuse to run against anything else) |
| `bun run typecheck` | Backend, frontend and shared |
| `bun run backend:db:generate` | Create a migration after changing `apps/backend/src/db/schemas` |
| `bun run backend:db:migrate` | Apply migrations to the dev and test databases |
| `bun run openapi:generate` | Regenerate frontend API types after changing routes |

Backend env files live in `apps/backend/.env.local` (dev) and `.env.test` (tests). Both are gitignored; see `apps/backend/.env.example` for the variables.

## How it works

```
apps/backend     Bun API, /ws push channel, inference worker, scheduler; serves the built SPA
apps/frontend    React PWA (TanStack Query, wouter, Tailwind)
packages/shared  Money math (bigint atomic units) and shared enums
packages/server  @bunkit/server (HTTP/WS framework)
packages/result  Result<T, E>
```

**Ledger.** A transaction has one or more *postings* (legs) on *accounts*, where an account is one asset in one wallet. An expense is one negative leg. A transfer is −X / +X, plus an optional fee leg. An exchange moves between two assets. Amounts are integers in the asset's smallest unit (`numeric(78,0)`), so an 18-decimal token balance is exact.

**Currencies.** USD is the system-wide pivot. Each posting stores its USD value at the time it happened. Your display currency (set in Profile) converts at the latest rate. An amount that's already in your display currency is shown exactly. Fiat rates come from open.er-api.com and crypto prices from CoinGecko, refreshed hourly. Only public prices are fetched; your data never leaves the server. You can also set a manual price per asset.

**Scans.**
1. The upload is stored.
2. A job goes on a Redis queue.
3. The worker sends the images and text to Ollama with a JSON schema (constrained output). The prompt includes your wallet names, categories and today's date.
4. The answer is checked:
   - Do the items add up to the total? If not, the model gets one retry.
   - Were thousands separators read as decimals (IDR "68.200" → 68.2)? If so, the amounts are rescaled.
5. A resolver matches the payment to a wallet: card last-4, then provider name, then the merchant's last wallet, then cash, then the most recent wallet. The merchant's category comes from its history or the model's guess.
6. The draft is pushed to your devices over the WebSocket.

When you save, merchant aliases and categories are learned, and your corrections are recorded per scan.

PDFs are rendered to images in the browser (pdf.js) because the local model reads images, not PDFs.

## Configuration

| Variable | Default | |
|---|---|---|
| `OLLAMA_URL` | `http://host.docker.internal:11434` | Where Ollama runs |
| `OLLAMA_MODEL` | `qwen3.5:4b` | Any Ollama vision model. `qwen3-vl:8b-instruct` reads messy photos better but needs ~2x the VRAM |
| `OLLAMA_KEEP_ALIVE` | `5m` | How long the model stays in VRAM after a scan |
| `ALLOW_SIGNUP` | `false` | `true` lets anyone register without an invite |
| `FX_DISABLED` | `false` | Disable price fetching (offline / tests) |
| `APP_BIND` | `127.0.0.1` | Published address in bridge mode |
