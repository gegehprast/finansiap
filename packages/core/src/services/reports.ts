import { err, type Result } from "@bunkit/result"
import {
  type AppError,
  NotFoundError,
  ValidationError,
} from "@core/core/errors"
import {
  accounts,
  assetPrices,
  assets,
  budgets,
  categories,
  counterparties,
  postings,
  receipts,
  transactions,
  wallets,
} from "@core/db/schemas"
import { type DbOrTx, dbTry } from "@core/db/try"
import { accessibleWalletIds } from "@core/services/access"
import { publishToUser } from "@core/services/events"
import { latestPrices, type PriceMap } from "@core/services/prices"
import { getUser } from "@core/services/users"
import { listWallets } from "@core/services/wallets"
import { BASE_CURRENCY } from "@finansiap/shared"
import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import { z } from "zod"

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

// ---------------------------------------------------------------------------
// Net worth over time (market value)
// ---------------------------------------------------------------------------

export const NET_WORTH_RANGES = ["1m", "3m", "1y", "all"] as const

export const NetWorthQuerySchema = z.object({
  range: z.enum(NET_WORTH_RANGES).optional(),
  tz: z.string().max(64).optional(),
  currency: z.string().trim().max(20).optional(),
})

export const NetWorthSchema = z
  .object({
    currency: z.string(),
    /** Days between points: 1, or 7 for long histories. */
    stepDays: z.number(),
    points: z.array(z.object({ day: z.string(), total: z.number() })),
    /** Value per wallet type at the first and last point. */
    byType: z.array(
      z.object({ type: z.string(), start: z.number(), end: z.number() }),
    ),
    /** Some balances had no price and are left out. */
    hasUnpriced: z.boolean(),
  })
  .meta({ id: "NetWorth" })

const RANGE_DAYS: Record<(typeof NET_WORTH_RANGES)[number], number | null> = {
  "1m": 30,
  "3m": 91,
  "1y": 365,
  all: null,
}

const addDays = (day: string, n: number): string => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

function dayIn(tz: string, at = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at)
}

/**
 * Daily (or weekly) net worth: each day's balances valued at that day's
 * prices, in the display currency. Same rule as everywhere else: amounts in
 * the display currency count exactly; others go through USD. A day before the
 * first stored price uses the earliest known price; a manual price wins.
 */
