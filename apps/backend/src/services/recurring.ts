import { err, ok, type Result } from "@bunkit/result"
import { and, asc, eq, lte } from "drizzle-orm"
import { z } from "zod"
import { type AppError, NotFoundError } from "@/core/errors"
import { logger } from "@/core/logger"
import { REDIS_KEYS, redis } from "@/core/redis"
import { getDatabase } from "@/db/client"
import {
  RECURRING_INTERVALS,
  type RecurringInterval,
  type RecurringRule,
  recurringRules,
} from "@/db/schemas"
import { dbTry } from "@/db/try"
import { notifyWalletMembers, publishToUser } from "@/services/events"
import {
  createTransactionInTx,
  type TransactionInput,
  TransactionInputSchema,
} from "@/services/transactions"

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
          while (next <= new Date() && runs < MAX_CATCHUP) {
            if (rule.endAt && next > rule.endAt) break
            const template = TransactionInputSchema.parse(
              rule.template,
            ) as TransactionInput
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
