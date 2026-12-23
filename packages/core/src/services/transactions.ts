import { err, ok, type Result } from "@bunkit/result"
import {
  type AppError,
  NotFoundError,
  ValidationError,
} from "@core/core/errors"
import {
  accounts,
  assets,
  categories,
  counterparties,
  lineItems,
  postings,
  receipts,
  recurringRules,
  transactions,
  users,
  wallets,
} from "@core/db/schemas"
import { type DbOrTx, dbTry, type Tx } from "@core/db/try"
import {
  assertAccountsEditable,
  canEdit,
  walletRoles,
} from "@core/services/access"
import { upsertCounterparty } from "@core/services/counterparties"
import { notifyWalletMembers, publishToUser } from "@core/services/events"
import { priceOnDay } from "@core/services/prices"
import {
  LINE_KINDS,
  parseAmount,
  TX_KINDS,
  TX_ORIGINS,
  TX_STATUSES,
  type TxKind,
  type TxOrigin,
  type TxStatus,
  toDecimalString,
  type WalletRole,
} from "@finansiap/shared"
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm"
import { z } from "zod"

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const AmountString = z
  .string()
  .trim()
  .regex(/^[+-]?(\d+(\.\d*)?|\.\d+)$/, "Must be a decimal number")

export const LineItemInputSchema = z.object({
  kind: z.enum(LINE_KINDS).optional(),
  name: z.string().trim().min(1).max(200),
  quantity: AmountString.nullish(),
  amount: AmountString,
  categoryId: z.uuid().nullish(),
})

export const TransactionInputSchema = z
  .object({
    kind: z.enum(TX_KINDS),
    occurredAt: z.iso.datetime({ offset: true }).optional(),
    description: z.string().trim().max(500).nullish(),
    counterparty: z.string().trim().max(200).nullish(),
    /** Raw merchant string from a scan, remembered as an alias. */
    counterpartyRaw: z.string().trim().max(200).nullish(),
    /**
     * File under this merchant (e.g. the one a scan matched) instead of
     * looking `counterparty` up by name. `counterparty` stays the label.
     */
    counterpartyId: z.uuid().nullish(),
    /** Marketplace / app it was bought through ("Tokopedia"). */
    platform: z.string().trim().max(60).nullish(),
    categoryId: z.uuid().nullish(),
    note: z.string().max(5000).nullish(),
    tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
    status: z.enum(TX_STATUSES).optional(),
    reviewNote: z.string().max(1000).nullish(),
    origin: z.enum(TX_ORIGINS).optional(),
    receiptId: z.uuid().nullish(),
    /** Source account (expense/transfer/exchange), target (income), adjusted (adjustment). */
    accountId: z.uuid(),
    /** Positive amount, except adjustment where it is the signed delta. */
    amount: AmountString,
    toAccountId: z.uuid().nullish(),
    /** Amount received (exchange or cross-asset transfer). */
    toAmount: AmountString.nullish(),
    /** Fee taken from the source account in its asset. */
    fee: AmountString.nullish(),
    lineItems: z.array(LineItemInputSchema).max(200).optional(),
  })
  .meta({ id: "TransactionInput" })

export type TransactionInput = z.infer<typeof TransactionInputSchema>

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

export const LegSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  walletId: z.string(),
  walletName: z.string(),
  walletType: z.string(),
  assetCode: z.string(),
  decimals: z.number(),
  amount: z.string(),
  usdValue: z.number().nullable(),
  isFee: z.boolean(),
})

export const TransactionSchema = z
  .object({
    id: z.string(),
    kind: z.enum(TX_KINDS),
    occurredAt: z.string(),
    description: z.string().nullable(),
    counterparty: z
      .object({
        id: z.string(),
        /** As written on this transaction. */
        name: z.string(),
        /** The merchant it is filed under. */
        merchant: z.string(),
      })
      .nullable(),
    platform: z.string().nullable(),
    category: z
      .object({
        id: z.string(),
        name: z.string(),
        icon: z.string().nullable(),
        color: z.string().nullable(),
      })
      .nullable(),
    note: z.string().nullable(),
    tags: z.array(z.string()),
    status: z.enum(TX_STATUSES),
    reviewNote: z.string().nullable(),
    origin: z.enum(TX_ORIGINS),
    receiptId: z.string().nullable(),
    createdBy: z.object({ id: z.string(), name: z.string().nullable() }),
    legs: z.array(LegSchema),
    lineItems: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(LINE_KINDS),
        name: z.string(),
        quantity: z.string().nullable(),
        amount: z.string(),
        categoryId: z.string().nullable(),
      }),
    ),
    canEdit: z.boolean(),
    deleted: z.boolean(),
    /** Made by (or replaced the estimate of) this recurring rule. */
    recurringRuleId: z.string().nullable(),
  })
  .meta({ id: "Transaction" })

