import { err, ok, type Result } from "@bunkit/result"
import { type AppError, NotFoundError } from "@core/core/errors"
import { logger } from "@core/core/logger"
import { REDIS_KEYS, redis } from "@core/core/redis"
import { getDatabase } from "@core/db/client"
import {
  accounts,
  assets,
  counterparties,
  postings,
  RECURRING_INTERVALS,
  type RecurringInterval,
  type RecurringRule,
  recurringDismissals,
  recurringRules,
  transactions,
} from "@core/db/schemas"
import { type DbOrTx, dbTry } from "@core/db/try"
import { accessibleWalletIds } from "@core/services/access"
import { matchCounterparty, normalizeName } from "@core/services/counterparties"
import { notifyWalletMembers, publishToUser } from "@core/services/events"
import {
  createTransactionInTx,
  type TransactionInput,
  TransactionInputSchema,
} from "@core/services/transactions"
import { toDecimalString } from "@finansiap/shared"
import { and, asc, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm"
import { z } from "zod"

export const RecurringInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    template: TransactionInputSchema.omit({
      occurredAt: true,
      receiptId: true,
    }),
    interval: z.enum(RECURRING_INTERVALS),
    every: z.number().int().min(1).max(365).optional(),
    startAt: z.iso.datetime({ offset: true }),
    endAt: z.iso.datetime({ offset: true }).nullish(),
    requireReview: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .meta({ id: "RecurringInput" })

export const RecurringSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    template: z.record(z.string(), z.unknown()),
    interval: z.enum(RECURRING_INTERVALS),
    every: z.number(),
    nextRunAt: z.string(),
    endAt: z.string().nullable(),
    requireReview: z.boolean(),
    active: z.boolean(),
    lastRunAt: z.string().nullable(),
  })
  .meta({ id: "Recurring" })

export function toRecurringDto(
  r: RecurringRule,
): z.infer<typeof RecurringSchema> {
  return {
    id: r.id,
    name: r.name,
    template: r.template as Record<string, unknown>,
    interval: r.interval,
    every: r.every,
    nextRunAt: r.nextRunAt.toISOString(),
    endAt: r.endAt?.toISOString() ?? null,
    requireReview: r.requireReview,
    active: r.active,
    lastRunAt: r.lastRunAt?.toISOString() ?? null,
  }
}

/** Advance a date by N intervals, clamping month-ends (Jan 31 -> Feb 28). */
export function advance(
  date: Date,
  interval: RecurringInterval,
  every: number,
): Date {
  const d = new Date(date)
  switch (interval) {
    case "daily":
      d.setUTCDate(d.getUTCDate() + every)
      return d
    case "weekly":
      d.setUTCDate(d.getUTCDate() + 7 * every)
      return d
    case "monthly":
    case "yearly": {
      const months = interval === "monthly" ? every : every * 12
      const day = d.getUTCDate()
      d.setUTCDate(1)
      d.setUTCMonth(d.getUTCMonth() + months)
      const lastDay = new Date(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
      ).getUTCDate()
      d.setUTCDate(Math.min(day, lastDay))
      return d
    }
  }
}

export async function listRecurring(
  userId: string,
): Promise<Result<RecurringRule[], AppError>> {
  return dbTry(
    (db) =>
      db
        .select()
        .from(recurringRules)
        .where(eq(recurringRules.userId, userId))
        .orderBy(asc(recurringRules.nextRunAt)),
    "Failed to list recurring",
  )
}

export async function createRecurring(
  userId: string,
  input: z.infer<typeof RecurringInputSchema>,
): Promise<Result<RecurringRule, AppError>> {
  const result = await dbTry(async (db) => {
    const [row] = await db
      .insert(recurringRules)
      .values({
        userId,
        name: input.name,
        template: input.template,
        interval: input.interval,
        every: input.every ?? 1,
        nextRunAt: new Date(input.startAt),
        endAt: input.endAt ? new Date(input.endAt) : null,
        requireReview: input.requireReview ?? false,
        active: input.active ?? true,
      })
      .returning()
    if (!row) throw new Error("Insert returned nothing")
    return row
  }, "Failed to create recurring")
  if (result.isOk()) {
    publishToUser(userId, { type: "changed", scopes: ["recurring"] })
    void runDueRules()
  }
  return result
}

