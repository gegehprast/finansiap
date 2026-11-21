import { and, desc, eq, sql } from "drizzle-orm"
import { type Counterparty, counterparties } from "@/db/schemas"
import type { DbOrTx } from "@/db/try"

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
    categoryId?: string | null
    accountId?: string | null
    rawAlias?: string | null
    /** A new transaction (counts as a confirmation); edits only correct. */
    isNew?: boolean
  },
): Promise<string> {
  const display = name.trim()
  const existing = await matchCounterparty(db, userId, display)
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
