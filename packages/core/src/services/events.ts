import { logger } from "@core/core/logger"
import { getDatabase } from "@core/db/client"
import { walletMembers } from "@core/db/schemas"
import { inArray } from "drizzle-orm"

/**
 * Change events for the UI. The app subscribes with onEvent(); they're
 * cache-invalidation hints, the UI refetches.
 */
export type ServerEvent =
  | { type: "changed"; scopes: ChangeScope[] }
  | {
      type: "receipt"
      receiptId: string
      status: string
      docType?: string | null
      error?: string | null
    }

export type ChangeScope =
  | "transactions"
  | "wallets"
  | "categories"
  | "budgets"
  | "receipts"
  | "recurring"
  | "counterparties"
  | "settings"

type Listener = (userId: string, event: ServerEvent) => void
const listeners = new Set<Listener>()

/** Subscribe to every event; returns the unsubscribe function. */
export function onEvent(fn: Listener): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function publishToUser(userId: string, event: ServerEvent): void {
  for (const fn of listeners) {
    try {
      fn(userId, event)
    } catch (error) {
      logger.debug("event listener failed", { error: String(error) })
    }
  }
}

/** Notify every member of the given wallets. */
export async function notifyWalletMembers(
  walletIds: string[],
  scopes: ChangeScope[],
  alsoUserIds: string[] = [],
): Promise<void> {
  const users = new Set(alsoUserIds)
  const unique = [...new Set(walletIds)]
  if (unique.length > 0) {
    const db = getDatabase()
    if (db.isOk()) {
      try {
        const rows = await db.value
          .select({ userId: walletMembers.userId })
          .from(walletMembers)
          .where(inArray(walletMembers.walletId, unique))
        for (const r of rows) users.add(r.userId)
      } catch (error) {
        logger.debug("notify lookup failed", { error: String(error) })
      }
    }
  }
  for (const id of users) publishToUser(id, { type: "changed", scopes })
}
