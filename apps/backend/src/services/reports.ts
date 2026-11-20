import { err, type Result } from "@bunkit/result"
import { BASE_CURRENCY } from "@finansiap/shared"
import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import { z } from "zod"
import { type AppError, NotFoundError, ValidationError } from "@/core/errors"
import {
  accounts,
  assets,
  budgets,
  categories,
  counterparties,
  postings,
  receipts,
  transactions,
} from "@/db/schemas"
import { type DbOrTx, dbTry } from "@/db/try"
import { accessibleWalletIds } from "@/services/access"
import { publishToUser } from "@/services/events"
import { latestPrices, type PriceMap } from "@/services/prices"
import { getUser } from "@/services/users"
import { listWallets } from "@/services/wallets"

/**
 * Display-currency conversion rule used by every report:
 *   posting in the display currency -> its exact amount
 *   otherwise -> frozen USD value at transaction time / today's display rate
 */
/**
 * USD price of the display currency, or null when unknown (rates not fetched
 * yet / offline). With null, only amounts already in the display currency
 * are counted and the rest is reported as unpriced.
 */
async function displayRate(
  db: DbOrTx,
  code: string,
  prices: PriceMap,
): Promise<number | null> {
  if (code === BASE_CURRENCY) return 1
  const [asset] = await db
    .select({ id: assets.id })
    .from(assets)
    .where(eq(assets.code, code))
  if (!asset) throw new ValidationError(`Unknown currency ${code}`)
  return prices.get(asset.id) ?? null
}

function displayValueSql(code: string, rate: number | null) {
  const other = rate === null ? sql`NULL` : sql`${postings.usdValue} / ${rate}`
  return sql<string>`coalesce(sum(CASE WHEN ${assets.code} = ${code}
      THEN ${postings.amount} / power(10::numeric, ${assets.decimals})
      ELSE ${other} END), 0)::float8`
}

interface PeriodRow {
  categoryId: string | null
  kind: string
  isFee: boolean
  total: number
}

async function periodTotals(
  db: DbOrTx,
  walletIds: string[],
  from: Date,
  to: Date,
  code: string,
  rate: number | null,
): Promise<PeriodRow[]> {
  if (walletIds.length === 0) return []
  const rows = await db
    .select({
      categoryId: transactions.categoryId,
      kind: transactions.kind,
      isFee: postings.isFee,
      total: displayValueSql(code, rate),
    })
    .from(postings)
    .innerJoin(transactions, eq(transactions.id, postings.transactionId))
    .innerJoin(accounts, eq(accounts.id, postings.accountId))
    .innerJoin(assets, eq(assets.id, accounts.assetId))
    .where(
      and(
        isNull(transactions.deletedAt),
        inArray(accounts.walletId, walletIds),
        sql`${transactions.occurredAt} >= ${from}`,
        sql`${transactions.occurredAt} < ${to}`,
        sql`(${transactions.kind} IN ('expense','income') OR ${postings.isFee})`,
      ),
    )
    .groupBy(transactions.categoryId, transactions.kind, postings.isFee)
  return rows.map((r) => ({ ...r, total: Number(r.total) }))
}

// ---------------------------------------------------------------------------
// Summary (home screen)
// ---------------------------------------------------------------------------

export const PeriodQuerySchema = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  currency: z.string().trim().max(20).optional(),
})

export const SummarySchema = z
  .object({
    currency: z.string(),
    netWorth: z.number(),
    assets: z.number(),
    liabilities: z.number(),
    hasUnpricedAssets: z.boolean(),
    byType: z.array(z.object({ type: z.string(), total: z.number() })),
    period: z.object({
      income: z.number(),
      expense: z.number(),
      fees: z.number(),
      net: z.number(),
    }),
    topCategories: z.array(
      z.object({
        categoryId: z.string().nullable(),
        name: z.string(),
        icon: z.string().nullable(),
        total: z.number(),
      }),
    ),
    reviewCount: z.number(),
    pendingScans: z.number(),
  })
  .meta({ id: "Summary" })

