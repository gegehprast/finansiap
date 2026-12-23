import { onEvent } from "@core/app"
import type { QueryClient } from "@tanstack/react-query"

/**
 * Engine events (in-process) invalidate React Query caches, and receipt
 * events are re-broadcast to the scan UI.
 */

export type ReceiptEvent = {
  type: "receipt"
  receiptId: string
  status: string
  docType?: string | null
  error?: string | null
}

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
  return onEvent((_userId, event) => {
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
  })
}
