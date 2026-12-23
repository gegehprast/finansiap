import { err, type Result } from "@bunkit/result"
import { type AppError, ConflictError, NotFoundError } from "@core/core/errors"
import { type Asset, assets } from "@core/db/schemas"
import { dbTry } from "@core/db/try"
import { latestPrices } from "@core/services/prices"
import { ASSET_KINDS } from "@finansiap/shared"
import { asc, eq } from "drizzle-orm"
import { z } from "zod"

export const AssetSchema = z
  .object({
    id: z.string(),
    code: z.string(),
    name: z.string(),
    kind: z.enum(ASSET_KINDS),
    decimals: z.number(),
    priceId: z.string().nullable(),
    usdPrice: z.number().nullable(),
    manualPrice: z.boolean(),
  })
  .meta({ id: "Asset" })

export const AssetInputSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1)
      .max(20)
      .regex(/^[A-Za-z0-9.$_-]+$/, "Letters and digits only"),
    name: z.string().trim().min(1).max(100),
    kind: z.enum(ASSET_KINDS),
    decimals: z.number().int().min(0).max(30),
    priceId: z.string().trim().max(100).nullish(),
    usdPrice: z.number().positive().nullish(),
  })
  .meta({ id: "AssetInput" })

export async function listAssets(): Promise<
  Result<Array<z.infer<typeof AssetSchema>>, AppError>
> {
  const prices = await latestPrices()
  if (prices.isErr()) return err(prices.error)
  return dbTry(async (db) => {
    const rows = await db
      .select()
      .from(assets)
      .orderBy(asc(assets.kind), asc(assets.code))
    return rows.map((a) => toAssetDto(a, prices.value.get(a.id) ?? null))
  }, "Failed to list assets")
}

export function toAssetDto(
  a: Asset,
  usdPrice: number | null,
): z.infer<typeof AssetSchema> {
  return {
    id: a.id,
    code: a.code,
    name: a.name,
    kind: a.kind,
    decimals: a.decimals,
    priceId: a.priceId,
    usdPrice,
    manualPrice: a.manualUsdPrice !== null,
  }
}

export async function createAsset(
  userId: string,
  input: z.infer<typeof AssetInputSchema>,
): Promise<Result<Asset, AppError>> {
  return dbTry(async (db) => {
    const code = input.code.toUpperCase()
    const [existing] = await db
      .select({ id: assets.id })
      .from(assets)
      .where(eq(assets.code, code))
    if (existing) throw new ConflictError(`${code} already exists`)
    const [row] = await db
      .insert(assets)
      .values({
        code,
        name: input.name,
        kind: input.kind,
        decimals: input.decimals,
        priceId: input.priceId ?? null,
        manualUsdPrice:
          input.usdPrice === null || input.usdPrice === undefined
            ? null
            : String(input.usdPrice),
        createdBy: userId,
      })
      .returning()
    if (!row) throw new Error("Insert returned nothing")
    return row
  }, "Failed to create asset")
}

export async function getAsset(id: string): Promise<Result<Asset, AppError>> {
  return dbTry(async (db) => {
    const [row] = await db.select().from(assets).where(eq(assets.id, id))
    if (!row) throw new NotFoundError("Asset not found")
    return row
  }, "Failed to load asset")
}
