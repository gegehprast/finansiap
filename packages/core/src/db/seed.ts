import { err, ok, type Result } from "@bunkit/result"
import { DatabaseError } from "@core/core/errors"
import { logger } from "@core/core/logger"
import { getDatabase } from "@core/db/client"
import { assets, categories, type NewAsset } from "@core/db/schemas"
import type { CategoryKind } from "@finansiap/shared"
import { sql } from "drizzle-orm"

/** [code, name, decimals] */
const FIAT: Array<[string, string, number]> = [
  ["USD", "US Dollar", 2],
  ["EUR", "Euro", 2],
  ["GBP", "British Pound", 2],
  ["IDR", "Indonesian Rupiah", 2],
  ["SGD", "Singapore Dollar", 2],
  ["MYR", "Malaysian Ringgit", 2],
  ["THB", "Thai Baht", 2],
  ["PHP", "Philippine Peso", 2],
  ["VND", "Vietnamese Dong", 0],
  ["JPY", "Japanese Yen", 0],
  ["KRW", "South Korean Won", 0],
  ["CNY", "Chinese Yuan", 2],
  ["HKD", "Hong Kong Dollar", 2],
  ["TWD", "New Taiwan Dollar", 2],
  ["INR", "Indian Rupee", 2],
  ["AUD", "Australian Dollar", 2],
  ["NZD", "New Zealand Dollar", 2],
  ["CAD", "Canadian Dollar", 2],
  ["CHF", "Swiss Franc", 2],
  ["SEK", "Swedish Krona", 2],
  ["NOK", "Norwegian Krone", 2],
  ["DKK", "Danish Krone", 2],
  ["AED", "UAE Dirham", 2],
  ["SAR", "Saudi Riyal", 2],
  ["TRY", "Turkish Lira", 2],
  ["BRL", "Brazilian Real", 2],
  ["MXN", "Mexican Peso", 2],
  ["ZAR", "South African Rand", 2],
]

/** [code, name, decimals, coingecko id] */
const CRYPTO: Array<[string, string, number, string]> = [
  ["BTC", "Bitcoin", 8, "bitcoin"],
  ["ETH", "Ethereum", 18, "ethereum"],
  ["USDT", "Tether", 6, "tether"],
  ["USDC", "USD Coin", 6, "usd-coin"],
  ["DAI", "Dai", 18, "dai"],
  ["BNB", "BNB", 18, "binancecoin"],
  ["SOL", "Solana", 9, "solana"],
  ["XRP", "XRP", 6, "ripple"],
  ["ADA", "Cardano", 6, "cardano"],
  ["DOGE", "Dogecoin", 8, "dogecoin"],
  ["TRX", "TRON", 6, "tron"],
  ["TON", "Toncoin", 9, "the-open-network"],
  ["POL", "Polygon", 18, "polygon-ecosystem-token"],
  ["ARB", "Arbitrum", 18, "arbitrum"],
  ["OP", "Optimism", 18, "optimism"],
  ["AVAX", "Avalanche", 18, "avalanche-2"],
  ["LINK", "Chainlink", 18, "chainlink"],
  ["SUI", "Sui", 9, "sui"],
]

/**
 * Insert the built-in assets. Idempotent: existing codes are left alone.
 */
export async function seedAssets(): Promise<Result<number, DatabaseError>> {
  const dbResult = getDatabase()
  if (dbResult.isErr()) return err(dbResult.error)
  const rows: NewAsset[] = [
    ...FIAT.map(([code, name, decimals]) => ({
      code,
      name,
      decimals,
      kind: "fiat" as const,
    })),
    ...CRYPTO.map(([code, name, decimals, priceId]) => ({
      code,
      name,
      decimals,
      priceId,
      kind: "crypto" as const,
    })),
  ]
  try {
    const inserted = await dbResult.value
      .insert(assets)
      .values(rows)
      .onConflictDoNothing({ target: assets.code })
      .returning({ id: assets.id })
    if (inserted.length > 0) logger.info(`Seeded ${inserted.length} assets`)
    return ok(inserted.length)
  } catch (error) {
    return err(
      new DatabaseError("Failed to seed assets", {
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  }
}

/** [name, kind, icon] */
export const DEFAULT_CATEGORIES: Array<[string, CategoryKind, string]> = [
  ["Food & Drink", "expense", "🍜"],
  ["Groceries", "expense", "🛒"],
  ["Transport", "expense", "🚕"],
  ["Shopping", "expense", "🛍️"],
  ["Bills & Utilities", "expense", "💡"],
  ["Housing", "expense", "🏠"],
  ["Health", "expense", "💊"],
  ["Entertainment", "expense", "🎬"],
  ["Subscriptions", "expense", "🔁"],
  ["Travel", "expense", "✈️"],
  ["Education", "expense", "📚"],
  ["Personal Care", "expense", "💈"],
  ["Gifts & Donations", "expense", "🎁"],
  ["Fees & Charges", "expense", "🧾"],
  ["Other", "expense", "📦"],
  ["Salary", "income", "💼"],
  ["Business", "income", "🏪"],
  ["Investment", "income", "📈"],
  ["Gift", "income", "🎉"],
  ["Refund", "income", "↩️"],
  ["Other Income", "income", "💰"],
]

/** Give a new user the default category set. */
export async function seedUserCategories(
  userId: string,
): Promise<Result<void, DatabaseError>> {
  const dbResult = getDatabase()
  if (dbResult.isErr()) return err(dbResult.error)
  try {
    const db = dbResult.value
    const existing = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(categories)
      .where(sql`${categories.userId} = ${userId}`)
    if ((existing[0]?.n ?? 0) > 0) return ok(undefined)
    await db.insert(categories).values(
      DEFAULT_CATEGORIES.map(([name, kind, icon], i) => ({
        userId,
        name,
        kind,
        icon,
        sortOrder: i,
      })),
    )
    return ok(undefined)
  } catch (error) {
    return err(
      new DatabaseError("Failed to seed categories", {
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  }
}
