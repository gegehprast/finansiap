import { err, ok, type Result } from "@bunkit/result"
import { config } from "@core/config"
import type { AppError } from "@core/core/errors"
import { logger } from "@core/core/logger"
import { outboundFetch } from "@core/core/net"
import { REDIS_KEYS, redis } from "@core/core/redis"
import { type Asset, assetPrices, assets } from "@core/db/schemas"
import { type DbOrTx, dbTry } from "@core/db/try"
import { BASE_CURRENCY } from "@finansiap/shared"
import { and, desc, eq, isNotNull, lte, sql } from "drizzle-orm"

/**
 * USD prices for assets.
 *
 * Fiat:   open.er-api.com (free, no key, ~160 currencies, daily)
 * Crypto: CoinGecko simple price (free, no key)
 * Manual: assets.manual_usd_price always wins.
 *
 * Only public price data is fetched — no user data ever leaves the server.
 */

export type PriceMap = Map<string, number> // assetId -> USD per 1 unit

const CACHE_TTL_SECONDS = 600

export function today(): string {
  return new Date().toISOString().slice(0, 10)
}

/** Latest USD price for every asset that has one. Cached in Redis. */
export async function latestPrices(): Promise<Result<PriceMap, AppError>> {
  try {
    const cached = await redis().get(REDIS_KEYS.fxLatest)
    if (cached) {
      return ok(
        new Map(Object.entries(JSON.parse(cached) as Record<string, number>)),
      )
    }
  } catch (error) {
    logger.warn("Price cache read failed", { error: String(error) })
  }

  const result = await dbTry(async (db) => {
    const rows = await db.execute<{
      asset_id: string
      usd_price: string
    }>(sql`
      SELECT DISTINCT ON (asset_id) asset_id, usd_price
      FROM ${assetPrices}
      ORDER BY asset_id, day DESC
    `)
    const all = await db
      .select({
        id: assets.id,
        code: assets.code,
        manual: assets.manualUsdPrice,
      })
      .from(assets)
    const map: PriceMap = new Map()
    for (const r of rows.rows) map.set(r.asset_id, Number(r.usd_price))
    for (const a of all) {
      if (a.code === BASE_CURRENCY) map.set(a.id, 1)
      if (a.manual !== null) map.set(a.id, Number(a.manual))
    }
    return map
  }, "Failed to load prices")

  if (result.isOk()) {
    try {
      await redis().set(
        REDIS_KEYS.fxLatest,
        JSON.stringify(Object.fromEntries(result.value)),
        "EX",
        CACHE_TTL_SECONDS,
      )
    } catch {
      // cache is best-effort
    }
  }
  return result
}

export async function invalidatePriceCache(): Promise<void> {
  try {
    await redis().del(REDIS_KEYS.fxLatest)
  } catch {
    // best-effort
  }
}

/**
 * USD price of an asset on a given day (latest known price on or before it),
 * falling back to the latest price overall. Null when nothing is known.
 */
export async function priceOnDay(
  db: DbOrTx,
  asset: Pick<Asset, "id" | "code" | "manualUsdPrice">,
  day: string,
): Promise<number | null> {
  if (asset.code === BASE_CURRENCY) return 1
  const [onOrBefore] = await db
    .select({ p: assetPrices.usdPrice })
    .from(assetPrices)
    .where(and(eq(assetPrices.assetId, asset.id), lte(assetPrices.day, day)))
    .orderBy(desc(assetPrices.day))
    .limit(1)
  if (onOrBefore) return Number(onOrBefore.p)
  if (asset.manualUsdPrice !== null) return Number(asset.manualUsdPrice)
  const [any] = await db
    .select({ p: assetPrices.usdPrice })
    .from(assetPrices)
    .where(eq(assetPrices.assetId, asset.id))
    .orderBy(desc(assetPrices.day))
    .limit(1)
  return any ? Number(any.p) : null
}

interface ErApiResponse {
  result: string
  rates?: Record<string, number>
}

type CoinGeckoResponse = Record<string, { usd?: number }>

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await outboundFetch(url, {
      headers: { accept: "application/json", "user-agent": "finansiap" },
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) {
      logger.warn("Price fetch failed", { url, status: res.status })
      return null
    }
    return (await res.json()) as T
  } catch (error) {
    logger.warn("Price fetch error", { url, error: String(error) })
    return null
  }
}

/** Fetch today's prices and store them. Safe to call often (locked + daily rows). */
export async function refreshPrices(): Promise<Result<number, AppError>> {
  if (config.FX_DISABLED) return ok(0)
  try {
    const got = await redis().set(
      REDIS_KEYS.fxFetchLock,
      "1",
      "EX",
      "120",
      "NX",
    )
    if (got === null) return ok(0)
  } catch {
    // continue without lock
  }

  const assetRows = await dbTry(
    (db) => db.select().from(assets),
    "Failed to list assets",
  )
  if (assetRows.isErr()) return err(assetRows.error)

  const day = today()
  const values: Array<{ assetId: string; usdPrice: string; source: string }> =
    []

  const fx = await fetchJson<ErApiResponse>(
    "https://open.er-api.com/v6/latest/USD",
  )
  if (fx?.result === "success" && fx.rates) {
    for (const a of assetRows.value) {
      if (a.kind !== "fiat") continue
      const rate = fx.rates[a.code]
      if (rate && rate > 0) {
        values.push({
          assetId: a.id,
          usdPrice: (1 / rate).toPrecision(18),
          source: "er-api",
        })
      }
    }
  }

  const geckoIds = assetRows.value
    .filter((a) => a.priceId)
    .map((a) => a.priceId as string)
  if (geckoIds.length > 0) {
    const cg = await fetchJson<CoinGeckoResponse>(
      `https://api.coingecko.com/api/v3/simple/price?vs_currencies=usd&ids=${encodeURIComponent(geckoIds.join(","))}`,
    )
    if (cg) {
      for (const a of assetRows.value) {
        const usd = a.priceId ? cg[a.priceId]?.usd : undefined
        if (usd && usd > 0) {
          values.push({
            assetId: a.id,
            usdPrice: usd.toPrecision(18),
            source: "coingecko",
          })
        }
      }
    }
  }

  if (values.length === 0) return ok(0)

  const saved = await dbTry(async (db) => {
    await db
      .insert(assetPrices)
      .values(values.map((v) => ({ ...v, day })))
      .onConflictDoUpdate({
        target: [assetPrices.assetId, assetPrices.day],
        set: {
          usdPrice: sql`excluded.usd_price`,
          source: sql`excluded.source`,
          fetchedAt: sql`now()`,
        },
      })
    return values.length
  }, "Failed to store prices")

  await invalidatePriceCache()
  if (saved.isOk()) logger.info(`Refreshed ${saved.value} prices`)
  return saved
}

/** Store a manual price for today (and as override when `override`). */
export async function setManualPrice(
  assetId: string,
  usdPrice: number,
): Promise<Result<void, AppError>> {
  const result = await dbTry(async (db) => {
    await db
      .update(assets)
      .set({ manualUsdPrice: String(usdPrice), updatedAt: new Date() })
      .where(eq(assets.id, assetId))
  }, "Failed to set price")
  await invalidatePriceCache()
  return result
}

export async function clearManualPrice(
  assetId: string,
): Promise<Result<void, AppError>> {
  const result = await dbTry(async (db) => {
    await db
      .update(assets)
      .set({ manualUsdPrice: null, updatedAt: new Date() })
      .where(and(eq(assets.id, assetId), isNotNull(assets.manualUsdPrice)))
  }, "Failed to clear price")
  await invalidatePriceCache()
  return result
}

let timer: ReturnType<typeof setInterval> | null = null

export function startPriceRefresher(): void {
  if (config.FX_DISABLED || timer) return
  void refreshPrices()
  timer = setInterval(
    () => void refreshPrices(),
    config.FX_REFRESH_MINUTES * 60 * 1000,
  )
}

export function stopPriceRefresher(): void {
  if (timer) clearInterval(timer)
  timer = null
}