export async function updateRecurring(
  userId: string,
  id: string,
  input: Partial<z.infer<typeof RecurringInputSchema>>,
): Promise<Result<RecurringRule, AppError>> {
  const result = await dbTry(async (db) => {
    const patch: Partial<RecurringRule> = { updatedAt: new Date() }
    if (input.name !== undefined) patch.name = input.name
    if (input.template !== undefined) patch.template = input.template
    if (input.interval !== undefined) patch.interval = input.interval
    if (input.every !== undefined) patch.every = input.every
    if (input.startAt !== undefined) patch.nextRunAt = new Date(input.startAt)
    if (input.endAt !== undefined)
      patch.endAt = input.endAt ? new Date(input.endAt) : null
    if (input.requireReview !== undefined)
      patch.requireReview = input.requireReview
    if (input.active !== undefined) patch.active = input.active
    const [row] = await db
      .update(recurringRules)
      .set(patch)
      .where(and(eq(recurringRules.id, id), eq(recurringRules.userId, userId)))
      .returning()
    if (!row) throw new NotFoundError("Recurring rule not found")
    return row
  }, "Failed to update recurring")
  if (result.isOk())
    publishToUser(userId, { type: "changed", scopes: ["recurring"] })
  return result
}

export async function deleteRecurring(
  userId: string,
  id: string,
): Promise<Result<void, AppError>> {
  const result = await dbTry(async (db) => {
    await db
      .delete(recurringRules)
      .where(and(eq(recurringRules.id, id), eq(recurringRules.userId, userId)))
  }, "Failed to delete recurring")
  if (result.isOk())
    publishToUser(userId, { type: "changed", scopes: ["recurring"] })
  return result
}

// ---------------------------------------------------------------------------
// Varying amounts: estimate from the last payments, confirm each one
// ---------------------------------------------------------------------------

/** How many recent payments the estimate averages. */
const ESTIMATE_OF = 3

export const RecurringHistorySchema = z
  .object({
    assetCode: z.string(),
    /** Average of the last few payments; null without any. */
    estimate: z.string().nullable(),
    payments: z.array(
      z.object({
        transactionId: z.string(),
        occurredAt: z.string(),
        amount: z.string(),
      }),
    ),
  })
  .meta({ id: "RecurringHistory" })

interface Payments {
  assetCode: string
  decimals: number
  payments: Array<{ transactionId: string; occurredAt: Date; amount: bigint }>
}

/**
 * Confirmed payments to the rule's payee in the rule's currency, newest
 * first: ones the rule made (then confirmed) and ones entered by hand.
 */
