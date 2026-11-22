import { createRoute } from "@bunkit/server"
import { z } from "zod"
import { ValidationError } from "@/core/errors"
import { fail, requireUserId } from "@/core/http"
import { hitRateLimit } from "@/core/redis"
import { RECEIPT_SOURCES, type ReceiptSource } from "@/db/schemas"
import { authMiddleware } from "@/middlewares/auth.middleware"
import { inferenceStatus } from "@/services/inference/ollama"
import {
  ApplyBalancesSchema,
  addReceiptPages,
  applyBalances,
  createReceipt,
  deleteReceipt,
  discardReceipt,
  getReceipt,
  getReceiptImagePath,
  listReceipts,
  markReceiptDone,
  queueLength,
  ReceiptListQuerySchema,
  ReceiptSchema,
  retryReceipt,
  saveCorrections,
} from "@/services/receipts"
import { absolutePath } from "@/services/storage"

const Ok = z.object({ ok: z.boolean() })

/**
 * POST /api/receipts — multipart/form-data:
 *   files[]       image files (PDF pages are rendered client-side)
 *   text          pasted text / PDF text layer (optional)
 *   source        camera | upload | paste | share | text
 *   tz            IANA timezone of the device
 *   hintWalletId  wallet the scan is about (optional)
 *   force         "true" to skip duplicate detection
 *   originalName / originalMime  the file the user picked (e.g. a PDF)
 */