export type TransactionDto = z.infer<typeof TransactionSchema>

// ---------------------------------------------------------------------------
// Leg building
// ---------------------------------------------------------------------------

interface AccountInfo {
  id: string
  walletId: string
  assetId: string
  code: string
  decimals: number
  manualUsdPrice: string | null
}

interface PlannedLeg {
  account: AccountInfo
  amount: bigint
  isFee: boolean
}

async function loadAccounts(
  db: DbOrTx,
  ids: string[],
): Promise<Map<string, AccountInfo>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .select({
      id: accounts.id,
      walletId: accounts.walletId,
      assetId: accounts.assetId,
      code: assets.code,
      decimals: assets.decimals,
      manualUsdPrice: assets.manualUsdPrice,
    })
    .from(accounts)
    .innerJoin(assets, eq(assets.id, accounts.assetId))
    .where(inArray(accounts.id, [...new Set(ids)]))
  return new Map(rows.map((r) => [r.id, r]))
}

function amountOf(value: string, account: AccountInfo, field: string): bigint {
  const parsed = parseAmount(value, account.decimals, { round: true })
  if (parsed === null) {
    throw new ValidationError(`Invalid ${field}`, [
      { field, message: "Must be a decimal number" },
    ])
  }
  return parsed
}

function positive(value: bigint, field: string): bigint {
  if (value <= 0n) {
    throw new ValidationError(`${field} must be greater than zero`, [
      { field, message: "Must be greater than zero" },
    ])
  }
  return value
}

export function planLegs(
  input: TransactionInput,
  accountsById: Map<string, AccountInfo>,
): PlannedLeg[] {
  const from = accountsById.get(input.accountId)
  if (!from) throw new NotFoundError("Account not found")
  const legs: PlannedLeg[] = []
  const kind: TxKind = input.kind

  switch (kind) {
    case "expense": {
      const amt = positive(amountOf(input.amount, from, "amount"), "amount")
      legs.push({ account: from, amount: -amt, isFee: false })
      break
    }
    case "income": {
      const amt = positive(amountOf(input.amount, from, "amount"), "amount")
      legs.push({ account: from, amount: amt, isFee: false })
      break
    }
    case "transfer":
    case "exchange": {
      if (!input.toAccountId) {
        throw new ValidationError("toAccountId is required", [
          { field: "toAccountId", message: "Required" },
        ])
      }
      const to = accountsById.get(input.toAccountId)
      if (!to) throw new NotFoundError("Destination account not found")
      if (to.id === from.id) {
        throw new ValidationError("Source and destination are the same", [
          { field: "toAccountId", message: "Pick a different account" },
        ])
      }
      const sent = positive(amountOf(input.amount, from, "amount"), "amount")
      let received: bigint
      if (input.toAmount) {
        received = positive(
          amountOf(input.toAmount, to, "toAmount"),
          "toAmount",
        )
      } else if (to.assetId === from.assetId) {
        received = sent
      } else {
        throw new ValidationError(
          "Different currencies: enter the amount received",
          [{ field: "toAmount", message: "Required for different assets" }],
        )
      }
      legs.push({ account: from, amount: -sent, isFee: false })
      legs.push({ account: to, amount: received, isFee: false })
      break
    }
    case "adjustment": {
      const delta = amountOf(input.amount, from, "amount")
      if (delta === 0n) {
        throw new ValidationError("Adjustment cannot be zero", [
          { field: "amount", message: "Cannot be zero" },
        ])
      }
      legs.push({ account: from, amount: delta, isFee: false })
      break
    }
  }

  if (input.fee) {
    const fee = amountOf(input.fee, from, "fee")
    if (fee < 0n) {
      throw new ValidationError("Fee cannot be negative", [
        { field: "fee", message: "Cannot be negative" },
      ])
    }
    if (fee > 0n) legs.push({ account: from, amount: -fee, isFee: true })
  }
  return legs
}

async function usdValueOf(
  db: DbOrTx,
  leg: PlannedLeg,
  day: string,
  cache: Map<string, number | null>,
): Promise<string | null> {
  const key = leg.account.assetId
  if (!cache.has(key)) {
    cache.set(
      key,
      await priceOnDay(
        db,
        {
          id: leg.account.assetId,
          code: leg.account.code,
          manualUsdPrice: leg.account.manualUsdPrice,
        },
        day,
      ),
    )
  }
  const price = cache.get(key)
  if (price === null || price === undefined) return null
  const units = Number(toDecimalString(leg.amount, leg.account.decimals))
  return (units * price).toFixed(8)
}

