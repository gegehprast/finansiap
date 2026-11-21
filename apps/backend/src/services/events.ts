import { inArray } from "drizzle-orm"
import { logger } from "@/core/logger"
import { server } from "@/core/server"
import { getDatabase } from "@/db/client"
import { walletMembers } from "@/db/schemas"

/**
 * Realtime events pushed over /ws. Each user subscribes to `user:<id>`.
 * Clients treat these as cache-invalidation hints and refetch.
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

export function userTopic(userId: string): string {
  return `user:${userId}`
}

export function publishToUser(userId: string, event: ServerEvent): void {
  try {
    server.ws.publish(userTopic(userId), event)
  } catch (error) {
    logger.debug("ws publish failed", { error: String(error) })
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
