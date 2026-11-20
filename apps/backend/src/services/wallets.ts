import { err, ok, type Result } from "@bunkit/result"
import {
  toDecimalString,
  WALLET_ROLES,
  WALLET_TYPES,
  type WalletRole,
} from "@finansiap/shared"
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import {
  type AppError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/core/errors"
import {
  accounts,
  assets,
  postings,
  transactions,
  users,
  walletMembers,
  wallets,
} from "@/db/schemas"
import { type DbOrTx, dbTry, type Tx } from "@/db/try"
import { assertWalletRole, walletRoles } from "@/services/access"
import { notifyWalletMembers, publishToUser } from "@/services/events"
import { latestPrices, type PriceMap } from "@/services/prices"
import { createTransactionInTx } from "@/services/transactions"

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const Last4 = z
  .string()
  .trim()
  .regex(/^\d{4}$/, "Four digits")

export const WalletInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    type: z.enum(WALLET_TYPES),
    icon: z.string().max(20).nullish(),
    color: z.string().max(20).nullish(),
    institution: z.string().trim().max(100).nullish(),
    address: z.string().trim().max(200).nullish(),
    network: z.string().trim().max(50).nullish(),
    cardLast4: z.array(Last4).max(10).optional(),
    note: z.string().max(2000).nullish(),
    sortOrder: z.number().int().optional(),
  })
  .meta({ id: "WalletInput" })

export const CreateWalletSchema = WalletInputSchema.extend({
  /** Assets held, with optional opening balances. */
  holdings: z
    .array(
      z.object({
        assetCode: z.string().trim().min(1).max(20),
        openingBalance: z.string().trim().optional(),
      }),
    )
    .min(1)
    .max(100),
}).meta({ id: "CreateWalletInput" })

export const AccountSchema = z.object({
  id: z.string(),
  assetId: z.string(),
  assetCode: z.string(),
  assetName: z.string(),
  assetKind: z.string(),
  decimals: z.number(),
  balance: z.string(),
  usdPrice: z.number().nullable(),
  usdValue: z.number().nullable(),
  archived: z.boolean(),
})

export const WalletSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    type: z.enum(WALLET_TYPES),
    icon: z.string().nullable(),
    color: z.string().nullable(),
    institution: z.string().nullable(),
    address: z.string().nullable(),
    network: z.string().nullable(),
    cardLast4: z.array(z.string()),
    note: z.string().nullable(),
    archived: z.boolean(),
    sortOrder: z.number(),
    role: z.enum(WALLET_ROLES),
    memberCount: z.number(),
    accounts: z.array(AccountSchema),
    totalUsd: z.number(),
    hasUnpricedAssets: z.boolean(),
  })
  .meta({ id: "Wallet" })

export type WalletDto = z.infer<typeof WalletSchema>

export const MemberSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role: z.enum(WALLET_ROLES),
})

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

/** accountId -> atomic balance (non-deleted transactions only). */
export async function balancesByAccount(
  db: DbOrTx,
  accountIds: string[],
): Promise<Map<string, bigint>> {
  if (accountIds.length === 0) return new Map()
  const rows = await db
    .select({
      accountId: postings.accountId,
      total: sql<string>`coalesce(sum(${postings.amount}), 0)::text`,
    })
    .from(postings)
    .innerJoin(transactions, eq(transactions.id, postings.transactionId))
    .where(
      and(
        inArray(postings.accountId, accountIds),
        isNull(transactions.deletedAt),
      ),
    )
    .groupBy(postings.accountId)
  return new Map(rows.map((r) => [r.accountId, BigInt(r.total)]))
}