async function writeLegsAndItems(
  tx: Tx,
  transactionId: string,
  input: TransactionInput,
  legs: PlannedLeg[],
  day: string,
): Promise<void> {
  const priceCache = new Map<string, number | null>()
  const rows = []
  for (const leg of legs) {
    rows.push({
      transactionId,
      accountId: leg.account.id,
      amount: leg.amount.toString(),
      usdValue: await usdValueOf(tx, leg, day, priceCache),
      isFee: leg.isFee,
    })
  }
  await tx.insert(postings).values(rows)

  const mainLeg = legs[0]
  if (input.lineItems && input.lineItems.length > 0 && mainLeg) {
    await tx.insert(lineItems).values(
      input.lineItems.map((item, i) => ({
        transactionId,
        kind: item.kind ?? "item",
        name: item.name,
        quantity: item.quantity ?? null,
        amount: amountOf(
          item.amount.replace(/^-/, ""),
          mainLeg.account,
          `lineItems.${i}.amount`,
        ).toString(),
        categoryId: item.categoryId ?? null,
        sortOrder: i,
      })),
    )
  }
}

async function assertCategory(
  db: DbOrTx,
  userId: string,
  categoryId: string | null | undefined,
): Promise<void> {
  if (!categoryId) return
  const [row] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.userId, userId)))
  if (!row) throw new NotFoundError("Category not found")
}