export async function summary(
  userId: string,
  query: z.infer<typeof PeriodQuerySchema>,
): Promise<Result<z.infer<typeof SummarySchema>, AppError>> {
  const user = await getUser(userId)
  if (user.isErr()) return err(user.error)
  const code = (query.currency ?? user.value.displayCurrency).toUpperCase()
  const prices = await latestPrices()
  if (prices.isErr()) return err(prices.error)
  const walletList = await listWallets(userId)
  if (walletList.isErr()) return err(walletList.error)

  return dbTry(async (db) => {
    const rate = await displayRate(db, code, prices.value)
    const walletIds = await accessibleWalletIds(db, userId)

    let assetsTotal = 0
    let liabilities = 0
    const byType = new Map<string, number>()
    let unpriced = false
    for (const w of walletList.value) {
      let value = 0
      for (const a of w.accounts) {
        if (a.assetCode === code) value += Number(a.balance)
        else if (rate !== null && a.usdValue !== null)
          value += a.usdValue / rate
        else if (Number(a.balance) !== 0) unpriced = true
      }
      if (value >= 0) assetsTotal += value
      else liabilities += value
      byType.set(w.type, (byType.get(w.type) ?? 0) + value)
    }

    const rows = await periodTotals(
      db,
      walletIds,
      new Date(query.from),
      new Date(query.to),
      code,
      rate,
    )
    let income = 0
    let expense = 0
    let fees = 0
    const byCategory = new Map<string | null, number>()
    for (const r of rows) {
      if (r.isFee) fees += -r.total
      else if (r.kind === "income") income += r.total
      else if (r.kind === "expense") {
        expense += -r.total
        byCategory.set(
          r.categoryId,
          (byCategory.get(r.categoryId) ?? 0) - r.total,
        )
      }
    }

    const catIds = [...byCategory.keys()].filter((k): k is string => k !== null)
    const cats =
      catIds.length > 0
        ? await db
            .select({
              id: categories.id,
              name: categories.name,
              icon: categories.icon,
            })
            .from(categories)
            .where(inArray(categories.id, catIds))
        : []
    const catById = new Map(cats.map((c) => [c.id, c]))
    const topCategories = [...byCategory.entries()]
      .map(([id, total]) => ({
        categoryId: id,
        name: id ? (catById.get(id)?.name ?? "Other") : "Uncategorised",
        icon: id ? (catById.get(id)?.icon ?? null) : null,
        total,
      }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 6)

    const [review] =
      walletIds.length > 0
        ? await db
            .select({ n: sql<number>`count(DISTINCT ${transactions.id})::int` })
            .from(transactions)
            .innerJoin(postings, eq(postings.transactionId, transactions.id))
            .innerJoin(accounts, eq(accounts.id, postings.accountId))
            .where(
              and(
                isNull(transactions.deletedAt),
                eq(transactions.status, "needs_review"),
                inArray(accounts.walletId, walletIds),
              ),
            )
        : [{ n: 0 }]
    const [pending] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(receipts)
      .where(
        and(
          eq(receipts.userId, userId),
          inArray(receipts.status, ["queued", "processing", "ready", "failed"]),
        ),
      )

    return {
      currency: code,
      netWorth: assetsTotal + liabilities,
      assets: assetsTotal,
      liabilities,
      hasUnpricedAssets: unpriced,
      byType: [...byType.entries()].map(([type, total]) => ({ type, total })),
      period: { income, expense, fees, net: income - expense - fees },
      topCategories,
      reviewCount: review?.n ?? 0,
      pendingScans: pending?.n ?? 0,
    }
  }, "Failed to build summary")
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export const ReportQuerySchema = PeriodQuerySchema.extend({
  walletId: z.uuid().optional(),
})

export const CategoryReportSchema = z
  .object({
    currency: z.string(),
    expense: z.array(
      z.object({
        categoryId: z.string().nullable(),
        name: z.string(),
        icon: z.string().nullable(),
        color: z.string().nullable(),
        total: z.number(),
        count: z.number(),
      }),
    ),
    income: z.array(
      z.object({
        categoryId: z.string().nullable(),
        name: z.string(),
        icon: z.string().nullable(),
        color: z.string().nullable(),
        total: z.number(),
        count: z.number(),
      }),
    ),
    counterparties: z.array(
      z.object({
        id: z.string().nullable(),
        name: z.string(),
        total: z.number(),
        count: z.number(),
      }),
    ),
  })
  .meta({ id: "CategoryReport" })

export async function categoryReport(
  userId: string,
  query: z.infer<typeof ReportQuerySchema>,
): Promise<Result<z.infer<typeof CategoryReportSchema>, AppError>> {
  const user = await getUser(userId)
  if (user.isErr()) return err(user.error)
  const code = (query.currency ?? user.value.displayCurrency).toUpperCase()
  const prices = await latestPrices()
  if (prices.isErr()) return err(prices.error)

  return dbTry(async (db) => {
    const rate = await displayRate(db, code, prices.value)
    let walletIds = await accessibleWalletIds(db, userId)
    if (query.walletId) {
      if (!walletIds.includes(query.walletId))
        throw new NotFoundError("Wallet not found")
      walletIds = [query.walletId]
    }
    if (walletIds.length === 0) {
      return { currency: code, expense: [], income: [], counterparties: [] }
    }
    const base = and(
      isNull(transactions.deletedAt),
      inArray(accounts.walletId, walletIds),
      sql`${transactions.occurredAt} >= ${new Date(query.from)}`,
      sql`${transactions.occurredAt} < ${new Date(query.to)}`,
      inArray(transactions.kind, ["expense", "income"]),
      eq(postings.isFee, false),
    )
    const byCat = await db
      .select({
        categoryId: transactions.categoryId,
        kind: transactions.kind,
        name: categories.name,
        icon: categories.icon,
        color: categories.color,
        total: displayValueSql(code, rate),
        count: sql<number>`count(DISTINCT ${transactions.id})::int`,
      })
      .from(postings)
      .innerJoin(transactions, eq(transactions.id, postings.transactionId))
      .innerJoin(accounts, eq(accounts.id, postings.accountId))
      .innerJoin(assets, eq(assets.id, accounts.assetId))
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(base)
      .groupBy(
        transactions.categoryId,
        transactions.kind,
        categories.name,
        categories.icon,
        categories.color,
      )
    const byCp = await db
      .select({
        id: transactions.counterpartyId,
        name: counterparties.name,
        total: displayValueSql(code, rate),
        count: sql<number>`count(DISTINCT ${transactions.id})::int`,
      })
      .from(postings)
      .innerJoin(transactions, eq(transactions.id, postings.transactionId))
      .innerJoin(accounts, eq(accounts.id, postings.accountId))
      .innerJoin(assets, eq(assets.id, accounts.assetId))
      .leftJoin(
        counterparties,
        eq(counterparties.id, transactions.counterpartyId),
      )
      .where(and(base, eq(transactions.kind, "expense")))
      .groupBy(transactions.counterpartyId, counterparties.name)

    const shape = (kind: "expense" | "income") =>
      byCat
        .filter((r) => r.kind === kind)
        .map((r) => ({
          categoryId: r.categoryId,
          name: r.name ?? "Uncategorised",
          icon: r.icon,
          color: r.color,
          total: Math.abs(Number(r.total)),
          count: r.count,
        }))
        .sort((a, b) => b.total - a.total)

    return {
      currency: code,
      expense: shape("expense"),
      income: shape("income"),
      counterparties: byCp
        .map((r) => ({
          id: r.id,
          name: r.name ?? "Unknown",
          total: Math.abs(Number(r.total)),
          count: r.count,
        }))
        .sort((a, b) => b.total - a.total)
        .slice(0, 15),
    }
  }, "Failed to build report")
}

export const TrendQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(36).optional(),
  tz: z.string().max(64).optional(),
  currency: z.string().trim().max(20).optional(),
})

