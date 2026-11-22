import type { QueryClient } from "@tanstack/react-query"
import { getToken, onTokenChange } from "@/lib/api"

/**
 * WebSocket to /ws. Server events invalidate React Query caches, and receipt
 * events are re-broadcast to the scan UI. Reconnects with backoff.
 */

export type ReceiptEvent = {
  type: "receipt"
  receiptId: string
  status: string
  docType?: string | null
  error?: string | null
}

type ServerEvent =
  | { type: "changed"; scopes: string[] }
  | ReceiptEvent
  | { type: "hello"; userId: string }
  | { type: "pong"; at: number }

const receiptListeners = new Set<(e: ReceiptEvent) => void>()
export function onReceiptEvent(fn: (e: ReceiptEvent) => void): () => void {
  receiptListeners.add(fn)
  return () => receiptListeners.delete(fn)
}

const SCOPE_KEYS: Record<string, string[][]> = {
  transactions: [
    ["transactions"],
    ["transaction"],
    ["summary"],
    ["reports"],
    ["budgets"],
    ["categories"], // usage order
    ["counterparties"], // use counts
    ["platforms"],
    ["recurring", "suggestions"],
  ],
  wallets: [["wallets"], ["wallet"], ["summary"]],
  categories: [["categories"]],
  budgets: [["budgets"]],
  receipts: [["receipts"], ["summary"]],
  recurring: [["recurring"]],
  counterparties: [["counterparties"]],
  settings: [["me"]],
}

export function startRealtime(queryClient: QueryClient): () => void {
  let ws: WebSocket | null = null
  let retry = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let ping: ReturnType<typeof setInterval> | null = null
  let stopped = false

  const connect = () => {
    const token = getToken()
    if (!token || stopped) return
    const proto = location.protocol === "https:" ? "wss" : "ws"
    ws = new WebSocket(
      `${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`,
    )
    ws.onopen = () => {
      // Anything could have changed while we were disconnected.
      if (retry > 0) void queryClient.invalidateQueries()
      retry = 0
      ping = setInterval(
        () =>
          ws?.readyState === WebSocket.OPEN &&
          ws.send(JSON.stringify({ type: "ping", data: {} })),
        25_000,
      )
    }
    ws.onmessage = (msg) => {
      let event: ServerEvent
      try {
        event = JSON.parse(String(msg.data)) as ServerEvent
      } catch {
        return
      }
      if (event.type === "changed") {
        for (const scope of event.scopes) {
          for (const key of SCOPE_KEYS[scope] ?? [])
            void queryClient.invalidateQueries({ queryKey: key })
        }
      } else if (event.type === "receipt") {
        void queryClient.invalidateQueries({
          queryKey: ["receipt", event.receiptId],
        })
        void queryClient.invalidateQueries({ queryKey: ["receipts"] })
        for (const fn of receiptListeners) fn(event)
      }
    }
    ws.onclose = () => {
      if (ping) clearInterval(ping)
      ws = null
      if (stopped) return
      retry++
      timer = setTimeout(connect, Math.min(30_000, 500 * 2 ** retry))
    }
  }

  const unsubToken = onTokenChange((t) => {
    ws?.close()
    if (t) connect()
  })
  const onVisible = () => {
    if (document.visibilityState === "visible" && !ws) {
      if (timer) clearTimeout(timer)
      connect()
    }
  }
  document.addEventListener("visibilitychange", onVisible)
  connect()

  return () => {
    stopped = true
    unsubToken()
    document.removeEventListener("visibilitychange", onVisible)
    if (timer) clearTimeout(timer)
    if (ping) clearInterval(ping)
    ws?.close()
  }
}