async function linkReceipt(
  tx: Tx,
  userId: string,
  receiptId: string,
  transactionId: string,
): Promise<void> {
  const [receipt] = await tx
    .select({ id: receipts.id, txIds: receipts.transactionIds })
    .from(receipts)
    .where(and(eq(receipts.id, receiptId), eq(receipts.userId, userId)))
  if (!receipt) throw new NotFoundError("Receipt not found")
  await tx
    .update(receipts)
    .set({
      status: "done",
      transactionIds: [...new Set([...receipt.txIds, transactionId])],
      updatedAt: new Date(),
    })
    .where(eq(receipts.id, receiptId))
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Create a transaction inside an existing db transaction. Returns its id. */
export async function createTransactionInTx(
  tx: Tx,
  userId: string,
  input: TransactionInput,
  extra: { recurringRuleId?: string } = {},
): Promise<{ id: string; walletIds: string[] }> {
  const accountIds = [input.accountId, input.toAccountId].filter(
    (v): v is string => Boolean(v),
  )
  const walletByAccount = await assertAccountsEditable(tx, userId, accountIds)
  await assertCategory(tx, userId, input.categoryId)
  const accountsById = await loadAccounts(tx, accountIds)
  const legs = planLegs(input, accountsById)

  const occurredAt = input.occurredAt ? new Date(input.occurredAt) : new Date()
  const day = occurredAt.toISOString().slice(0, 10)

  let counterpartyId: string | null = null
  if (input.counterparty) {
    counterpartyId = await upsertCounterparty(tx, userId, input.counterparty, {
      id: input.counterpartyId,
      categoryId: input.categoryId,
      accountId:
        input.kind === "expense" || input.kind === "income"
          ? input.accountId
          : null,
      rawAlias: input.counterpartyRaw,
      isNew: true,
    })
  }

  // A real payment to a varying bill's payee replaces its pending estimate.
  const estimate =
    extra.recurringRuleId === undefined && counterpartyId
      ? await pendingEstimate(tx, {
          userId,
          kind: input.kind,
          counterpartyId,
          accountId: input.accountId,
          occurredAt,
        })
      : null
  const walletIds = new Set(walletByAccount.values())
  if (estimate) {
    for (const w of estimate.walletIds) walletIds.add(w)
    await tx.delete(transactions).where(eq(transactions.id, estimate.id))
  }

  const [created] = await tx
    .insert(transactions)
    .values({
      createdBy: userId,
      kind: input.kind,
      occurredAt,
      description: input.description ?? null,
      counterpartyId,
      counterpartyLabel: counterpartyId ? (input.counterparty ?? null) : null,
      platform: input.platform || null,
      categoryId: input.categoryId ?? null,
      note: input.note ?? null,
      tags: input.tags ?? [],
      status: input.status ?? "confirmed",
      reviewNote: input.reviewNote ?? null,
      origin: input.origin ?? "manual",
      receiptId: input.receiptId ?? null,
      recurringRuleId: extra.recurringRuleId ?? estimate?.ruleId ?? null,
    })
    .returning({ id: transactions.id })
  if (!created) throw new Error("Insert returned nothing")

  await writeLegsAndItems(tx, created.id, input, legs, day)
  if (input.receiptId) {
    await linkReceipt(tx, userId, input.receiptId, created.id)
  }
  return { id: created.id, walletIds: [...walletIds] }
}

const ESTIMATE_WINDOW_MS = 7 * 86_400_000

/**
 * The unconfirmed estimate a varying-amount recurring rule entered for this
 * payee, within a week of `occurredAt` and in the same currency, if any.
 * Counterparties belong to one user, so this only matches the user's own.
 */
async function pendingEstimate(
  tx: Tx,
  p: {
    userId: string
    kind: TransactionInput["kind"]
    counterpartyId: string
    accountId: string
    occurredAt: Date
  },
): Promise<{ id: string; ruleId: string; walletIds: string[] } | null> {
  if (p.kind !== "expense" && p.kind !== "income") return null
  const [account] = await tx
    .select({ assetId: accounts.assetId })
    .from(accounts)
    .where(eq(accounts.id, p.accountId))
  if (!account) return null
  const rows = await tx
    .select({
      id: transactions.id,
      ruleId: recurringRules.id,
      walletId: accounts.walletId,
      assetId: accounts.assetId,
      occurredAt: transactions.occurredAt,
    })
    .from(transactions)
    .innerJoin(
      recurringRules,
      eq(recurringRules.id, transactions.recurringRuleId),
    )
    .innerJoin(postings, eq(postings.transactionId, transactions.id))
    .innerJoin(accounts, eq(accounts.id, postings.accountId))
    .where(
      and(
        eq(transactions.counterpartyId, p.counterpartyId),
        eq(transactions.kind, p.kind),
        eq(transactions.status, "needs_review"),
        isNull(transactions.deletedAt),
        eq(recurringRules.requireReview, true),
        eq(recurringRules.userId, p.userId),
        gte(
          transactions.occurredAt,
          new Date(p.occurredAt.getTime() - ESTIMATE_WINDOW_MS),
        ),
        lt(
          transactions.occurredAt,
          new Date(p.occurredAt.getTime() + ESTIMATE_WINDOW_MS),
        ),
      ),
    )
  const sameAsset = rows.filter((r) => r.assetId === account.assetId)
  // The closest one in time.
  sameAsset.sort(
    (a, b) =>
      Math.abs(a.occurredAt.getTime() - p.occurredAt.getTime()) -
      Math.abs(b.occurredAt.getTime() - p.occurredAt.getTime()),
  )
  const pick = sameAsset[0]
  if (!pick) return null
  return {
    id: pick.id,
    ruleId: pick.ruleId,
    walletIds: [
      ...new Set(rows.filter((r) => r.id === pick.id).map((r) => r.walletId)),
    ],
  }
}

export async function createTransaction(
  userId: string,
  input: TransactionInput,
): Promise<Result<TransactionDto, AppError>> {
  const created = await dbTry(
    (db) => db.transaction((tx) => createTransactionInTx(tx, userId, input)),
    "Failed to create transaction",
  )
  if (created.isErr()) return err(created.error)
  void notifyWalletMembers(created.value.walletIds, [
    "transactions",
    "wallets",
    ...(input.receiptId ? (["receipts"] as const) : []),
  ])
  return getTransaction(userId, created.value.id)
}

/** Create several transactions atomically (statement import, reconcile). */
export async function createTransactions(
  userId: string,
  inputs: TransactionInput[],
): Promise<Result<string[], AppError>> {
  const created = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        const out: Array<{ id: string; walletIds: string[] }> = []
        for (const input of inputs) {
          out.push(await createTransactionInTx(tx, userId, input))
        }
        return out
      }),
    "Failed to create transactions",
  )
  if (created.isErr()) return err(created.error)
  void notifyWalletMembers(
    created.value.flatMap((c) => c.walletIds),
    ["transactions", "wallets", "receipts"],
  )
  return ok(created.value.map((c) => c.id))
}

async function walletIdsOfTransaction(
  db: DbOrTx,
  transactionId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ walletId: accounts.walletId })
    .from(postings)
    .innerJoin(accounts, eq(accounts.id, postings.accountId))
    .where(eq(postings.transactionId, transactionId))
  return rows.map((r) => r.walletId)
}

