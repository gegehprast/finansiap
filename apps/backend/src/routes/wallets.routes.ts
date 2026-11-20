import { createRoute } from "@bunkit/server"
import { WALLET_ROLES } from "@finansiap/shared"
import { z } from "zod"
import { fail, requireUserId } from "@/core/http"
import { authMiddleware } from "@/middlewares/auth.middleware"
import {
  AssetInputSchema,
  AssetSchema,
  createAsset,
  listAssets,
  toAssetDto,
} from "@/services/assets"
import {
  CategoryInputSchema,
  CategorySchema,
  createCategory,
  deleteCategory,
  listCategories,
  toCategoryDto,
  updateCategory,
} from "@/services/categories"
import {
  clearManualPrice,
  refreshPrices,
  setManualPrice,
} from "@/services/prices"
import {
  addAccount,
  CreateWalletSchema,
  createWallet,
  deleteWallet,
  getWallet,
  listMembers,
  listWallets,
  MemberSchema,
  removeMember,
  setAccountArchived,
  shareWallet,
  updateWallet,
  WalletInputSchema,
  WalletSchema,
} from "@/services/wallets"

const Ok = z.object({ ok: z.boolean() })

// ---------------------------------------------------------------------------
// Wallets
// ---------------------------------------------------------------------------

createRoute("GET", "/api/wallets")
  .openapi({
    operationId: "listWallets",
    summary: "List wallets with balances",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(z.object({ archived: z.enum(["true", "false"]).optional() }))
  .response(z.array(WalletSchema))
  .handler(async ({ ctx, query, res }) => {
    const list = await listWallets(requireUserId(ctx), {
      includeArchived: query.archived === "true",
    })
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value)
  })

createRoute("POST", "/api/wallets")
  .openapi({
    operationId: "createWallet",
    summary: "Create wallet",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(CreateWalletSchema)
  .response(WalletSchema)
  .handler(async ({ ctx, body, res }) => {
    const wallet = await createWallet(requireUserId(ctx), body)
    if (wallet.isErr()) return fail(res, wallet.error)
    return res.created(wallet.value)
  })

createRoute("GET", "/api/wallets/:id")
  .openapi({
    operationId: "getWallet",
    summary: "Get wallet",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(WalletSchema)
  .handler(async ({ ctx, params, res }) => {
    const wallet = await getWallet(requireUserId(ctx), params.id)
    if (wallet.isErr()) return fail(res, wallet.error)
    return res.ok(wallet.value)
  })

createRoute("PATCH", "/api/wallets/:id")
  .openapi({
    operationId: "updateWallet",
    summary: "Update wallet",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(
    WalletInputSchema.partial().extend({ archived: z.boolean().optional() }),
  )
  .response(WalletSchema)
  .handler(async ({ ctx, params, body, res }) => {
    const wallet = await updateWallet(requireUserId(ctx), params.id, body)
    if (wallet.isErr()) return fail(res, wallet.error)
    return res.ok(wallet.value)
  })

createRoute("DELETE", "/api/wallets/:id")
  .openapi({
    operationId: "deleteWallet",
    summary: "Delete wallet and its transactions",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await deleteWallet(requireUserId(ctx), params.id)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("POST", "/api/wallets/:id/accounts")
  .openapi({
    operationId: "addWalletAsset",
    summary: "Add an asset to a wallet",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(
    z.object({
      assetCode: z.string().trim().min(1).max(20),
      openingBalance: z.string().trim().optional(),
    }),
  )
  .response(WalletSchema)
  .handler(async ({ ctx, params, body, res }) => {
    const wallet = await addAccount(
      requireUserId(ctx),
      params.id,
      body.assetCode,
      body.openingBalance,
    )
    if (wallet.isErr()) return fail(res, wallet.error)
    return res.ok(wallet.value)
  })

createRoute("PATCH", "/api/accounts/:id")
  .openapi({
    operationId: "updateAccount",
    summary: "Archive / unarchive an account",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(z.object({ archived: z.boolean() }))
  .response(Ok)
  .handler(async ({ ctx, params, body, res }) => {
    const result = await setAccountArchived(
      requireUserId(ctx),
      params.id,
      body.archived,
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("GET", "/api/wallets/:id/members")
  .openapi({
    operationId: "listWalletMembers",
    summary: "Who can see this wallet",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(z.array(MemberSchema))
  .handler(async ({ ctx, params, res }) => {
    const list = await listMembers(requireUserId(ctx), params.id)
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value)
  })

createRoute("POST", "/api/wallets/:id/members")
  .openapi({
    operationId: "shareWallet",
    summary: "Share wallet with a user",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(z.object({ email: z.email(), role: z.enum(WALLET_ROLES) }))
  .response(Ok)
  .handler(async ({ ctx, params, body, res }) => {
    const result = await shareWallet(
      requireUserId(ctx),
      params.id,
      body.email,
      body.role,
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("DELETE", "/api/wallets/:id/members/:userId")
  .openapi({
    operationId: "removeWalletMember",
    summary: "Remove member / leave wallet",
    tags: ["Wallets"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await removeMember(
      requireUserId(ctx),
      params.id,
      params.userId,
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

createRoute("GET", "/api/assets")
  .openapi({
    operationId: "listAssets",
    summary: "Currencies and tokens",
    tags: ["Assets"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(z.array(AssetSchema))
  .handler(async ({ res }) => {
    const list = await listAssets()
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value)
  })

createRoute("POST", "/api/assets")
  .openapi({
    operationId: "createAsset",
    summary: "Add a custom token or currency",
    tags: ["Assets"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(AssetInputSchema)
  .response(AssetSchema)
  .handler(async ({ ctx, body, res }) => {
    const asset = await createAsset(requireUserId(ctx), body)
    if (asset.isErr()) return fail(res, asset.error)
    if (asset.value.priceId) void refreshPrices()
    return res.created(toAssetDto(asset.value, body.usdPrice ?? null))
  })

createRoute("PUT", "/api/assets/:id/price")
  .openapi({
    operationId: "setAssetPrice",
    summary: "Set or clear a manual USD price",
    tags: ["Assets"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(z.object({ usdPrice: z.number().positive().nullable() }))
  .response(Ok)
  .handler(async ({ params, body, res }) => {
    const result =
      body.usdPrice === null
        ? await clearManualPrice(params.id)
        : await setManualPrice(params.id, body.usdPrice)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("POST", "/api/assets/refresh-prices")
  .openapi({
    operationId: "refreshPrices",
    summary: "Fetch latest prices now",
    tags: ["Assets"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(z.object({ updated: z.number() }))
  .handler(async ({ res }) => {
    const result = await refreshPrices()
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ updated: result.value })
  })

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

createRoute("GET", "/api/categories")
  .openapi({
    operationId: "listCategories",
    summary: "List categories",
    tags: ["Categories"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(z.array(CategorySchema))
  .handler(async ({ ctx, res }) => {
    const list = await listCategories(requireUserId(ctx))
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value.map(toCategoryDto))
  })

createRoute("POST", "/api/categories")
  .openapi({
    operationId: "createCategory",
    summary: "Create category",
    tags: ["Categories"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(CategoryInputSchema)
  .response(CategorySchema)
  .handler(async ({ ctx, body, res }) => {
    const cat = await createCategory(requireUserId(ctx), body)
    if (cat.isErr()) return fail(res, cat.error)
    return res.created(toCategoryDto(cat.value))
  })

createRoute("PATCH", "/api/categories/:id")
  .openapi({
    operationId: "updateCategory",
    summary: "Update category",
    tags: ["Categories"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(CategoryInputSchema.partial())
  .response(CategorySchema)
  .handler(async ({ ctx, params, body, res }) => {
    const cat = await updateCategory(requireUserId(ctx), params.id, body)
    if (cat.isErr()) return fail(res, cat.error)
    return res.ok(toCategoryDto(cat.value))
  })

createRoute("DELETE", "/api/categories/:id")
  .openapi({
    operationId: "deleteCategory",
    summary: "Delete category (optionally move its transactions)",
    tags: ["Categories"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(z.object({ replaceWith: z.uuid().optional() }))
  .response(Ok)
  .handler(async ({ ctx, params, query, res }) => {
    const result = await deleteCategory(
      requireUserId(ctx),
      params.id,
      query.replaceWith,
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })
