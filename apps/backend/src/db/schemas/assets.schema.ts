import { ASSET_KINDS } from "@finansiap/shared"
import {
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { foreignId, primaryId, timestamps } from "./_helpers"
import { users } from "./users.schema"

/**
 * Assets: currencies and tokens. System-wide (shared by every user).
 * Seeded with common fiat + crypto; users can add custom tokens.
 */
export const assets = pgTable(
  "assets",
  {
    id: primaryId(),
    /** Ticker, upper-case: USD, IDR, BTC, USDC */
    code: text("code").notNull(),
    name: text("name").notNull(),
    kind: text("kind", { enum: ASSET_KINDS }).notNull(),
    /** Number of decimals stored in atomic units. */
    decimals: integer("decimals").notNull(),
    /** CoinGecko id for crypto price lookups (null = no automatic price). */
    priceId: text("price_id"),
    /** Manual USD price override (used when no feed is available). */
    manualUsdPrice: numeric("manual_usd_price", { precision: 38, scale: 18 }),
    createdBy: foreignId("created_by", () => users.id, {
      onDelete: "set null",
    }),
    ...timestamps(),
  },
  (t) => [uniqueIndex("assets_code_idx").on(t.code)],
)

export type Asset = typeof assets.$inferSelect
export type NewAsset = typeof assets.$inferInsert

/**
 * Daily USD price for one unit of an asset. Used for historic valuation.
 */
export const assetPrices = pgTable(
  "asset_prices",
  {
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    usdPrice: numeric("usd_price", { precision: 38, scale: 18 }).notNull(),
    source: text("source").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("asset_prices_asset_day_idx").on(t.assetId, t.day),
    index("asset_prices_day_idx").on(t.day),
  ],
)

export type AssetPrice = typeof assetPrices.$inferSelect