async function assertTransactionEditable(
  db: DbOrTx,
  userId: string,
  transactionId: string,
): Promise<string[]> {
  const [row] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.id, transactionId))
  if (!row) throw new NotFoundError("Transaction not found")
  const walletIds = await walletIdsOfTransaction(db, transactionId)
  const roles = await walletRoles(db, userId)
  if (walletIds.length === 0 || walletIds.some((w) => !roles.has(w))) {
    throw new NotFoundError("Transaction not found")
  }
  const accountRows = await db
    .select({ accountId: postings.accountId })
    .from(postings)
    .where(eq(postings.transactionId, transactionId))
  await assertAccountsEditable(
    db,
    userId,
    accountRows.map((r) => r.accountId),
  )
  return walletIds
}

/** Replace a transaction's content (header + legs + line items). */
export async function updateTransaction(
  userId: string,
  transactionId: string,
  input: TransactionInput,
): Promise<Result<TransactionDto, AppError>> {
  const updated = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        const oldWallets = await assertTransactionEditable(
          tx,
          userId,
          transactionId,
        )
        const accountIds = [input.accountId, input.toAccountId].filter(
          (v): v is string => Boolean(v),
        )
        const walletByAccount = await assertAccountsEditable(
          tx,
          userId,
          accountIds,
        )
        await assertCategory(tx, userId, input.categoryId)
        const accountsById = await loadAccounts(tx, accountIds)
        const legs = planLegs(input, accountsById)
        const occurredAt = input.occurredAt
          ? new Date(input.occurredAt)
          : new Date()

        let counterpartyId: string | null = null
        if (input.counterparty) {
          counterpartyId = await upsertCounterparty(
            tx,
            userId,
            input.counterparty,
            {
              id: input.counterpartyId,
              categoryId: input.categoryId,
              accountId:
                input.kind === "expense" || input.kind === "income"
                  ? input.accountId
                  : null,
              rawAlias: input.counterpartyRaw,
            },
          )
        }

        await tx
          .update(transactions)
          .set({
            kind: input.kind,
            occurredAt,
            description: input.description ?? null,
            counterpartyId,
            counterpartyLabel: counterpartyId
              ? (input.counterparty ?? null)
              : null,
            platform: input.platform || null,
            categoryId: input.categoryId ?? null,
            note: input.note ?? null,
            tags: input.tags ?? [],
            status: input.status ?? "confirmed",
            reviewNote: input.reviewNote ?? null,
            updatedAt: new Date(),
          })
          .where(eq(transactions.id, transactionId))
        await tx
          .delete(postings)
          .where(eq(postings.transactionId, transactionId))
        await tx
          .delete(lineItems)
          .where(eq(lineItems.transactionId, transactionId))
        await writeLegsAndItems(
          tx,
          transactionId,
          input,
          legs,
          occurredAt.toISOString().slice(0, 10),
        )
        // Confirming a re-read scan into the transaction it already made.
        if (input.receiptId) {
          await linkReceipt(tx, userId, input.receiptId, transactionId)
        }
        return [...new Set([...oldWallets, ...walletByAccount.values()])]
      }),
    "Failed to update transaction",
  )
  if (updated.isErr()) return err(updated.error)
  void notifyWalletMembers(updated.value, ["transactions", "wallets"])
  if (input.receiptId)
    publishToUser(userId, { type: "changed", scopes: ["receipts"] })
  return getTransaction(userId, transactionId)
}

/**
 * Confirm a transaction with its real amount (a varying bill's estimate):
 * the main amount changes, everything else stays, and it's no longer flagged.
 */
export async function confirmAmount(
  userId: string,
  transactionId: string,
  amount: string,
): Promise<Result<TransactionDto, AppError>> {
  const current = await getTransaction(userId, transactionId)
  if (current.isErr()) return err(current.error)
  const dto = current.value
  if (dto.kind !== "expense" && dto.kind !== "income")
    return err(new ValidationError("Only expenses and income have one amount"))
  const input = dtoToInput(dto)
  // Line items would no longer add up to the new amount.
  return updateTransaction(userId, transactionId, {
    ...input,
    amount,
    lineItems: [],
    status: "confirmed",
    reviewNote: null,
  })
}

/** Quick status flip (mark reviewed / flag) without resending everything. */
export async function setTransactionStatus(
  userId: string,
  transactionId: string,
  status: TxStatus,
  reviewNote?: string | null,
): Promise<Result<TransactionDto, AppError>> {
  const result = await dbTry(async (db) => {
    const walletIds = await assertTransactionEditable(db, userId, transactionId)
    await db
      .update(transactions)
      .set({
        status,
        reviewNote: status === "confirmed" ? null : (reviewNote ?? null),
        updatedAt: new Date(),
      })
      .where(eq(transactions.id, transactionId))
    return walletIds
  }, "Failed to update status")
  if (result.isErr()) return err(result.error)
  void notifyWalletMembers(result.value, ["transactions"])
  return getTransaction(userId, transactionId)
}

