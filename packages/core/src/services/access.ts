import { ForbiddenError, NotFoundError } from "@core/core/errors"
import { accounts, walletMembers } from "@core/db/schemas"
import type { DbOrTx } from "@core/db/try"
import type { WalletRole } from "@finansiap/shared"
import { and, eq, inArray } from "drizzle-orm"

/**
 * Wallet access rules. Every user-visible money row hangs off a wallet, and a
 * user sees a wallet only through wallet_members.
 *   owner  — everything, incl. sharing and deleting
 *   editor — add/edit transactions
 *   viewer — read only
 */
export async function walletRoles(
  db: DbOrTx,
  userId: string,
): Promise<Map<string, WalletRole>> {
  const rows = await db
    .select({ walletId: walletMembers.walletId, role: walletMembers.role })
    .from(walletMembers)
    .where(eq(walletMembers.userId, userId))
  return new Map(rows.map((r) => [r.walletId, r.role]))
}

export async function accessibleWalletIds(
  db: DbOrTx,
  userId: string,
): Promise<string[]> {
  return [...(await walletRoles(db, userId)).keys()]
}

export function canEdit(role: WalletRole | undefined): boolean {
  return role === "owner" || role === "editor"
}

/** Throws NotFound (not visible) or Forbidden (read-only). */
export async function assertWalletRole(
  db: DbOrTx,
  userId: string,
  walletId: string,
  need: "view" | "edit" | "owner",
): Promise<WalletRole> {
  const [row] = await db
    .select({ role: walletMembers.role })
    .from(walletMembers)
    .where(
      and(
        eq(walletMembers.walletId, walletId),
        eq(walletMembers.userId, userId),
      ),
    )
  if (!row) throw new NotFoundError("Wallet not found")
  if (need === "edit" && !canEdit(row.role)) {
    throw new ForbiddenError("You have read-only access to this wallet")
  }
  if (need === "owner" && row.role !== "owner") {
    throw new ForbiddenError("Only the wallet owner can do this")
  }
  return row.role
}

/**
 * Resolve account ids to their wallets and check the user can edit all of them.
 * Returns accountId -> walletId.
 */
export async function assertAccountsEditable(
  db: DbOrTx,
  userId: string,
  accountIds: string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(accountIds)]
  if (unique.length === 0) return new Map()
  const rows = await db
    .select({ id: accounts.id, walletId: accounts.walletId })
    .from(accounts)
    .where(inArray(accounts.id, unique))
  if (rows.length !== unique.length)
    throw new NotFoundError("Account not found")
  const roles = await walletRoles(db, userId)
  for (const row of rows) {
    const role = roles.get(row.walletId)
    if (!role) throw new NotFoundError("Account not found")
    if (!canEdit(role)) {
      throw new ForbiddenError("You have read-only access to this wallet")
    }
  }
  return new Map(rows.map((r) => [r.id, r.walletId]))
}
