// HTTP routes
import "@/routes/health.routes"
import "@/routes/docs.routes"
import "@/routes/auth.routes"
import "@/routes/wallets.routes"
import "@/routes/transactions.routes"
import "@/routes/receipts.routes"
import "@/routes/counterparties.routes"

// WebSocket
import "@/routes/events.websocket"

// SPA + static files (catch-all, keep last)
import "@/routes/static.routes"