async function rulePayments(
  db: DbOrTx,
  rule: RecurringRule,
  limit: number,
): Promise<Payments | null> {
  const t = rule.template as {
    kind?: unknown
    accountId?: unknown
    counterparty?: unknown
    counterpartyId?: unknown
  }
  if (typeof t.accountId !== "string") return null
  if (t.kind !== "expense" && t.kind !== "income") return null
  const [account] = await db
    .select({
      assetId: accounts.assetId,
      code: assets.code,
      decimals: assets.decimals,
    })
    .from(accounts)
    .innerJoin(assets, eq(assets.id, accounts.assetId))
    .where(eq(accounts.id, t.accountId))
  if (!account) return null
  const payees = new Set<string>()
  if (typeof t.counterpartyId === "string") payees.add(t.counterpartyId)
  if (typeof t.counterparty === "string" && t.counterparty.trim()) {
    const cp = await matchCounterparty(db, rule.userId, t.counterparty)
    if (cp) payees.add(cp.id)
  }
  const walletIds = await accessibleWalletIds(db, rule.userId)
  const out: Payments = {
    assetCode: account.code,
    decimals: account.decimals,
    payments: [],
  }
  if (walletIds.length === 0) return out
  const rows = await db
    .select({
      id: transactions.id,
      occurredAt: transactions.occurredAt,
      amount: postings.amount,
    })
    .from(transactions)
    .innerJoin(postings, eq(postings.transactionId, transactions.id))
    .innerJoin(accounts, eq(accounts.id, postings.accountId))
    .where(
      and(
        inArray(accounts.walletId, walletIds),
        eq(accounts.assetId, account.assetId),
        eq(postings.isFee, false),
        eq(transactions.kind, t.kind),
        eq(transactions.status, "confirmed"),
        isNull(transactions.deletedAt),
        payees.size > 0
          ? or(
              eq(transactions.recurringRuleId, rule.id),
              inArray(transactions.counterpartyId, [...payees]),
            )
          : eq(transactions.recurringRuleId, rule.id),
      ),
    )
    .orderBy(desc(transactions.occurredAt))
    .limit(limit * 2)
  const seen = new Set<string>()
  for (const r of rows) {
    if (seen.has(r.id) || out.payments.length >= limit) continue
    seen.add(r.id)
    const a = BigInt(r.amount)
    out.payments.push({
      transactionId: r.id,
      occurredAt: r.occurredAt,
      amount: a < 0n ? -a : a,
    })
  }
  return out
}

/** Average of the last few payments, rounded to whole units (it's an estimate). */
function estimateOf(p: Payments): bigint | null {
  const recent = p.payments.slice(0, ESTIMATE_OF)
  if (recent.length === 0) return null
  const sum = recent.reduce((a, x) => a + x.amount, 0n)
  const unit = 10n ** BigInt(p.decimals) * BigInt(recent.length)
  return ((sum + unit / 2n) / unit) * 10n ** BigInt(p.decimals)
}

/** Past payments and the current estimate, for the confirm screen. */
export async function recurringHistory(
  userId: string,
  id: string,
): Promise<Result<z.infer<typeof RecurringHistorySchema>, AppError>> {
  return dbTry(async (db) => {
    const [rule] = await db
      .select()
      .from(recurringRules)
      .where(and(eq(recurringRules.id, id), eq(recurringRules.userId, userId)))
    if (!rule) throw new NotFoundError("Recurring rule not found")
    const p = await rulePayments(db, rule, 6)
    if (!p) throw new NotFoundError("This rule has no account")
    const estimate = estimateOf(p)
    return {
      assetCode: p.assetCode,
      estimate:
        estimate === null ? null : toDecimalString(estimate, p.decimals),
      payments: p.payments.map((x) => ({
        transactionId: x.transactionId,
        occurredAt: x.occurredAt.toISOString(),
        amount: toDecimalString(x.amount, p.decimals),
      })),
    }
  }, "Failed to load payment history")
}

const MAX_CATCHUP = 24