export const TrendSchema = z
  .object({
    currency: z.string(),
    months: z.array(
      z.object({
        month: z.string(),
        income: z.number(),
        expense: z.number(),
        net: z.number(),
        cumulative: z.number(),
      }),
    ),
  })
  .meta({ id: "Trend" })

/**
 * Monthly income/expense, plus a running net-worth line based on
 * transaction-time values (cost basis, not today's market value).
 */
export async function trend(
  userId: string,
  query: z.infer<typeof TrendQuerySchema>,
): Promise<Result<z.infer<typeof TrendSchema>, AppError>> {
  const user = await getUser(userId)
  if (user.isErr()) return err(user.error)
  const code = (query.currency ?? user.value.displayCurrency).toUpperCase()
  const months = query.months ?? 12
  const tz = isValidTimeZone(query.tz) ? (query.tz as string) : "UTC"
  const prices = await latestPrices()
  if (prices.isErr()) return err(prices.error)

  return dbTry(async (db) => {
    const rate = await displayRate(db, code, prices.value)
    const walletIds = await accessibleWalletIds(db, userId)
    if (walletIds.length === 0) return { currency: code, months: [] }
    const monthExpr = sql<string>`to_char(date_trunc('month', ${transactions.occurredAt} AT TIME ZONE ${tz}), 'YYYY-MM')`
    const rows = await db
      .select({
        month: monthExpr,
        kind: transactions.kind,
        isFee: postings.isFee,
        total: displayValueSql(code, rate),
      })
      .from(postings)
      .innerJoin(transactions, eq(transactions.id, postings.transactionId))
      .innerJoin(accounts, eq(accounts.id, postings.accountId))
      .innerJoin(assets, eq(assets.id, accounts.assetId))
      .where(
        and(
          isNull(transactions.deletedAt),
          inArray(accounts.walletId, walletIds),
        ),
      )
      // Group by position: the tz is bound twice, so Postgres would see two different expressions.
      .groupBy(sql`1`, transactions.kind, postings.isFee)

    const byMonth = new Map<
      string,
      { income: number; expense: number; all: number }
    >()
    for (const r of rows) {
      const m = byMonth.get(r.month) ?? { income: 0, expense: 0, all: 0 }
      const total = Number(r.total)
      m.all += total
      if (r.isFee) m.expense += -total
      else if (r.kind === "income") m.income += total
      else if (r.kind === "expense") m.expense += -total
      byMonth.set(r.month, m)
    }

    const keys = [...byMonth.keys()].sort()
    const out: Array<z.infer<typeof TrendSchema>["months"][number]> = []
    let cumulative = 0
    const now = new Date()
    const firstShown = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1),
    )
    const firstKey = firstShown.toISOString().slice(0, 7)
    for (const k of keys)
      if (k < firstKey) cumulative += byMonth.get(k)?.all ?? 0
    for (let i = 0; i < months; i++) {
      const d = new Date(
        Date.UTC(firstShown.getUTCFullYear(), firstShown.getUTCMonth() + i, 1),
      )
      const key = d.toISOString().slice(0, 7)
      const m = byMonth.get(key) ?? { income: 0, expense: 0, all: 0 }
      cumulative += m.all
      out.push({
        month: key,
        income: m.income,
        expense: m.expense,
        net: m.income - m.expense,
        cumulative,
      })
    }
    return { currency: code, months: out }
  }, "Failed to build trend")
}