async function buildWalletDtos(
  db: DbOrTx,
  walletRows: Array<typeof wallets.$inferSelect>,
  roles: Map<string, WalletRole>,
  prices: PriceMap,
): Promise<WalletDto[]> {
  if (walletRows.length === 0) return []
  const ids = walletRows.map((w) => w.id)
  const accountRows = await db
    .select({ account: accounts, asset: assets })
    .from(accounts)
    .innerJoin(assets, eq(assets.id, accounts.assetId))
    .where(inArray(accounts.walletId, ids))
    .orderBy(asc(accounts.createdAt))
  const balances = await balancesByAccount(
    db,
    accountRows.map((r) => r.account.id),
  )
  const memberCounts = await db
    .select({
      walletId: walletMembers.walletId,
      n: sql<number>`count(*)::int`,
    })
    .from(walletMembers)
    .where(inArray(walletMembers.walletId, ids))
    .groupBy(walletMembers.walletId)
  const countBy = new Map(memberCounts.map((m) => [m.walletId, m.n]))

  return walletRows.map((w) => {
    let totalUsd = 0
    let hasUnpriced = false
    const accts = accountRows
      .filter((r) => r.account.walletId === w.id)
      .map(({ account, asset }) => {
        const balance = balances.get(account.id) ?? 0n
        const price = prices.get(asset.id) ?? null
        const units = Number(toDecimalString(balance, asset.decimals))
        const usdValue = price === null ? null : units * price
        if (usdValue !== null) totalUsd += usdValue
        else if (balance !== 0n) hasUnpriced = true
        return {
          id: account.id,
          assetId: asset.id,
          assetCode: asset.code,
          assetName: asset.name,
          assetKind: asset.kind,
          decimals: asset.decimals,
          balance: toDecimalString(balance, asset.decimals),
          usdPrice: price,
          usdValue,
          archived: account.archived,
        }
      })
    return {
      id: w.id,
      name: w.name,
      type: w.type,
      icon: w.icon,
      color: w.color,
      institution: w.institution,
      address: w.address,
      network: w.network,
      cardLast4: w.cardLast4,
      note: w.note,
      archived: w.archived,
      sortOrder: w.sortOrder,
      role: roles.get(w.id) ?? "viewer",
      memberCount: countBy.get(w.id) ?? 1,
      accounts: accts,
      totalUsd,
      hasUnpricedAssets: hasUnpriced,
    }
  })
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function listWallets(
  userId: string,
  options: { includeArchived?: boolean } = {},
): Promise<Result<WalletDto[], AppError>> {
  const prices = await latestPrices()
  if (prices.isErr()) return err(prices.error)
  return dbTry(async (db) => {
    const roles = await walletRoles(db, userId)
    if (roles.size === 0) return []
    const rows = await db
      .select()
      .from(wallets)
      .where(
        and(
          inArray(wallets.id, [...roles.keys()]),
          options.includeArchived ? undefined : eq(wallets.archived, false),
        ),
      )
      .orderBy(asc(wallets.sortOrder), asc(wallets.createdAt))
    return buildWalletDtos(db, rows, roles, prices.value)
  }, "Failed to list wallets")
}

export async function getWallet(
  userId: string,
  walletId: string,
): Promise<Result<WalletDto, AppError>> {
  const prices = await latestPrices()
  if (prices.isErr()) return err(prices.error)
  return dbTry(async (db) => {
    await assertWalletRole(db, userId, walletId, "view")
    const roles = await walletRoles(db, userId)
    const rows = await db.select().from(wallets).where(eq(wallets.id, walletId))
    const [dto] = await buildWalletDtos(db, rows, roles, prices.value)
    if (!dto) throw new NotFoundError("Wallet not found")
    return dto
  }, "Failed to load wallet")
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function assetByCode(db: DbOrTx, code: string) {
  const [asset] = await db
    .select()
    .from(assets)
    .where(eq(assets.code, code.trim().toUpperCase()))
  if (!asset) {
    throw new ValidationError(`Unknown asset ${code}`, [
      { field: "assetCode", message: `Unknown asset ${code}. Add it first.` },
    ])
  }
  return asset
}

async function ensureAccount(
  tx: Tx,
  walletId: string,
  assetId: string,
): Promise<string> {
  const [existing] = await tx
    .select({ id: accounts.id, archived: accounts.archived })
    .from(accounts)
    .where(and(eq(accounts.walletId, walletId), eq(accounts.assetId, assetId)))
  if (existing) {
    if (existing.archived) {
      await tx
        .update(accounts)
        .set({ archived: false })
        .where(eq(accounts.id, existing.id))
    }
    return existing.id
  }
  const [created] = await tx
    .insert(accounts)
    .values({ walletId, assetId })
    .returning({ id: accounts.id })
  if (!created) throw new Error("Failed to create account")
  return created.id
}

export async function createWallet(
  userId: string,
  input: z.infer<typeof CreateWalletSchema>,
): Promise<Result<WalletDto, AppError>> {
  const created = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        const [wallet] = await tx
          .insert(wallets)
          .values({
            name: input.name,
            type: input.type,
            icon: input.icon ?? null,
            color: input.color ?? null,
            institution: input.institution ?? null,
            address: input.address ?? null,
            network: input.network ?? null,
            cardLast4: input.cardLast4 ?? [],
            note: input.note ?? null,
            sortOrder: input.sortOrder ?? 0,
            createdBy: userId,
          })
          .returning()
        if (!wallet) throw new Error("Failed to create wallet")
        await tx
          .insert(walletMembers)
          .values({ walletId: wallet.id, userId, role: "owner" })

        for (const holding of input.holdings) {
          const asset = await assetByCode(tx, holding.assetCode)
          const accountId = await ensureAccount(tx, wallet.id, asset.id)
          const opening = holding.openingBalance?.trim()
          if (opening && Number(opening) !== 0) {
            await createTransactionInTx(tx, userId, {
              kind: "adjustment",
              accountId,
              amount: opening,
              description: "Opening balance",
              origin: "manual",
            })
          }
        }
        return wallet.id
      }),
    "Failed to create wallet",
  )
  if (created.isErr()) return err(created.error)
  publishToUser(userId, {
    type: "changed",
    scopes: ["wallets", "transactions"],
  })
  return getWallet(userId, created.value)
}

