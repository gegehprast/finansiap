import { err, ok, type Result } from "@bunkit/result"
import {
  type AppError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@core/core/errors"
import {
  type Counterparty,
  categories,
  counterparties,
  transactions,
} from "@core/db/schemas"
import { type DbOrTx, dbTry } from "@core/db/try"
import { assertAccountsEditable } from "@core/services/access"
import { publishToUser } from "@core/services/events"
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm"
import { z } from "zod"

/** Normalise a merchant string for matching: "GRAB*FOOD #123" -> "grabfood". */
export function normalizeName(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\b(pt|cv|tbk|inc|ltd|llc|co|corp|store|shop)\b/g, "")
    .replace(/[^a-z]/g, "")
}

/**
 * Find the user's counterparty for a raw name (exact name, alias, or a
 * normalised containment match for names of 4+ letters).
 */
export async function matchCounterparty(
  db: DbOrTx,
  userId: string,
  raw: string,
): Promise<Counterparty | null> {
  const needle = normalizeName(raw)
  if (!needle) return null
  const lower = raw.trim().toLowerCase()
  const [exact] = await db
    .select()
    .from(counterparties)
    .where(
      and(
        eq(counterparties.userId, userId),
        sql`(lower(${counterparties.name}) = ${lower} OR ${lower} = ANY(${counterparties.aliases}))`,
      ),
    )
    .limit(1)
  if (exact) return exact

  const all = await db
    .select()
    .from(counterparties)
    .where(eq(counterparties.userId, userId))
    .orderBy(desc(counterparties.useCount))
    .limit(500)
  for (const cp of all) {
    const keys = [cp.name, ...cp.aliases].map(normalizeName)
    for (const key of keys) {
      if (!key) continue
      if (key === needle) return cp
      if (
        key.length >= 4 &&
        needle.length >= 4 &&
        (key.includes(needle) || needle.includes(key))
      ) {
        return cp
      }
    }
  }
  return null
}

/** Saves that must agree before a remembered category beats the model. */
export const TRUSTED_CONFIRMATIONS = 2

/** The remembered category, if enough saves agreed on it to trust it. */
export function trustedCategory(cp: Counterparty | null): string | null {
  return cp && cp.categoryConfirmations >= TRUSTED_CONFIRMATIONS
    ? cp.defaultCategoryId
    : null
}

/**
 * Get-or-create a counterparty by display name and learn from this use:
 * remembers the raw alias, default category and default account.
 */
export async function upsertCounterparty(
  db: DbOrTx,
  userId: string,
  name: string,
  learn: {
    /** File under this merchant (if it's the user's) instead of matching by name. */
    id?: string | null
    categoryId?: string | null
    accountId?: string | null
    rawAlias?: string | null
    /** A new transaction (counts as a confirmation); edits only correct. */
    isNew?: boolean
  },
): Promise<string> {
  const display = name.trim()
  const chosen = learn.id
    ? ((
        await db
          .select()
          .from(counterparties)
          .where(
            and(
              eq(counterparties.id, learn.id),
              eq(counterparties.userId, userId),
            ),
          )
      )[0] ?? null)
    : null
  const existing = chosen ?? (await matchCounterparty(db, userId, display))
  const alias = learn.rawAlias?.trim().toLowerCase()

  if (existing) {
    const aliases = new Set(existing.aliases)
    if (alias && alias !== existing.name.toLowerCase()) aliases.add(alias)
    if (display.toLowerCase() !== existing.name.toLowerCase()) {
      aliases.add(display.toLowerCase())
    }
    // Same category again: one more confirmation (only for new transactions,
    // so re-saving one transaction doesn't count twice). Different: start over.
    const category = learn.categoryId ?? null
    const confirmations =
      category === null
        ? existing.categoryConfirmations
        : category === existing.defaultCategoryId
          ? existing.categoryConfirmations + (learn.isNew ? 1 : 0)
          : 1
    await db
      .update(counterparties)
      .set({
        aliases: [...aliases].slice(0, 50),
        defaultCategoryId: category ?? existing.defaultCategoryId,
        categoryConfirmations: confirmations,
        defaultAccountId: learn.accountId ?? existing.defaultAccountId,
        useCount: sql`${counterparties.useCount} + 1`,
        lastUsedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(counterparties.id, existing.id))
    return existing.id
  }

  const [created] = await db
    .insert(counterparties)
    .values({
      userId,
      name: display,
      aliases: alias && alias !== display.toLowerCase() ? [alias] : [],
      defaultCategoryId: learn.categoryId ?? null,
      categoryConfirmations: 1,
      defaultAccountId: learn.accountId ?? null,
      useCount: 1,
      lastUsedAt: new Date(),
    })
    .returning({ id: counterparties.id })
  if (!created) throw new Error("Failed to create counterparty")
  return created.id
}

// ---------------------------------------------------------------------------
// Merchants page: see and correct what is remembered
// ---------------------------------------------------------------------------

export const CounterpartySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    /** Other spellings that match this merchant (lower-cased). */
    aliases: z.array(z.string()),
    categoryId: z.string().nullable(),
    /** Agreed by enough saves to override the model's guess. */
    categoryTrusted: z.boolean(),
    accountId: z.string().nullable(),
    useCount: z.number(),
    lastUsedAt: z.string().nullable(),
    transactionCount: z.number(),
  })
  .meta({ id: "Counterparty" })