export async function netWorthHistory(
  userId: string,
  query: z.infer<typeof NetWorthQuerySchema>,
): Promise<Result<z.infer<typeof NetWorthSchema>, AppError>> {
  const user = await getUser(userId)
  if (user.isErr()) return err(user.error)
  const code = (query.currency ?? user.value.displayCurrency).toUpperCase()
  const tz = isValidTimeZone(query.tz) ? (query.tz as string) : "UTC"
  const range = query.range ?? "3m"

  return dbTry(async (db) => {
    const empty = {
      currency: code,
      stepDays: 1,
      points: [],
      byType: [],
      hasUnpriced: false,
    }
    const walletIds = await accessibleWalletIds(db, userId)
    if (walletIds.length === 0) return empty

    const accts = await db
      .select({
        id: accounts.id,
        type: wallets.type,
        assetId: assets.id,
        assetCode: assets.code,
        decimals: assets.decimals,
        manual: assets.manualUsdPrice,
      })
      .from(accounts)
      .innerJoin(wallets, eq(wallets.id, accounts.walletId))
      .innerJoin(assets, eq(assets.id, accounts.assetId))
      .where(inArray(accounts.walletId, walletIds))
    if (accts.length === 0) return empty

    const deltas = await db
      .select({
        accountId: postings.accountId,
        day: sql<string>`to_char((${transactions.occurredAt} AT TIME ZONE ${tz})::date, 'YYYY-MM-DD')`,
        amount: sql<string>`sum(${postings.amount})::text`,
      })
      .from(postings)
      .innerJoin(transactions, eq(transactions.id, postings.transactionId))
      .where(
        and(
          isNull(transactions.deletedAt),
          inArray(
            postings.accountId,
            accts.map((a) => a.id),
          ),
        ),
      )
      .groupBy(postings.accountId, sql`2`)
    if (deltas.length === 0) return empty

    // Display currency's own USD price (to convert USD -> display).
    const [display] = await db
      .select({ id: assets.id, manual: assets.manualUsdPrice })
      .from(assets)
      .where(eq(assets.code, code))
    if (!display && code !== BASE_CURRENCY)
      throw new ValidationError(`Unknown currency ${code}`)

    const assetIds = [
      ...new Set([
        ...accts.map((a) => a.assetId),
        ...(display ? [display.id] : []),
      ]),
    ]
    const priceRows = await db
      .select({
        assetId: assetPrices.assetId,
        day: assetPrices.day,
        usd: assetPrices.usdPrice,
      })
      .from(assetPrices)
      .where(inArray(assetPrices.assetId, assetIds))
      .orderBy(assetPrices.day)
    const series = new Map<string, Array<[string, number]>>()
    for (const r of priceRows) {
      const list = series.get(r.assetId) ?? []
      list.push([String(r.day), Number(r.usd)])
      series.set(r.assetId, list)
    }
    const manual = new Map<string, number>()
    for (const a of accts)
      if (a.manual !== null) manual.set(a.assetId, Number(a.manual))
    if (display?.manual) manual.set(display.id, Number(display.manual))
    const codeOf = new Map(accts.map((a) => [a.assetId, a.assetCode]))
    const usdPrice = (assetId: string, day: string): number | null => {
      if (codeOf.get(assetId) === BASE_CURRENCY) return 1
      const m = manual.get(assetId)
      if (m !== undefined) return m
      const list = series.get(assetId)
      if (!list || list.length === 0) return null
      let found = list[0]?.[1] ?? null
      for (const [d, p] of list) {
        if (d > day) break
        found = p
      }
      return found
    }
    const displayUsd = (day: string): number | null =>
      code === BASE_CURRENCY || !display ? 1 : usdPrice(display.id, day)

    // Walk every day from the first activity, accumulating balances.
    const byDay = new Map<
      string,
      Array<{ accountId: string; amount: bigint }>
    >()
    let first = "9999-12-31"
    for (const d of deltas) {
      if (d.day < first) first = d.day
      const list = byDay.get(d.day) ?? []
      list.push({ accountId: d.accountId, amount: BigInt(d.amount) })
      byDay.set(d.day, list)
    }
    const today = dayIn(tz)
    const days = RANGE_DAYS[range]
    const rangeStart = days === null ? first : addDays(today, -(days - 1))
    const start = rangeStart > first ? rangeStart : first
    const span =
      (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) /
      86_400_000
    const stepDays = span > 400 ? 7 : 1

    const balance = new Map<string, bigint>()
    const acctById = new Map(accts.map((a) => [a.id, a]))
    let hasUnpriced = false
    const points: Array<{ day: string; total: number }> = []
    const typeAt = new Map<string, { start: number; end: number }>()

    const value = (day: string, isFirst: boolean) => {
      const rate = displayUsd(day)
      let total = 0
      const byType = new Map<string, number>()
      for (const [id, atomic] of balance) {
        if (atomic === 0n) continue
        const a = acctById.get(id)
        if (!a) continue
        const amount = Number(atomic) / 10 ** a.decimals
        let v: number | null = null
        if (a.assetCode === code) v = amount
        else {
          const p = usdPrice(a.assetId, day)
          if (p !== null && rate !== null && rate > 0) v = (amount * p) / rate
        }
        if (v === null) {
          hasUnpriced = true
          continue
        }
        total += v
        byType.set(a.type, (byType.get(a.type) ?? 0) + v)
      }
      for (const [type, v] of byType) {
        const t = typeAt.get(type) ?? { start: 0, end: 0 }
        if (isFirst) t.start = v
        t.end = v
        typeAt.set(type, t)
      }
      // A type that dropped to zero keeps its last "end" otherwise.
      for (const [type, t] of typeAt) if (!byType.has(type)) t.end = 0
      return total
    }

    let sinceSample = 0
    for (let day = first; day <= today; day = addDays(day, 1)) {
      for (const d of byDay.get(day) ?? [])
        balance.set(d.accountId, (balance.get(d.accountId) ?? 0n) + d.amount)
      if (day < start) continue
      const isLast = day === today
      if (sinceSample % stepDays === 0 || isLast) {
        points.push({ day, total: value(day, points.length === 0) })
      }
      sinceSample++
    }

    return {
      currency: code,
      stepDays,
      points,
      byType: [...typeAt.entries()]
        .map(([type, t]) => ({ type, ...t }))
        .sort((a, b) => Math.abs(b.end) - Math.abs(a.end)),
      hasUnpriced,
    }
  }, "Failed to build net worth history")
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
    rollover: z.boolean().optional(),
  })
  .meta({ id: "BudgetInput" })

export const BudgetSchema = z
  .object({
    id: z.string(),
    categoryId: z.string(),
    categoryName: z.string(),
    categoryIcon: z.string().nullable(),
    /** The monthly amount. */
    amount: z.number(),
    currency: z.string(),
    spent: z.number(),
    rollover: z.boolean(),
    /** Left over (+) or overspent (−) from earlier months, with rollover. */
    carried: z.number(),
    /** What this month may spend: amount + carried. */
    available: z.number(),
    /** Spending by the end of the period at the current pace (current period only). */
    projected: z.number().nullable(),
    /** Days left in the current period, null for past / future periods. */
    daysLeft: z.number().nullable(),
    status: z.enum(["ok", "warn", "over"]),
  })
  .meta({ id: "Budget" })

