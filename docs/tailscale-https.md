# Tailscale + HTTPS setup

How to reach Finansiap from your phone only over your tailnet, with a real HTTPS certificate. The README has the short version; this explains the moving parts and how to fix them.

Placeholders used below:

| Placeholder | Meaning |
|---|---|
| `100.x.y.z` | this machine's tailnet IP (`tailscale ip -4`) |
| `finance.example.com` | the name the app is served at (`APP_DOMAIN`) |
| `headscale.example.com` | your Headscale server, if you use Headscale instead of Tailscale's hosted server |

Keep your real values in `docs/tailscale-https.local.md`, which git ignores (`*.local.md`).

## How it fits together

```
phone (in tailnet) ── https://finance.example.com
        │  public DNS answers 100.x.y.z, which only tailnet devices can reach
        ▼
finansiap-proxy (Caddy) on 100.x.y.z:443 / :80
        │  compose network, reverse_proxy app:3001
        ▼
finansiap-app on 127.0.0.1:3001 (this machine only)
        │  host.docker.internal:11434
        ▼
Ollama on the host
```

- An A record `finance.example.com` → `100.x.y.z` in public DNS. Anyone can resolve the name, but only tailnet devices can connect.
- Caddy gets a Let's Encrypt certificate through the DNS-01 challenge. It writes a temporary TXT record with your DNS provider's API, so nothing has to be reachable from the internet. Certificates renew on their own.

## Why this way

- **No `tailscale serve` with Headscale.** It needs the control server to issue HTTPS certificates. Tailscale's hosted server does, so with it `tailscale serve --bg 3001` is the simpler option. Headscale doesn't, and the command fails with `error 501 Not Implemented`.
- **HTTPS is needed.** Over plain HTTP these don't work: installing the PWA, the share target, the offline cache, and one-tap paste.
- **No plain HTTP on a `.dev` name.** `.dev` and some other TLDs are HSTS-preloaded, so a name under them can't be used over plain HTTP at all.
- **Fixed propagation wait.** The Caddyfile waits 20 s and then lets Let's Encrypt check the TXT record directly (`propagation_delay 20s`, `propagation_timeout -1`). Caddy's own propagation check can time out on providers whose secondary name servers update slowly.

## Configuration

Set these in `.env`:

```bash
APP_URL=https://finance.example.com
CORS_ORIGIN=https://finance.example.com
APP_BIND=100.x.y.z                  # proxy listens here (443, 80)
# APP_HTTP_BIND=127.0.0.1           # app's plain-HTTP port 3001; default, leave it

COMPOSE_PROFILES=https              # starts the proxy with `bun run up`
APP_DOMAIN=finance.example.com
TLS_MODE=dns
DNS_PLUGIN=github.com/caddy-dns/<provider>   # any module from github.com/caddy-dns
DNS_PROVIDER=<provider>
DNS_API_TOKEN=...                   # a token that can edit the domain's records
```

Files involved:

- `docker-compose.yml`: the `app` and `proxy` services, port bindings, and the fixed network `10.201.0.0/24` (`COMPOSE_SUBNET`).
- `docker/caddy/Dockerfile`: builds Caddy with `DNS_PLUGIN`.
- `docker/caddy/Caddyfile`: the site block and the three TLS modes (`dns`, `internal`, `files`).

## Ports

| Port | Bound to | Who can reach it |
|---|---|---|
| 443, 80 (proxy) | `APP_BIND` (tailnet IP) | tailnet devices |
| 3001 (app) | `APP_HTTP_BIND`, default `127.0.0.1` | this machine only (`tailscale serve`, quick tests) |
| 5433 (Postgres), 6380 (Redis) | `127.0.0.1` | this machine only |

Docker publishes these ports itself, so the host firewall needs no rules for them. The one rule it does need lets the app container reach Ollama on the host:

```bash
sudo ufw allow from 10.201.0.0/24 to any port 11434 proto tcp
```

## Adding a device

1. Install Tailscale on the device and join your tailnet. With Headscale:
   - **Phone:** in the Tailscale app settings, choose to use an alternate server and enter `https://headscale.example.com`.
   - **Linux:** `sudo tailscale up --login-server https://headscale.example.com`.

   Then approve the device on the Headscale server.
2. Open `https://finance.example.com`, then "Add to Home screen" to install the app.

## Troubleshooting

**`bun up` fails with `failed to bind host port 100.x.y.z:...: cannot assign requested address`**

Tailscale isn't connected, so the machine doesn't have its tailnet address. This usually happens after a reboot.

```bash
tailscale status          # "Tailscale is stopped" means this
sudo tailscale up
tailscale ip -4           # should print 100.x.y.z
bun run up
```

Only the proxy depends on Tailscale. The app, Postgres and Redis start without it.

**The site doesn't load on the phone**

- Check that Tailscale is connected on the phone.
- On this machine, `docker compose ps` should show `finansiap-proxy` up on `100.x.y.z:443`.
- Some routers' DNS refuses to return private or CGNAT addresses (DNS rebinding protection). Check with `dig +short finance.example.com`; it should print `100.x.y.z`.

**Certificate problems**

- Read the proxy's log: `docker compose logs proxy`.
- If the DNS token expired or was revoked, put a new one in `DNS_API_TOKEN`, then run `docker compose up -d proxy`.
- If `DNS_PLUGIN` changes, rebuild the proxy image: `docker compose --profile https build proxy`.

**This machine's tailnet IP changes**

Update the A record and `APP_BIND`, then run `bun run up`.