function isValidTimeZone(tz: string | undefined): boolean {
  if (!tz) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz })
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

export const BudgetInputSchema = z
  .object({
    categoryId: z.uuid(),
    amount: z
      .string()
      .trim()
      .regex(/^\d+(\.\d+)?$/),
    currency: z.string().trim().max(20).optional(),
  })
  .meta({ id: "BudgetInput" })

export const BudgetSchema = z
  .object({
    id: z.string(),
    categoryId: z.string(),
    categoryName: z.string(),
    categoryIcon: z.string().nullable(),
    amount: z.number(),
    currency: z.string(),
    spent: z.number(),
  })
  .meta({ id: "Budget" })

export async function listBudgets(
  userId: string,
  query: z.infer<typeof PeriodQuerySchema>,
): Promise<Result<Array<z.infer<typeof BudgetSchema>>, AppError>> {
  const prices = await latestPrices()
  if (prices.isErr()) return err(prices.error)
  return dbTry(async (db) => {
    const rows = await db
      .select({ budget: budgets, name: categories.name, icon: categories.icon })
      .from(budgets)
      .innerJoin(categories, eq(categories.id, budgets.categoryId))
      .where(eq(budgets.userId, userId))
    if (rows.length === 0) return []
    const walletIds = await accessibleWalletIds(db, userId)
    const totalsByCurrency = new Map<string, Map<string | null, number>>()
    const out: Array<z.infer<typeof BudgetSchema>> = []
    for (const r of rows) {
      const code = r.budget.currency
      let totals = totalsByCurrency.get(code)
      if (!totals) {
        const rate = await displayRate(db, code, prices.value)
        const period = await periodTotals(
          db,
          walletIds,
          new Date(query.from),
          new Date(query.to),
          code,
          rate,
        )
        totals = new Map()
        for (const p of period) {
          if (p.kind === "expense" && !p.isFee) {
            totals.set(p.categoryId, (totals.get(p.categoryId) ?? 0) - p.total)
          }
        }
        totalsByCurrency.set(code, totals)
      }
      out.push({
        id: r.budget.id,
        categoryId: r.budget.categoryId,
        categoryName: r.name,
        categoryIcon: r.icon,
        amount: Number(r.budget.amount),
        currency: code,
        spent: totals.get(r.budget.categoryId) ?? 0,
      })
    }
    return out.sort((a, b) => b.spent / b.amount - a.spent / a.amount)
  }, "Failed to list budgets")
}

export async function upsertBudget(
  userId: string,
  input: z.infer<typeof BudgetInputSchema>,
): Promise<Result<void, AppError>> {
  const user = await getUser(userId)
  if (user.isErr()) return err(user.error)
  const result = await dbTry(async (db) => {
    const [cat] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(
        and(eq(categories.id, input.categoryId), eq(categories.userId, userId)),
      )
    if (!cat) throw new NotFoundError("Category not found")
    const currency = (
      input.currency ?? user.value.displayCurrency
    ).toUpperCase()
    await db
      .insert(budgets)
      .values({
        userId,
        categoryId: input.categoryId,
        amount: input.amount,
        currency,
      })
      .onConflictDoUpdate({
        target: [budgets.userId, budgets.categoryId],
        set: { amount: input.amount, currency, updatedAt: new Date() },
      })
  }, "Failed to save budget")
  if (result.isOk())
    publishToUser(userId, { type: "changed", scopes: ["budgets"] })
  return result
}

export async function deleteBudget(
  userId: string,
  id: string,
): Promise<Result<void, AppError>> {
  const result = await dbTry(async (db) => {
    await db
      .delete(budgets)
      .where(and(eq(budgets.id, id), eq(budgets.userId, userId)))
  }, "Failed to delete budget")
  if (result.isOk())
    publishToUser(userId, { type: "changed", scopes: ["budgets"] })
  return result
}
