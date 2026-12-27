# Finansiap

A personal finance app for Android that works offline. Your data lives in a database on the phone. Receipts are read by a vision model on a server you choose: Ollama on your computer, or any OpenAI-compatible endpoint.

- **Every wallet:** cash, bank accounts, e-wallets, credit cards, loans, and crypto addresses with one balance per token.
- **Scan anything:** camera photo, screenshot, PDF, or pasted text. The model extracts the merchant, amount, date, items and payment method, then the app matches them to your wallets and categories.
- **Confirm before saving:** every scan opens a prefilled form. Uncertain fields are marked **check**. Choose **Save**, or **Save & flag** to fix it later from the review inbox.
- **Balance screenshots:** scan an exchange or wallet screen and the app shows the difference per token, then reconciles in one tap. It never connects to a chain.
- **Minimal taps:** quick add (`coffee 35k gopay`), paste a receipt anywhere, hold **+** to open the camera, undo instead of confirm dialogs.

Also included:
- Budgets (with rollover and pace), recurring transactions (including bills whose amount varies), reports, search, CSV export
- Backup and restore: one `.zip` with everything, to keep safe or to move to another phone
- Dark mode

## Install

Build the APK (needs JDK 21 and the Android SDK):

```bash
bun install
bun run android:release   # → apps/frontend/android/finansiap-<version>.apk
```

Install it with `adb install` or by copying the file to the phone. `bun run android:open` opens the project in Android Studio.

`bun run android:apk` builds a debug APK (`app/build/outputs/apk/debug/app-debug.apk`). It's a separate app, **Finansiap Dev** (`app.finansiap.debug`), with its own data, so it installs next to the release build without touching your real data.

### Signing

Release builds are signed with a key described in `apps/frontend/android/keystore.properties` (git-ignored); the format is in the comment at the top of `apps/frontend/android/app/build.gradle`. To create a key:

```bash
keytool -genkeypair -keystore ~/.android/finansiap-release.jks -storetype PKCS12 \
  -alias finansiap -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Finansiap"
```

Back up the keystore and its password. Android only installs an update over an existing install when both are signed with the same key; with a different key, you have to uninstall first, which deletes the app's data. Export a backup before switching.

### Versions

The version lives in `apps/frontend/package.json`. Bump it before a release: `1.2.3` becomes Android versionCode `10203`, and Android won't install a lower versionCode over a higher one.

## Scanning receipts

Scans need a vision model. Set one in **More → Scanner**:

- **Ollama on your computer.** Run `ollama pull qwen3.5:4b`. Make Ollama listen on the network with `OLLAMA_HOST=0.0.0.0` (for the systemd service: `systemctl edit ollama`, add `Environment="OLLAMA_HOST=0.0.0.0"`, restart). Then enter `http://<computer's address>:11434`, using the computer's address on your own network. The app talks to Ollama's own API, so it can size the context per scan and offload layers when the GPU runs out of memory.
- **Any OpenAI-compatible server** (LM Studio, llama.cpp, vLLM, a hosted API). Enter its base URL ending in `/v1`, the model name and, if it needs one, an API key.

**Test** checks the address and lists the models. Scans taken before a scanner was set up wait, and are read as soon as you save one.

Receipt images go to that server and nowhere else. A server on your own network keeps them private; a cloud service gets a copy of each one.

## Backup and moving

**More → Backup & move.** A backup is one `.zip` with all rows plus receipt photos. **Save to phone** writes it wherever you pick (Downloads, a folder, Drive); **Share** sends it to another app. **Import backup** replaces everything on this phone with a backup. The scanner's API key isn't included.

The app also keeps its last 3 **automatic backups** in its own storage, made at most every 12 hours and before every import. If the data ever fails to open, the error screen offers to restore one. They're deleted with the app, so save a copy elsewhere too.

## Develop

```bash
bun install
bun run dev        # the app in a desktop browser, with the engine and database in the page
```

The browser build is the same app: the database is PGlite in IndexedDB, receipt photos go to IndexedDB too. Clear site data to start over.

| Command | What it does |
|---|---|
| `bun run dev` | Vite dev server |
| `bun run build` | Production web build (`apps/frontend/dist`) |
| `bun run android:sync` | Build and copy into the Android project |
| `bun run android:apk` | Debug APK |
| `bun run android:release` | Signed release APK |
| `bun run test` | All tests. Engine tests run on an in-memory PGlite |
| `bun run typecheck` | Engine, frontend and shared |
| `bun run db:generate` | New migration after changing `packages/core/src/db/schemas` (also bundles it for the app) |
| `bun run openapi:generate` | Regenerate the UI's API types after changing routes |

## How it works

```
apps/frontend      React app (TanStack Query, wouter, Tailwind), wrapped by Capacitor
  android/         The Android project
packages/core      The engine: routes, services, PGlite schema and migrations, scan worker
packages/shared    Money math (bigint atomic units) and shared enums
packages/server    @bunkit/server: route builder and request handling
packages/result    Result<T, E>
```

**Engine.** The app's backend runs inside the app. `packages/core` registers HTTP-style routes and answers them in-process: the UI's API client uses a `fetch` that calls the engine directly, so requests never leave the phone. The database is [PGlite](https://pglite.dev) (Postgres compiled to WebAssembly) stored in the app's IndexedDB. Migrations are bundled into the app and applied on start. Receipt photos are stored in the app's private files (Capacitor Filesystem). Changes are pushed to the UI as in-app events.

**Ledger.** A transaction has one or more *postings* (legs) on *accounts*, where an account is one asset in one wallet. An expense is one negative leg. A transfer is −X / +X, plus an optional fee leg. An exchange moves between two assets. Amounts are integers in the asset's smallest unit (`numeric(78,0)`), so an 18-decimal token balance is exact.

**Currencies.** USD is the pivot. Each posting stores its USD value at the time it happened. Your display currency (set in Profile) converts at the latest rate. Fiat rates come from open.er-api.com and crypto prices from CoinGecko, refreshed hourly when the phone is online; offline, the last prices are used. Only public prices are fetched. You can also set a manual price per asset.

**Scans.**
1. The photo is cropped on the phone and stored.
2. A job goes on the in-app queue.
3. The worker sends the images and text to the scanner with a JSON schema (constrained output). The prompt includes your wallet names, categories and today's date.
4. The answer is checked:
   - Do the items add up to the total? If not, the model gets one retry.
   - Were thousands separators read as decimals (IDR "68.200" → 68.2)? If so, the amounts are rescaled.
5. A resolver matches the payment to a wallet: card last-4, then provider name, then the merchant's last wallet, then cash, then the most recent wallet. The merchant's category comes from its history or the model's guess.

When you save, merchant aliases and categories are learned, and your corrections are recorded per scan. PDFs are rendered to images on the phone (pdf.js).

**Network.** The only calls that leave the phone are the scanner endpoint you set and the public price feeds. On the phone they go through native HTTP, which allows plain-http servers on your own network.

**Backups.** A `.zip` with `manifest.json`, `tables/<name>.json` (each table as Postgres' own JSON, so 78-digit amounts stay exact) and `files/<path>` for photos. Importing replaces every row in one transaction, then the photos. Older backups import into newer versions; columns they don't have get defaults.

## License

[MIT](LICENSE). Third-party code is listed in [THIRD_PARTY.md](THIRD_PARTY.md).
