import { err, ok, type Result } from "@bunkit/result"
import {
  type AppError,
  NotFoundError,
  ValidationError,
} from "@core/core/errors"
import {
  type Category,
  categories,
  lineItems,
  transactions,
} from "@core/db/schemas"
import { dbTry } from "@core/db/try"
import { publishToUser } from "@core/services/events"
import { CATEGORY_KINDS } from "@finansiap/shared"
import { and, asc, eq, isNull, sql } from "drizzle-orm"
import { z } from "zod"

export const CategoryInputSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    kind: z.enum(CATEGORY_KINDS),
    icon: z.string().max(20).nullish(),
    color: z.string().max(20).nullish(),
    parentId: z.uuid().nullish(),
    sortOrder: z.number().int().optional(),
    archived: z.boolean().optional(),
  })
  .meta({ id: "CategoryInput" })

export const CategorySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(CATEGORY_KINDS),
    icon: z.string().nullable(),
    color: z.string().nullable(),
    parentId: z.string().nullable(),
    sortOrder: z.number(),
    archived: z.boolean(),
    /** Frecency: each use counts 1, halving every 30 days. Higher = show first. */
    usage: z.number(),
  })
  .meta({ id: "Category" })

export function toCategoryDto(
  c: Category & { usage?: number },
): z.infer<typeof CategorySchema> {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    icon: c.icon,
    color: c.color,
    parentId: c.parentId,
    sortOrder: c.sortOrder,
    archived: c.archived,
    usage: c.usage ?? 0,
  }
}

export async function listCategories(
  userId: string,
): Promise<Result<Array<Category & { usage: number }>, AppError>> {
  return dbTry(async (db) => {
    const usage = db
      .select({
        categoryId: transactions.categoryId,
        score:
          sql<number>`sum(power(0.5, greatest(0, extract(epoch from now() - ${transactions.occurredAt})) / 2592000.0))`.as(
            "score",
          ),
      })
      .from(transactions)
      .where(isNull(transactions.deletedAt))
      .groupBy(transactions.categoryId)
      .as("usage")
    const rows = await db
      .select({ c: categories, score: usage.score })
      .from(categories)
      .leftJoin(usage, eq(usage.categoryId, categories.id))
      .where(eq(categories.userId, userId))
      .orderBy(
        asc(categories.kind),
        asc(categories.sortOrder),
        asc(categories.name),
      )
    return rows.map((r) => ({ ...r.c, usage: Number(r.score ?? 0) }))
  }, "Failed to list categories")
}

export async function createCategory(
  userId: string,
  input: z.infer<typeof CategoryInputSchema>,
): Promise<Result<Category, AppError>> {
  const result = await dbTry(async (db) => {
    const [row] = await db
      .insert(categories)
      .values({
        userId,
        name: input.name,
        kind: input.kind,
        icon: input.icon ?? null,
        color: input.color ?? null,
        parentId: input.parentId ?? null,
        sortOrder: input.sortOrder ?? 100,
      })
      .returning()
    if (!row) throw new Error("Insert returned nothing")
    return row
  }, "Failed to create category")
  if (result.isOk())
    publishToUser(userId, { type: "changed", scopes: ["categories"] })
  return result
}

export async function updateCategory(
  userId: string,
  id: string,
  input: Partial<z.infer<typeof CategoryInputSchema>>,
): Promise<Result<Category, AppError>> {
  const result = await dbTry(async (db) => {
    if (input.parentId === id) {
      throw new ValidationError("A category cannot be its own parent")
    }
    const [row] = await db
      .update(categories)
      .set({ ...input, updatedAt: new Date() })
      .where(and(eq(categories.id, id), eq(categories.userId, userId)))
      .returning()
    if (!row) throw new NotFoundError("Category not found")
    return row
  }, "Failed to update category")
  if (result.isOk()) {
    publishToUser(userId, {
      type: "changed",
      scopes: ["categories", "transactions"],
    })
  }
  return result
}

/**
 * Delete a category. Transactions using it move to `replaceWith` (or become
 * uncategorised).
 */
export async function deleteCategory(
  userId: string,
  id: string,
  replaceWith?: string | null,
): Promise<Result<void, AppError>> {
  const result = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: categories.id })
          .from(categories)
          .where(and(eq(categories.id, id), eq(categories.userId, userId)))
        if (!row) throw new NotFoundError("Category not found")
        if (replaceWith) {
          const [target] = await tx
            .select({ id: categories.id })
            .from(categories)
            .where(
              and(
                eq(categories.id, replaceWith),
                eq(categories.userId, userId),
              ),
            )
          if (!target) throw new NotFoundError("Replacement category not found")
          await tx
            .update(transactions)
            .set({ categoryId: replaceWith })
            .where(eq(transactions.categoryId, id))
          await tx
            .update(lineItems)
            .set({ categoryId: replaceWith })
            .where(eq(lineItems.categoryId, id))
        }
        await tx.delete(categories).where(eq(categories.id, id))
      }),
    "Failed to delete category",
  )
  if (result.isErr()) return err(result.error)
  publishToUser(userId, {
    type: "changed",
    scopes: ["categories", "transactions"],
  })
  return ok(undefined)
}