export type CounterpartyDto = z.infer<typeof CounterpartySchema>

export const CounterpartyUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    aliases: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    categoryId: z.uuid().nullable().optional(),
    accountId: z.uuid().nullable().optional(),
  })
  .meta({ id: "CounterpartyUpdate" })

function toDto(cp: Counterparty, transactionCount: number): CounterpartyDto {
  return {
    id: cp.id,
    name: cp.name,
    aliases: cp.aliases,
    categoryId: cp.defaultCategoryId,
    categoryTrusted: trustedCategory(cp) !== null,
    accountId: cp.defaultAccountId,
    useCount: cp.useCount,
    lastUsedAt: cp.lastUsedAt?.toISOString() ?? null,
    transactionCount,
  }
}

const txCount = sql<number>`(
  select count(*)::int from ${transactions}
  where ${transactions.counterpartyId} = "counterparties"."id"
    and ${transactions.deletedAt} is null
)`

export async function listCounterparties(
  userId: string,
): Promise<Result<CounterpartyDto[], AppError>> {
  return dbTry(async (db) => {
    const rows = await db
      .select({ cp: counterparties, n: txCount })
      .from(counterparties)
      .where(eq(counterparties.userId, userId))
      .orderBy(desc(counterparties.lastUsedAt), counterparties.name)
    return rows.map((r) => toDto(r.cp, Number(r.n)))
  }, "Failed to list merchants")
}

async function ownCounterparty(
  db: DbOrTx,
  userId: string,
  id: string,
): Promise<Counterparty> {
  const [row] = await db
    .select()
    .from(counterparties)
    .where(and(eq(counterparties.id, id), eq(counterparties.userId, userId)))
  if (!row) throw new NotFoundError("Merchant not found")
  return row
}

async function counterpartyDto(
  db: DbOrTx,
  userId: string,
  id: string,
): Promise<CounterpartyDto> {
  const [row] = await db
    .select({ cp: counterparties, n: txCount })
    .from(counterparties)
    .where(and(eq(counterparties.id, id), eq(counterparties.userId, userId)))
  if (!row) throw new NotFoundError("Merchant not found")
  return toDto(row.cp, Number(row.n))
}

const cleanAliases = (list: string[], name: string) =>
  [...new Set(list.map((a) => a.trim().toLowerCase()).filter(Boolean))]
    .filter((a) => a !== name.trim().toLowerCase())
    .slice(0, 50)

/**
 * Correct a merchant. Renaming keeps the old name as an alias so receipts
 * printed that way still match. A category picked here is trusted right away
 * (the user chose it, not the model).
 */