/** Materialise every due occurrence. Safe to call concurrently (Redis lock). */
export async function runDueRules(): Promise<Result<number, AppError>> {
  try {
    const got = await redis().set(
      REDIS_KEYS.schedulerLock,
      "1",
      "EX",
      "55",
      "NX",
    )
    if (got === null) return ok(0)
  } catch {
    return ok(0)
  }
  const dbResult = getDatabase()
  if (dbResult.isErr()) return err(dbResult.error)
  const db = dbResult.value
  let created = 0
  try {
    const due = await db
      .select()
      .from(recurringRules)
      .where(
        and(
          eq(recurringRules.active, true),
          lte(recurringRules.nextRunAt, new Date()),
        ),
      )
    for (const rule of due) {
      let next = rule.nextRunAt
      let runs = 0
      const walletIds = new Set<string>()
      try {
        await db.transaction(async (tx) => {
          // Amount varies: enter the average of the last payments (the
          // usual amount until there are any); the user confirms it.
          let estimate: string | null = null
          if (rule.requireReview && next <= new Date()) {
            const p = await rulePayments(tx, rule, ESTIMATE_OF)
            const e = p ? estimateOf(p) : null
            if (p && e !== null && e > 0n)
              estimate = toDecimalString(e, p.decimals)
          }
          while (next <= new Date() && runs < MAX_CATCHUP) {
            if (rule.endAt && next > rule.endAt) break
            const parsed = TransactionInputSchema.parse(
              rule.template,
            ) as TransactionInput
            const template = estimate
              ? { ...parsed, amount: estimate, lineItems: undefined }
              : parsed
            const result = await createTransactionInTx(
              tx,
              rule.userId,
              {
                ...template,
                occurredAt: next.toISOString(),
                status: rule.requireReview
                  ? "needs_review"
                  : (template.status ?? "confirmed"),
                reviewNote: rule.requireReview
                  ? `Recurring: ${rule.name} — confirm the amount`
                  : null,
              },
              { recurringRuleId: rule.id },
            )
            for (const w of result.walletIds) walletIds.add(w)
            runs++
            next = advance(next, rule.interval, rule.every)
          }
          const ended = rule.endAt !== null && next > rule.endAt
          await tx
            .update(recurringRules)
            .set({
              nextRunAt: next,
              lastRunAt: runs > 0 ? new Date() : rule.lastRunAt,
              active: !ended,
              updatedAt: new Date(),
            })
            .where(eq(recurringRules.id, rule.id))
        })
        created += runs
        if (runs > 0) {
          void notifyWalletMembers(
            [...walletIds],
            ["transactions", "wallets", "recurring"],
          )
        }
      } catch (error) {
        // A broken template (deleted account, etc.) pauses the rule instead of looping.
        logger.warn("Recurring rule failed; pausing it", {
          ruleId: rule.id,
          error: String(error),
        })
        await db
          .update(recurringRules)
          .set({ active: false, updatedAt: new Date() })
          .where(eq(recurringRules.id, rule.id))
        publishToUser(rule.userId, { type: "changed", scopes: ["recurring"] })
      }
    }
  } catch (error) {
    logger.error("Recurring scheduler failed", { error: String(error) })
  } finally {
    await redis()
      .del(REDIS_KEYS.schedulerLock)
      .catch(() => undefined)
  }
  if (created > 0) logger.info(`Created ${created} recurring transaction(s)`)
  return ok(created)
}

let timer: ReturnType<typeof setInterval> | null = null

export function startScheduler(): void {
  if (timer) return
  void runDueRules()
  timer = setInterval(() => void runDueRules(), 60_000)
}

export function stopScheduler(): void {
  if (timer) clearInterval(timer)
  timer = null
}

// ---------------------------------------------------------------------------
// Detection: repeating payments that aren't a rule yet
// ---------------------------------------------------------------------------

export interface PatternTx {
  occurredAt: Date
  kind: "expense" | "income"
  /** kind + counterparty: transactions with the same key are one candidate. */
  key: string
  name: string
  counterpartyId: string | null
  categoryId: string | null
  accountId: string
  assetCode: string
  decimals: number
  /** Absolute atomic amount. */
  amount: bigint
  recurringRuleId: string | null
}

export const RecurringSuggestionSchema = z
  .object({
    key: z.string(),
    name: z.string(),
    kind: z.enum(["expense", "income"]),
    interval: z.enum(["weekly", "monthly", "yearly"]),
    /** Typical amount (median), as a decimal string in assetCode. */
    amount: z.string(),
    assetCode: z.string(),
    accountId: z.string(),
    categoryId: z.string().nullable(),
    counterpartyId: z.string().nullable(),
    /** The amount changes between payments (bills): confirm each one. */
    variable: z.boolean(),
    occurrences: z.number(),
    lastAt: z.string(),
    nextAt: z.string(),
  })
  .meta({ id: "RecurringSuggestion" })

export type RecurringSuggestion = z.infer<typeof RecurringSuggestionSchema>