createRoute("POST", "/api/receipts")
  .openapi({
    operationId: "createReceipt",
    summary: "Upload a scan (multipart)",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(ReceiptSchema)
  .handler(async ({ req, ctx, res }) => {
    const userId = requireUserId(ctx)
    const limited = await hitRateLimit("scan", userId, 60, 3600)
    if (limited.isErr()) return fail(res, limited.error)

    const form = await req.formData().catch(() => null)
    if (!form)
      return fail(res, new ValidationError("Expected multipart/form-data"))
    const files = form
      .getAll("files")
      .filter((f): f is File => f instanceof File && f.size > 0)
    const str = (k: string) => {
      const v = form.get(k)
      return typeof v === "string" && v.trim() !== "" ? v : null
    }
    const sourceRaw = str("source") ?? (files.length ? "upload" : "text")
    const source: ReceiptSource = (
      RECEIPT_SOURCES as readonly string[]
    ).includes(sourceRaw)
      ? (sourceRaw as ReceiptSource)
      : "upload"
    const hintWalletId = str("hintWalletId")
    if (hintWalletId && !z.uuid().safeParse(hintWalletId).success) {
      return fail(res, new ValidationError("Invalid hintWalletId"))
    }

    const receipt = await createReceipt(userId, {
      files,
      text: str("text"),
      source,
      timezone: str("tz"),
      hintWalletId,
      force: str("force") === "true",
      originalName:
        str("originalName")?.slice(0, 200) ?? files[0]?.name ?? null,
      originalMime: str("originalMime")?.slice(0, 100) ?? null,
    })
    if (receipt.isErr()) return fail(res, receipt.error)
    return res.created(receipt.value)
  })

/**
 * POST /api/receipts/:id/pages — multipart/form-data:
 *   files[]   more part(s) of a long receipt
 *   position  "end" (default: below the others) or "start" (the top part)
 *   tz        IANA timezone of the device
 */
createRoute("POST", "/api/receipts/:id/pages")
  .openapi({
    operationId: "addReceiptPages",
    summary: "Add a part of a long receipt (above or below) and read it again",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(ReceiptSchema)
  .handler(async ({ req, ctx, params, res }) => {
    const userId = requireUserId(ctx)
    const limited = await hitRateLimit("scan", userId, 60, 3600)
    if (limited.isErr()) return fail(res, limited.error)
    const form = await req.formData().catch(() => null)
    if (!form)
      return fail(res, new ValidationError("Expected multipart/form-data"))
    const files = form
      .getAll("files")
      .filter((f): f is File => f instanceof File && f.size > 0)
    const tz = form.get("tz")
    const receipt = await addReceiptPages(
      userId,
      params.id,
      files,
      typeof tz === "string" && tz ? tz : null,
      form.get("position") === "start" ? "start" : "end",
    )
    if (receipt.isErr()) return fail(res, receipt.error)
    return res.ok(receipt.value)
  })

createRoute("GET", "/api/receipts")
  .openapi({
    operationId: "listReceipts",
    summary: "List scans",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .query(ReceiptListQuerySchema)
  .response(z.array(ReceiptSchema))
  .handler(async ({ ctx, query, res }) => {
    const list = await listReceipts(requireUserId(ctx), query)
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value)
  })

createRoute("GET", "/api/receipts/:id")
  .openapi({
    operationId: "getReceipt",
    summary: "Get a scan with its draft",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(ReceiptSchema)
  .handler(async ({ ctx, params, res }) => {
    const receipt = await getReceipt(requireUserId(ctx), params.id)
    if (receipt.isErr()) return fail(res, receipt.error)
    return res.ok(receipt.value)
  })

createRoute("GET", "/api/receipts/:id/pages/:page")
  .openapi({
    operationId: "getReceiptPage",
    summary: "Scan image",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .handler(async ({ ctx, params, res }) => {
    const page = Number.parseInt(params.page, 10)
    if (!Number.isInteger(page) || page < 0)
      return fail(res, new ValidationError("Bad page"))
    const path = await getReceiptImagePath(requireUserId(ctx), params.id, page)
    if (path.isErr()) return fail(res, path.error)
    const full = absolutePath(path.value)
    if (!full) return res.notFound("Page not found")
    const file = Bun.file(full)
    if (!(await file.exists())) return res.notFound("Page not found")
    return new Response(file, {
      headers: {
        "content-type": file.type,
        "cache-control": "private, max-age=86400",
      },
    })
  })

createRoute("POST", "/api/receipts/:id/retry")
  .openapi({
    operationId: "retryReceipt",
    summary: "Read the scan again",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(z.object({ tz: z.string().max(64).optional() }))
  .response(ReceiptSchema)
  .handler(async ({ ctx, params, body, res }) => {
    const receipt = await retryReceipt(
      requireUserId(ctx),
      params.id,
      body.tz ?? null,
    )
    if (receipt.isErr()) return fail(res, receipt.error)
    return res.ok(receipt.value)
  })

createRoute("POST", "/api/receipts/:id/discard")
  .openapi({
    operationId: "discardReceipt",
    summary: "Discard a scan",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await discardReceipt(requireUserId(ctx), params.id)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("POST", "/api/receipts/:id/done")
  .openapi({
    operationId: "markReceiptDone",
    summary: "Mark a scan handled",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await markReceiptDone(requireUserId(ctx), params.id)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("DELETE", "/api/receipts/:id")
  .openapi({
    operationId: "deleteReceipt",
    summary: "Delete a scan and its files",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(Ok)
  .handler(async ({ ctx, params, res }) => {
    const result = await deleteReceipt(requireUserId(ctx), params.id)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("POST", "/api/receipts/:id/corrections")
  .openapi({
    operationId: "saveReceiptCorrections",
    summary: "Record what the user corrected",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(
    z.object({
      corrections: z.record(
        z.string(),
        z.object({ from: z.unknown(), to: z.unknown() }),
      ),
    }),
  )
  .response(Ok)
  .handler(async ({ ctx, params, body, res }) => {
    const result = await saveCorrections(
      requireUserId(ctx),
      params.id,
      body.corrections,
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("POST", "/api/receipts/:id/apply-balances")
  .openapi({
    operationId: "applyBalances",
    summary: "Reconcile a wallet to scanned balances",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(ApplyBalancesSchema)
  .response(z.object({ adjusted: z.number() }))
  .handler(async ({ ctx, params, body, res }) => {
    const result = await applyBalances(requireUserId(ctx), params.id, body)
    if (result.isErr()) return fail(res, result.error)
    return res.ok(result.value)
  })

createRoute("GET", "/api/inference/status")
  .openapi({
    operationId: "inferenceStatus",
    summary: "Local model status",
    tags: ["Scans"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(
    z.object({
      reachable: z.boolean(),
      url: z.string(),
      model: z.string(),
      modelAvailable: z.boolean(),
      models: z.array(z.string()),
      error: z.string().nullable(),
      queueLength: z.number(),
    }),
  )
  .handler(async ({ res }) => {
    const [status, queued] = await Promise.all([
      inferenceStatus(),
      queueLength(),
    ])
    return res.ok({ ...status, queueLength: queued })
  })