/** Soft delete (undo-able) or restore. */
export async function setTransactionDeleted(
  userId: string,
  transactionId: string,
  deleted: boolean,
): Promise<Result<void, AppError>> {
  const result = await dbTry(async (db) => {
    const walletIds = await assertTransactionEditable(db, userId, transactionId)
    await db
      .update(transactions)
      .set({ deletedAt: deleted ? new Date() : null, updatedAt: new Date() })
      .where(eq(transactions.id, transactionId))
    return walletIds
  }, "Failed to delete transaction")
  if (result.isErr()) return err(result.error)
  void notifyWalletMembers(result.value, ["transactions", "wallets"])
  return ok(undefined)
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

const UUID =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
/** Comma-separated list in a query string ("a,b,c"). */
const commaList = (item: string) =>
  z.string().regex(new RegExp(`^(${item})(,(${item}))*$`), "Invalid list")
const splitList = (v: string | undefined): string[] =>
  v ? [...new Set(v.split(","))] : []

export const TransactionFilterSchema = z.object({
  walletId: z.uuid().optional(),
  /** Several wallets: "id1,id2". */
  walletIds: commaList(UUID).optional(),
  /** Several categories; "none" = uncategorised. */
  categoryIds: commaList(`${UUID}|none`).optional(),
  /** Several kinds: "expense,income". */
  kinds: commaList(TX_KINDS.join("|")).optional(),
  accountId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  counterpartyId: z.uuid().optional(),
  kind: z.enum(TX_KINDS).optional(),
  status: z.enum(TX_STATUSES).optional(),
  origin: z.enum(TX_ORIGINS).optional(),
  q: z.string().trim().max(100).optional(),
  tag: z.string().trim().max(50).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  deleted: z.enum(["true", "false"]).optional(),
  /** Cursor: "<iso occurredAt>|<id>" from the previous page. */
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
})

export type TransactionFilter = z.infer<typeof TransactionFilterSchema>

export async function listTransactions(
  userId: string,
  filter: TransactionFilter,
): Promise<
  Result<{ items: TransactionDto[]; nextCursor: string | null }, AppError>
> {
  return dbTry(async (db) => {
    const roles = await walletRoles(db, userId)
    const walletIds = [...roles.keys()]
    if (walletIds.length === 0) return { items: [], nextCursor: null }
    const pickedWallets = splitList(filter.walletIds)
    const visibleWallets = walletIds.filter(
      (w) =>
        (!filter.walletId || w === filter.walletId) &&
        (pickedWallets.length === 0 || pickedWallets.includes(w)),
    )
    if (visibleWallets.length === 0) return { items: [], nextCursor: null }

    const legFilter: SQL[] = [inArray(accounts.walletId, visibleWallets)]
    if (filter.accountId)
      legFilter.push(eq(postings.accountId, filter.accountId))

    const conditions: SQL[] = [
      sql`EXISTS (SELECT 1 FROM ${postings} INNER JOIN ${accounts} ON ${accounts.id} = ${postings.accountId} WHERE ${postings.transactionId} = ${transactions.id} AND ${and(...legFilter)})`,
      filter.deleted === "true"
        ? isNotNull(transactions.deletedAt)
        : isNull(transactions.deletedAt),
    ]
    if (filter.categoryId)
      conditions.push(eq(transactions.categoryId, filter.categoryId))
    const pickedCategories = splitList(filter.categoryIds)
    if (pickedCategories.length) {
      const ids = pickedCategories.filter((c) => c !== "none")
      const anyOf = or(
        ...(ids.length ? [inArray(transactions.categoryId, ids)] : []),
        ...(pickedCategories.includes("none")
          ? [isNull(transactions.categoryId)]
          : []),
      )
      if (anyOf) conditions.push(anyOf)
    }
    if (filter.counterpartyId) {
      conditions.push(eq(transactions.counterpartyId, filter.counterpartyId))
    }
    if (filter.kind) conditions.push(eq(transactions.kind, filter.kind))
    const pickedKinds = splitList(filter.kinds) as TxKind[]
    if (pickedKinds.length)
      conditions.push(inArray(transactions.kind, pickedKinds))
    if (filter.status) conditions.push(eq(transactions.status, filter.status))
    if (filter.origin) conditions.push(eq(transactions.origin, filter.origin))
    if (filter.tag)
      conditions.push(sql`${filter.tag} = ANY(${transactions.tags})`)
    if (filter.from)
      conditions.push(gte(transactions.occurredAt, new Date(filter.from)))
    if (filter.to)
      conditions.push(lt(transactions.occurredAt, new Date(filter.to)))
    if (filter.q) {
      const like = `%${filter.q.replace(/[%_]/g, "\\$&")}%`
      const qCond = or(
        ilike(transactions.description, like),
        ilike(transactions.note, like),
        ilike(counterparties.name, like),
        ilike(transactions.counterpartyLabel, like),
        ilike(transactions.platform, like),
        ilike(categories.name, like),
        sql`EXISTS (SELECT 1 FROM ${lineItems} WHERE ${lineItems.transactionId} = ${transactions.id} AND ${lineItems.name} ILIKE ${like})`,
      )
      if (qCond) conditions.push(qCond)
    }
    if (filter.cursor) {
      const [at, id] = filter.cursor.split("|")
      if (at && id) {
        conditions.push(
          sql`(${transactions.occurredAt}, ${transactions.id}) < (${new Date(at)}, ${id})`,
        )
      }
    }

    const limit = filter.limit ?? 50
    const rows = await db
      .select({ id: transactions.id, occurredAt: transactions.occurredAt })
      .from(transactions)
      .leftJoin(
        counterparties,
        eq(counterparties.id, transactions.counterpartyId),
      )
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(and(...conditions))
      .orderBy(desc(transactions.occurredAt), desc(transactions.id))
      .limit(limit + 1)

    const page = rows.slice(0, limit)
    const last = page[page.length - 1]
    const nextCursor =
      rows.length > limit && last
        ? `${last.occurredAt.toISOString()}|${last.id}`
        : null
    const items = await loadTransactionDtos(
      db,
      page.map((r) => r.id),
      roles,
    )
    return { items, nextCursor }
  }, "Failed to list transactions")
}

export async function getTransaction(
  userId: string,
  transactionId: string,
): Promise<Result<TransactionDto, AppError>> {
  return dbTry(async (db) => {
    const roles = await walletRoles(db, userId)
    const [dto] = await loadTransactionDtos(db, [transactionId], roles)
    if (!dto) throw new NotFoundError("Transaction not found")
    return dto
  }, "Failed to load transaction")
}

/**
 * Load full DTOs for ids (order preserved). Transactions with any leg outside
 * the user's wallets are dropped.
 */
export async function loadTransactionDtos(
  db: DbOrTx,
  ids: string[],
  roles: Map<string, WalletRole>,
): Promise<TransactionDto[]> {
  if (ids.length === 0) return []
  const headers = await db
    .select({
      tx: transactions,
      cpName: counterparties.name,
      catName: categories.name,
      catIcon: categories.icon,
      catColor: categories.color,
      userName: users.name,
    })
    .from(transactions)
    .leftJoin(
      counterparties,
      eq(counterparties.id, transactions.counterpartyId),
    )
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .innerJoin(users, eq(users.id, transactions.createdBy))
    .where(inArray(transactions.id, ids))

  const legRows = await db
    .select({
      id: postings.id,
      transactionId: postings.transactionId,
      accountId: postings.accountId,
      amount: postings.amount,
      usdValue: postings.usdValue,
      isFee: postings.isFee,
      walletId: wallets.id,
      walletName: wallets.name,
      walletType: wallets.type,
      assetCode: assets.code,
      decimals: assets.decimals,
    })
    .from(postings)
    .innerJoin(accounts, eq(accounts.id, postings.accountId))
    .innerJoin(wallets, eq(wallets.id, accounts.walletId))
    .innerJoin(assets, eq(assets.id, accounts.assetId))
    .where(inArray(postings.transactionId, ids))
    .orderBy(asc(postings.isFee), asc(postings.amount))

  const itemRows = await db
    .select()
    .from(lineItems)
    .where(inArray(lineItems.transactionId, ids))
    .orderBy(asc(lineItems.sortOrder))

  const legsByTx = new Map<string, typeof legRows>()
  for (const leg of legRows) {
    const list = legsByTx.get(leg.transactionId) ?? []
    list.push(leg)
    legsByTx.set(leg.transactionId, list)
  }
  const decimalsByTx = new Map<string, number>()
  for (const [txId, legs] of legsByTx) {
    const main = legs.find((l) => !l.isFee)
    if (main) decimalsByTx.set(txId, main.decimals)
  }

  const byId = new Map<string, TransactionDto>()
  for (const h of headers) {
    const legs = legsByTx.get(h.tx.id) ?? []
    if (legs.length === 0 || legs.some((l) => !roles.has(l.walletId))) continue
    const decimals = decimalsByTx.get(h.tx.id) ?? 2
    byId.set(h.tx.id, {
      id: h.tx.id,
      kind: h.tx.kind,
      occurredAt: h.tx.occurredAt.toISOString(),
      description: h.tx.description,
      counterparty:
        h.tx.counterpartyId && h.cpName
          ? {
              id: h.tx.counterpartyId,
              name: h.tx.counterpartyLabel ?? h.cpName,
              merchant: h.cpName,
            }
          : null,
      platform: h.tx.platform,
      category:
        h.tx.categoryId && h.catName
          ? {
              id: h.tx.categoryId,
              name: h.catName,
              icon: h.catIcon,
              color: h.catColor,
            }
          : null,
      note: h.tx.note,
      tags: h.tx.tags,
      status: h.tx.status,
      reviewNote: h.tx.reviewNote,
      origin: h.tx.origin as TxOrigin,
      receiptId: h.tx.receiptId,
      createdBy: { id: h.tx.createdBy, name: h.userName },
      legs: legs.map((l) => ({
        id: l.id,
        accountId: l.accountId,
        walletId: l.walletId,
        walletName: l.walletName,
        walletType: l.walletType,
        assetCode: l.assetCode,
        decimals: l.decimals,
        amount: toDecimalString(l.amount, l.decimals),
        usdValue: l.usdValue === null ? null : Number(l.usdValue),
        isFee: l.isFee,
      })),
      lineItems: itemRows
        .filter((i) => i.transactionId === h.tx.id)
        .map((i) => ({
          id: i.id,
          kind: i.kind,
          name: i.name,
          quantity: i.quantity === null ? null : String(Number(i.quantity)),
          amount: toDecimalString(i.amount, decimals),
          categoryId: i.categoryId,
        })),
      canEdit: legs.every((l) => canEdit(roles.get(l.walletId))),
      deleted: h.tx.deletedAt !== null,
      recurringRuleId: h.tx.recurringRuleId,
    })
  }
  return ids.map((id) => byId.get(id)).filter((t): t is TransactionDto => !!t)
}

/** Convert a stored DTO back into an input (duplicate / edit forms). */
export function dtoToInput(dto: TransactionDto): TransactionInput {
  const main = dto.legs.filter((l) => !l.isFee)
  const fee = dto.legs.find((l) => l.isFee)
  const neg = main.find((l) => l.amount.startsWith("-"))
  const pos = main.find((l) => !l.amount.startsWith("-"))
  const abs = (s: string) => s.replace(/^-/, "")
  const base = {
    kind: dto.kind,
    occurredAt: dto.occurredAt,
    description: dto.description,
    counterparty: dto.counterparty?.name ?? null,
    counterpartyId: dto.counterparty?.id ?? null,
    platform: dto.platform,
    categoryId: dto.category?.id ?? null,
    note: dto.note,
    tags: dto.tags,
    status: dto.status,
    reviewNote: dto.reviewNote,
    lineItems: dto.lineItems.map((i) => ({
      kind: i.kind,
      name: i.name,
      quantity: i.quantity,
      amount: i.amount,
      categoryId: i.categoryId,
    })),
  }
  if ((dto.kind === "transfer" || dto.kind === "exchange") && neg && pos) {
    return {
      ...base,
      accountId: neg.accountId,
      amount: abs(neg.amount),
      toAccountId: pos.accountId,
      toAmount: pos.amount,
      fee: fee ? abs(fee.amount) : null,
    }
  }
  const leg = main[0] ?? dto.legs[0]
  return {
    ...base,
    accountId: leg?.accountId ?? "",
    amount:
      dto.kind === "adjustment"
        ? (leg?.amount ?? "0")
        : abs(leg?.amount ?? "0"),
    fee: fee ? abs(fee.amount) : null,
  }
}

/** Platforms the user has bought through, most used first (form suggestions). */
export async function listPlatforms(
  userId: string,
): Promise<Result<string[], AppError>> {
  return dbTry(async (db) => {
    const rows = await db
      .select({ name: transactions.platform })
      .from(transactions)
      .where(
        and(
          eq(transactions.createdBy, userId),
          isNull(transactions.deletedAt),
          sql`${transactions.platform} IS NOT NULL`,
        ),
      )
      .groupBy(transactions.platform)
      .orderBy(sql`count(*) DESC`, sql`max(${transactions.occurredAt}) DESC`)
      .limit(30)
    return rows.map((r) => r.name).filter((n): n is string => !!n)
  }, "Failed to list platforms")
}