/** Months of history a rollover budget carries from, at most. */
const MAX_CARRY_MONTHS = 12
const DAY_MS = 86_400_000

/**
 * Start of the month `k` months before `from`, where `from` is local midnight
 * on the 1st as the client sent it. Keeps that UTC offset (DST is ignored).
 */
export function monthsBefore(from: Date, k: number): Date {
  const local = Math.round(from.getTime() / DAY_MS) * DAY_MS
  const offset = local - from.getTime()
  const d = new Date(local)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k, 1) - offset)
}

/** Pace and status of one budget in a period. */
export function budgetPace(
  b: { spent: number; available: number },
  from: Date,
  to: Date,
  now = new Date(),
): Pick<z.infer<typeof BudgetSchema>, "projected" | "daysLeft" | "status"> {
  const current = now >= from && now < to
  const elapsed =
    (now.getTime() - from.getTime()) / (to.getTime() - from.getTime())
  // Too early in the month to extrapolate one purchase into a trend.
  const projected = current && elapsed >= 0.2 ? b.spent / elapsed : null
  const status =
    b.spent > b.available
      ? "over"
      : b.available > 0 &&
          (b.spent >= b.available * 0.85 ||
            (projected !== null && projected > b.available * 1.05))
        ? "warn"
        : "ok"
  return {
    projected,
    daysLeft: current
      ? Math.max(1, Math.ceil((to.getTime() - now.getTime()) / DAY_MS))
      : null,
    status,
  }
}

export async function listBudgets(
  userId: string,
  query: z.infer<typeof PeriodQuerySchema>,
): Promise<Result<Array<z.infer<typeof BudgetSchema>>, AppError>> {
  const prices = await latestPrices()
  if (prices.isErr()) return err(prices.error)
  const from = new Date(query.from)
  const to = new Date(query.to)
  return dbTry(async (db) => {
    const rows = await db
      .select({ budget: budgets, name: categories.name, icon: categories.icon })
      .from(budgets)
      .innerJoin(categories, eq(categories.id, budgets.categoryId))
      .where(eq(budgets.userId, userId))
    if (rows.length === 0) return []
    const walletIds = await accessibleWalletIds(db, userId)
    const rates = new Map<string, number | null>()
    /** Expense per category in [a, b), cached per currency and range. */
    const cache = new Map<string, Map<string | null, number>>()
    const spending = async (code: string, a: Date, b: Date) => {
      const key = `${code}|${a.toISOString()}|${b.toISOString()}`
      const hit = cache.get(key)
      if (hit) return hit
      if (!rates.has(code))
        rates.set(code, await displayRate(db, code, prices.value))
      const totals = new Map<string | null, number>()
      for (const p of await periodTotals(
        db,
        walletIds,
        a,
        b,
        code,
        rates.get(code) ?? null,
      )) {
        if (p.kind === "expense" && !p.isFee) {
          totals.set(p.categoryId, (totals.get(p.categoryId) ?? 0) - p.total)
        }
      }
      cache.set(key, totals)
      return totals
    }

    const out: Array<z.infer<typeof BudgetSchema>> = []
    for (const r of rows) {
      const code = r.budget.currency
      const amount = Number(r.budget.amount)
      const spent =
        (await spending(code, from, to)).get(r.budget.categoryId) ?? 0
      let carried = 0
      if (r.budget.rollover) {
        // Whole months before this one since the budget was created.
        let months = 0
        while (
          months < MAX_CARRY_MONTHS &&
          monthsBefore(from, months) > r.budget.createdAt
        )
          months++
        if (months > 0) {
          const before =
            (await spending(code, monthsBefore(from, months), from)).get(
              r.budget.categoryId,
            ) ?? 0
          carried = amount * months - before
        }
      }
      const available = amount + carried
      out.push({
        id: r.budget.id,
        categoryId: r.budget.categoryId,
        categoryName: r.name,
        categoryIcon: r.icon,
        amount,
        currency: code,
        spent,
        rollover: r.budget.rollover,
        carried,
        available,
        ...budgetPace({ spent, available }, from, to),
      })
    }
    const used = (b: (typeof out)[number]) =>
      b.available > 0 ? b.spent / b.available : b.spent > 0 ? 99 : 0
    return out.sort((a, b) => used(b) - used(a))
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
        rollover: input.rollover ?? false,
      })
      .onConflictDoUpdate({
        target: [budgets.userId, budgets.categoryId],
        set: {
          amount: input.amount,
          currency,
          ...(input.rollover === undefined ? {} : { rollover: input.rollover }),
          updatedAt: new Date(),
        },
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
