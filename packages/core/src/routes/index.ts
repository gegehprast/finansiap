// Every route the app calls, registered with BunKit's route registry.
// The app dispatches requests to them in-process (see src/app.ts).
import "@core/routes/me.routes"
import "@core/routes/settings.routes"
import "@core/routes/backup.routes"
import "@core/routes/wallets.routes"
import "@core/routes/transactions.routes"
import "@core/routes/receipts.routes"
import "@core/routes/counterparties.routes"