const DAY = 86_400_000
const SHAPES = [
  // interval, median gap range, range each gap must fall in, min payments
  { interval: "weekly", median: [5, 9], each: [4, 10], min: 4, days: 7 },
  { interval: "monthly", median: [25, 36], each: [20, 41], min: 3, days: 30.4 },
  {
    interval: "yearly",
    median: [345, 385],
    each: [330, 400],
    min: 2,
    days: 365,
  },
] as const

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2
}

const mostCommon = <T>(xs: T[]): T | undefined => {
  const counts = new Map<T, number>()
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1)
  let best: T | undefined
  let n = 0
  for (const [x, c] of counts) if (c > n) [best, n] = [x, c]
  return best
}

/**
 * Find payments that repeat on a steady schedule with a steady amount:
 * same counterparty and kind, ≥3 monthly (≥4 weekly, ≥2 yearly) payments,
 * gaps and amounts that mostly agree, and still going (the last one isn't
 * long overdue). Groups already made by a rule are skipped.
 */
export function detectRecurring(
  txs: PatternTx[],
  now = new Date(),
): RecurringSuggestion[] {
  const groups = new Map<string, PatternTx[]>()
  for (const t of txs) {
    const g = groups.get(t.key)
    if (g) g.push(t)
    else groups.set(t.key, [t])
  }
  const out: RecurringSuggestion[] = []
  for (const [key, all] of groups) {
    if (all.some((t) => t.recurringRuleId)) continue
    const sorted = [...all].sort(
      (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
    )
    // One payment per day at most (split bills, corrections).
    const daily = sorted.filter(
      (t, i) =>
        i === 0 ||
        t.occurredAt.getTime() - (sorted[i - 1]?.occurredAt.getTime() ?? 0) >
          DAY / 2,
    )
    const recent = daily.slice(-8)
    const gaps = recent
      .slice(1)
      .map(
        (t, i) =>
          (t.occurredAt.getTime() - (recent[i]?.occurredAt.getTime() ?? 0)) /
          DAY,
      )
    if (gaps.length === 0) continue
    const mid = median(gaps)
    const shape = SHAPES.find(
      (s) => mid >= s.median[0] && mid <= s.median[1] && recent.length >= s.min,
    )
    if (!shape) continue
    const steady = gaps.filter((g) => g >= shape.each[0] && g <= shape.each[1])
    if (steady.length < Math.ceil(gaps.length * 0.75)) continue

    const amounts = recent.map((t) => Number(t.amount))
    const typical = median(amounts)
    if (typical <= 0) continue
    const close = amounts.filter((a) => Math.abs(a - typical) <= typical * 0.2)
    if (close.length < Math.ceil(amounts.length * 0.75)) continue

    const last = recent.at(-1)
    if (!last) continue
    // Stopped: no payment for well over one interval.
    if ((now.getTime() - last.occurredAt.getTime()) / DAY > shape.days * 1.6)
      continue

    let next = advance(last.occurredAt, shape.interval, 1)
    while (next < now) next = advance(next, shape.interval, 1)
    const typicalTx =
      recent.find((t) => Number(t.amount) === typical) ??
      [...recent].sort(
        (a, b) =>
          Math.abs(Number(a.amount) - typical) -
          Math.abs(Number(b.amount) - typical),
      )[0] ??
      last
    out.push({
      key,
      name: last.name,
      kind: last.kind,
      interval: shape.interval,
      amount: toDecimalString(typicalTx.amount, typicalTx.decimals),
      assetCode: typicalTx.assetCode,
      accountId: mostCommon(recent.map((t) => t.accountId)) ?? last.accountId,
      categoryId: mostCommon(recent.map((t) => t.categoryId)) ?? null,
      counterpartyId: last.counterpartyId,
      variable: amounts.some((a) => Math.abs(a - typical) > typical * 0.03),
      occurrences: daily.length,
      lastAt: last.occurredAt.toISOString(),
      nextAt: next.toISOString(),
    })
  }
  return out.sort((a, b) => a.nextAt.localeCompare(b.nextAt))
}

/** Suggestions for the user: detected, minus existing rules and dismissals. */
export async function recurringSuggestions(
  userId: string,
): Promise<Result<RecurringSuggestion[], AppError>> {
  return dbTry(async (db) => {
    const walletIds = await accessibleWalletIds(db, userId)
    if (walletIds.length === 0) return []
    const since = new Date(Date.now() - 400 * DAY)
    const rows = await db
      .select({
        id: transactions.id,
        occurredAt: transactions.occurredAt,
        kind: transactions.kind,
        counterpartyId: transactions.counterpartyId,
        label: transactions.counterpartyLabel,
        merchant: counterparties.name,
        categoryId: transactions.categoryId,
        recurringRuleId: transactions.recurringRuleId,
        accountId: postings.accountId,
        amount: postings.amount,
        assetCode: assets.code,
        decimals: assets.decimals,
      })
      .from(transactions)
      .innerJoin(postings, eq(postings.transactionId, transactions.id))
      .innerJoin(accounts, eq(accounts.id, postings.accountId))
      .innerJoin(assets, eq(assets.id, accounts.assetId))
      .leftJoin(
        counterparties,
        eq(counterparties.id, transactions.counterpartyId),
      )
      .where(
        and(
          inArray(accounts.walletId, walletIds),
          isNull(transactions.deletedAt),
          inArray(transactions.kind, ["expense", "income"]),
          eq(postings.isFee, false),
          gte(transactions.occurredAt, since),
        ),
      )
    // Simple one-account payments only.
    const legs = new Map<string, number>()
    for (const r of rows) legs.set(r.id, (legs.get(r.id) ?? 0) + 1)
    const txs: PatternTx[] = []
    for (const r of rows) {
      if (legs.get(r.id) !== 1) continue
      if (r.kind !== "expense" && r.kind !== "income") continue
      const name = r.merchant ?? r.label
      if (!name) continue
      const who = r.counterpartyId ?? `name:${normalizeName(name) || name}`
      txs.push({
        occurredAt: r.occurredAt,
        kind: r.kind,
        key: `${r.kind}:${who}`,
        name,
        counterpartyId: r.counterpartyId,
        categoryId: r.categoryId,
        accountId: r.accountId,
        assetCode: r.assetCode,
        decimals: r.decimals,
        amount: BigInt(r.amount) < 0n ? -BigInt(r.amount) : BigInt(r.amount),
        recurringRuleId: r.recurringRuleId,
      })
    }
    const [rules, dismissed] = await Promise.all([
      db
        .select({ template: recurringRules.template })
        .from(recurringRules)
        .where(eq(recurringRules.userId, userId)),
      db
        .select({ key: recurringDismissals.key })
        .from(recurringDismissals)
        .where(eq(recurringDismissals.userId, userId)),
    ])
    const ruleWho = new Set<string>()
    for (const r of rules) {
      const t = r.template as {
        counterparty?: unknown
        counterpartyId?: unknown
      }
      if (typeof t.counterpartyId === "string") ruleWho.add(t.counterpartyId)
      if (typeof t.counterparty === "string")
        ruleWho.add(normalizeName(t.counterparty))
    }
    const skip = new Set(dismissed.map((d) => d.key))
    return detectRecurring(txs).filter(
      (s) =>
        !skip.has(s.key) &&
        !(s.counterpartyId && ruleWho.has(s.counterpartyId)) &&
        !ruleWho.has(normalizeName(s.name)),
    )
  }, "Failed to find recurring payments")
}

export async function dismissRecurringSuggestion(
  userId: string,
  key: string,
): Promise<Result<void, AppError>> {
  const result = await dbTry(async (db) => {
    await db
      .insert(recurringDismissals)
      .values({ userId, key })
      .onConflictDoNothing()
  }, "Failed to dismiss")
  if (result.isOk())
    publishToUser(userId, { type: "changed", scopes: ["recurring"] })
  return result
}