export async function updateWallet(
  userId: string,
  walletId: string,
  input: Partial<z.infer<typeof WalletInputSchema>> & { archived?: boolean },
): Promise<Result<WalletDto, AppError>> {
  const result = await dbTry(async (db) => {
    await assertWalletRole(db, userId, walletId, "edit")
    await db
      .update(wallets)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(wallets.id, walletId))
  }, "Failed to update wallet")
  if (result.isErr()) return err(result.error)
  void notifyWalletMembers([walletId], ["wallets"])
  return getWallet(userId, walletId)
}

export async function deleteWallet(
  userId: string,
  walletId: string,
): Promise<Result<void, AppError>> {
  const members = await dbTry(async (db) => {
    await assertWalletRole(db, userId, walletId, "owner")
    const rows = await db
      .select({ userId: walletMembers.userId })
      .from(walletMembers)
      .where(eq(walletMembers.walletId, walletId))
    return rows.map((r) => r.userId)
  }, "Failed to delete wallet")
  if (members.isErr()) return err(members.error)

  const result = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        const accountIds = (
          await tx
            .select({ id: accounts.id })
            .from(accounts)
            .where(eq(accounts.walletId, walletId))
        ).map((a) => a.id)
        if (accountIds.length > 0) {
          // Remove every transaction touching this wallet. Transfers to other
          // wallets disappear too, so the UI asks for confirmation first.
          const txIds = (
            await tx
              .selectDistinct({ id: postings.transactionId })
              .from(postings)
              .where(inArray(postings.accountId, accountIds))
          ).map((r) => r.id)
          if (txIds.length > 0) {
            await tx.delete(transactions).where(inArray(transactions.id, txIds))
          }
        }
        await tx.delete(wallets).where(eq(wallets.id, walletId))
      }),
    "Failed to delete wallet",
  )
  if (result.isErr()) return err(result.error)
  for (const id of members.value) {
    publishToUser(id, { type: "changed", scopes: ["wallets", "transactions"] })
  }
  return ok(undefined)
}

export async function addAccount(
  userId: string,
  walletId: string,
  assetCode: string,
  openingBalance?: string,
): Promise<Result<WalletDto, AppError>> {
  const result = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        await assertWalletRole(tx, userId, walletId, "edit")
        const asset = await assetByCode(tx, assetCode)
        const accountId = await ensureAccount(tx, walletId, asset.id)
        if (openingBalance && Number(openingBalance) !== 0) {
          await createTransactionInTx(tx, userId, {
            kind: "adjustment",
            accountId,
            amount: openingBalance,
            description: "Opening balance",
          })
        }
      }),
    "Failed to add asset",
  )
  if (result.isErr()) return err(result.error)
  void notifyWalletMembers([walletId], ["wallets", "transactions"])
  return getWallet(userId, walletId)
}

export async function setAccountArchived(
  userId: string,
  accountId: string,
  archived: boolean,
): Promise<Result<void, AppError>> {
  const result = await dbTry(async (db) => {
    const [account] = await db
      .select({ walletId: accounts.walletId })
      .from(accounts)
      .where(eq(accounts.id, accountId))
    if (!account) throw new NotFoundError("Account not found")
    await assertWalletRole(db, userId, account.walletId, "edit")
    await db
      .update(accounts)
      .set({ archived })
      .where(eq(accounts.id, accountId))
    return account.walletId
  }, "Failed to update account")
  if (result.isErr()) return err(result.error)
  void notifyWalletMembers([result.value], ["wallets"])
  return ok(undefined)
}

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

export async function listMembers(
  userId: string,
  walletId: string,
): Promise<Result<Array<z.infer<typeof MemberSchema>>, AppError>> {
  return dbTry(async (db) => {
    await assertWalletRole(db, userId, walletId, "view")
    return db
      .select({
        userId: users.id,
        email: users.email,
        name: users.name,
        role: walletMembers.role,
      })
      .from(walletMembers)
      .innerJoin(users, eq(users.id, walletMembers.userId))
      .where(eq(walletMembers.walletId, walletId))
      .orderBy(asc(walletMembers.createdAt))
  }, "Failed to list members")
}

export async function shareWallet(
  userId: string,
  walletId: string,
  email: string,
  role: WalletRole,
): Promise<Result<void, AppError>> {
  const result = await dbTry(async (db) => {
    await assertWalletRole(db, userId, walletId, "owner")
    const [target] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(sql`lower(${users.email})`, email.trim().toLowerCase()))
    if (!target) {
      throw new NotFoundError(
        "No user with that email. Invite them to Finansiap first.",
      )
    }
    if (target.id === userId) {
      throw new ConflictError("You already own this wallet")
    }
    await db
      .insert(walletMembers)
      .values({ walletId, userId: target.id, role })
      .onConflictDoUpdate({
        target: [walletMembers.walletId, walletMembers.userId],
        set: { role },
      })
    return target.id
  }, "Failed to share wallet")
  if (result.isErr()) return err(result.error)
  void notifyWalletMembers(
    [walletId],
    ["wallets", "transactions"],
    [result.value],
  )
  return ok(undefined)
}

export async function removeMember(
  userId: string,
  walletId: string,
  memberId: string,
): Promise<Result<void, AppError>> {
  const result = await dbTry(async (db) => {
    // Owners remove anyone; members can remove themselves (leave).
    if (memberId !== userId) {
      await assertWalletRole(db, userId, walletId, "owner")
    }
    const owners = await db
      .select({ userId: walletMembers.userId })
      .from(walletMembers)
      .where(
        and(
          eq(walletMembers.walletId, walletId),
          eq(walletMembers.role, "owner"),
        ),
      )
    if (owners.length === 1 && owners[0]?.userId === memberId) {
      throw new ConflictError("A wallet needs at least one owner")
    }
    await db
      .delete(walletMembers)
      .where(
        and(
          eq(walletMembers.walletId, walletId),
          eq(walletMembers.userId, memberId),
        ),
      )
  }, "Failed to remove member")
  if (result.isErr()) return err(result.error)
  publishToUser(memberId, {
    type: "changed",
    scopes: ["wallets", "transactions"],
  })
  void notifyWalletMembers([walletId], ["wallets"])
  return ok(undefined)
}