export async function updateCounterparty(
  userId: string,
  id: string,
  input: z.infer<typeof CounterpartyUpdateSchema>,
): Promise<Result<CounterpartyDto, AppError>> {
  const result = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        const cp = await ownCounterparty(tx, userId, id)
        const name = input.name ?? cp.name
        if (name.toLowerCase() !== cp.name.toLowerCase()) {
          const [clash] = await tx
            .select({ id: counterparties.id })
            .from(counterparties)
            .where(
              and(
                eq(counterparties.userId, userId),
                ne(counterparties.id, id),
                sql`lower(${counterparties.name}) = ${name.toLowerCase()}`,
              ),
            )
          if (clash) {
            throw new ConflictError(
              `"${name}" already exists. Merge into it instead.`,
            )
          }
        }
        if (input.categoryId) {
          const [cat] = await tx
            .select({ id: categories.id })
            .from(categories)
            .where(
              and(
                eq(categories.id, input.categoryId),
                eq(categories.userId, userId),
              ),
            )
          if (!cat) throw new NotFoundError("Category not found")
        }
        if (input.accountId) {
          await assertAccountsEditable(tx, userId, [input.accountId])
        }
        const renamed = name !== cp.name
        const aliases = cleanAliases(
          [...(input.aliases ?? cp.aliases), ...(renamed ? [cp.name] : [])],
          name,
        )
        const categoryChanged =
          input.categoryId !== undefined &&
          input.categoryId !== cp.defaultCategoryId
        await tx
          .update(counterparties)
          .set({
            name,
            aliases,
            ...(input.categoryId !== undefined
              ? {
                  defaultCategoryId: input.categoryId,
                  categoryConfirmations: input.categoryId
                    ? TRUSTED_CONFIRMATIONS
                    : 1,
                }
              : {}),
            ...(input.accountId !== undefined
              ? { defaultAccountId: input.accountId }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(counterparties.id, id))
        return {
          dto: await counterpartyDto(tx, userId, id),
          renamed,
          categoryChanged,
        }
      }),
    "Failed to update merchant",
  )
  if (result.isErr()) return err(result.error)
  publishToUser(userId, {
    type: "changed",
    scopes: result.value.renamed
      ? ["counterparties", "transactions"]
      : ["counterparties"],
  })
  return ok(result.value.dto)
}

/**
 * Merge `sourceId` into `targetId`: its transactions, spellings and use count
 * move over, and it is deleted. The target keeps its own memory, filling gaps
 * from the source.
 */
export async function mergeCounterparties(
  userId: string,
  sourceId: string,
  targetId: string,
): Promise<Result<CounterpartyDto, AppError>> {
  if (sourceId === targetId) {
    return err(new ValidationError("Pick a different merchant to merge into"))
  }
  const result = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        const source = await ownCounterparty(tx, userId, sourceId)
        const target = await ownCounterparty(tx, userId, targetId)
        await tx
          .update(transactions)
          .set({ counterpartyId: targetId })
          .where(eq(transactions.counterpartyId, sourceId))
        const lastUsed = [source.lastUsedAt, target.lastUsedAt]
          .filter((d): d is Date => d !== null)
          .sort((a, b) => b.getTime() - a.getTime())[0]
        await tx
          .update(counterparties)
          .set({
            aliases: cleanAliases(
              [...target.aliases, source.name, ...source.aliases],
              target.name,
            ),
            defaultCategoryId:
              target.defaultCategoryId ?? source.defaultCategoryId,
            categoryConfirmations: target.defaultCategoryId
              ? target.categoryConfirmations
              : source.categoryConfirmations,
            defaultAccountId:
              target.defaultAccountId ?? source.defaultAccountId,
            useCount: target.useCount + source.useCount,
            lastUsedAt: lastUsed ?? null,
            updatedAt: new Date(),
          })
          .where(eq(counterparties.id, targetId))
        await tx.delete(counterparties).where(eq(counterparties.id, sourceId))
        return counterpartyDto(tx, userId, targetId)
      }),
    "Failed to merge merchants",
  )
  if (result.isErr()) return err(result.error)
  publishToUser(userId, {
    type: "changed",
    scopes: ["counterparties", "transactions"],
  })
  return result
}

/**
 * Delete a merchant nothing uses any more. One with transactions would leave
 * them nameless, so those are merged instead.
 */
export async function deleteCounterparty(
  userId: string,
  id: string,
): Promise<Result<void, AppError>> {
  const result = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        await ownCounterparty(tx, userId, id)
        const [used] = await tx
          .select({ id: transactions.id })
          .from(transactions)
          .where(
            and(
              eq(transactions.counterpartyId, id),
              isNull(transactions.deletedAt),
            ),
          )
          .limit(1)
        if (used) {
          throw new ConflictError(
            "Transactions still use this merchant. Merge it into another one instead.",
          )
        }
        await tx.delete(counterparties).where(eq(counterparties.id, id))
      }),
    "Failed to delete merchant",
  )
  if (result.isErr()) return err(result.error)
  publishToUser(userId, { type: "changed", scopes: ["counterparties"] })
  return ok(undefined)
}
