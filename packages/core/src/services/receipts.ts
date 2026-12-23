import { err, ok, type Result } from "@bunkit/result"
import { config } from "@core/config"
import {
  type AppError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@core/core/errors"
import { logger } from "@core/core/logger"
import { REDIS_KEYS, redis } from "@core/core/redis"
import {
  accounts,
  assets,
  type Receipt,
  type ReceiptSource,
  receipts,
  transactions,
} from "@core/db/schemas"
import { dbTry } from "@core/db/try"
import { assertWalletRole } from "@core/services/access"
import { notifyWalletMembers, publishToUser } from "@core/services/events"
import { NOT_CONFIGURED } from "@core/services/inference/client"
import { DraftSchema } from "@core/services/inference/resolve"
import {
  ALLOWED_IMAGE_TYPES,
  deleteFiles,
  extensionFor,
  saveFile,
  sha256,
} from "@core/services/storage"
import { createTransactionInTx } from "@core/services/transactions"
import { balancesByAccount } from "@core/services/wallets"
import {
  parseAmount,
  RECEIPT_STATUSES,
  type TxOrigin,
  toDecimalString,
} from "@finansiap/shared"
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm"
import { z } from "zod"

export const ReceiptSchema = z
  .object({
    id: z.string(),
    status: z.enum(RECEIPT_STATUSES),
    source: z.string(),
    fileName: z.string().nullable(),
    pageCount: z.number(),
    hasText: z.boolean(),
    textPreview: z.string().nullable(),
    docType: z.string().nullable(),
    draft: DraftSchema.nullable(),
    model: z.string().nullable(),
    error: z.string().nullable(),
    attempts: z.number(),
    durationMs: z.number().nullable(),
    transactionIds: z.array(z.string()),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: "Receipt" })

export type ReceiptDto = z.infer<typeof ReceiptSchema>

export function toReceiptDto(r: Receipt): ReceiptDto {
  const draft = r.draft ? DraftSchema.safeParse(r.draft) : null
  return {
    id: r.id,
    status: r.status,
    source: r.source,
    fileName: r.fileName,
    pageCount: r.imagePaths.length,
    hasText: !!r.textContent,
    textPreview: r.textContent ? r.textContent.slice(0, 400) : null,
    docType: r.docType,
    draft: draft?.success ? draft.data : null,
    model: r.model,
    error: r.error,
    attempts: r.attempts,
    durationMs: r.durationMs,
    transactionIds: r.transactionIds,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }
}

export interface ReceiptJob {
  receiptId: string
  timezone: string | null
}

export async function enqueue(job: ReceiptJob): Promise<void> {
  await redis().lpush(REDIS_KEYS.inferenceQueue, JSON.stringify(job))
}

/** Scans that failed only because no scanner was set up: read them now. */
export async function requeueUnscanned(): Promise<number> {
  const rows = await dbTry(
    (db) =>
      db
        .update(receipts)
        .set({
          status: "queued",
          error: null,
          attempts: 0,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(receipts.status, "failed"),
            eq(receipts.error, NOT_CONFIGURED),
          ),
        )
        .returning({ id: receipts.id, userId: receipts.userId }),
    "Failed to re-queue scans",
  )
  if (rows.isErr()) return 0
  for (const r of rows.value) {
    await enqueue({ receiptId: r.id, timezone: null })
    publishToUser(r.userId, {
      type: "receipt",
      receiptId: r.id,
      status: "queued",
    })
  }
  return rows.value.length
}

export async function queueLength(): Promise<number> {
  try {
    return await redis().llen(REDIS_KEYS.inferenceQueue)
  } catch {
    return 0
  }
}

const MAX_PAGES = 6

/** Transaction origin for a scan source. */
export function originForSource(source: ReceiptSource): TxOrigin {
  switch (source) {
    case "camera":
      return "camera"
    case "share":
      return "share"
    case "text":
    case "paste":
      return "paste"
    default:
      return "upload"
  }
}

/**
 * Store an upload and queue it for inference.
 * `files` are images (the client renders PDFs to images and passes their
 * text layer as `text`).
 */
export async function createReceipt(
  userId: string,
  input: {
    files: File[]
    text: string | null
    source: ReceiptSource
    timezone: string | null
    hintWalletId: string | null
    force: boolean
    originalName: string | null
    originalMime: string | null
  },
): Promise<Result<ReceiptDto, AppError>> {
  const text = input.text?.trim() || null
  if (input.files.length === 0 && !text) {
    return err(
      new ValidationError("Nothing to scan: add an image, PDF or text"),
    )
  }
  if (input.files.length > MAX_PAGES) {
    return err(new ValidationError(`At most ${MAX_PAGES} pages per scan`))
  }

  const buffers: Array<{ data: Uint8Array; mime: string }> = []
  for (const f of input.files) {
    if (!ALLOWED_IMAGE_TYPES.has(f.type)) {
      return err(
        new ValidationError(`Unsupported file type ${f.type || "unknown"}`),
      )
    }
    if (f.size > config.MAX_UPLOAD_BYTES) {
      return err(new ValidationError("File too large"))
    }
    buffers.push({ data: new Uint8Array(await f.arrayBuffer()), mime: f.type })
  }
  const hash = await sha256([...buffers.map((b) => b.data), text ?? ""])

  if (input.hintWalletId) {
    const access = await dbTry(
      (db) =>
        assertWalletRole(db, userId, input.hintWalletId as string, "edit"),
      "Failed to check wallet",
    )
    if (access.isErr()) return err(access.error)
  }

  if (!input.force) {
    const dup = await dbTry(async (db) => {
      const [row] = await db
        .select()
        .from(receipts)
        .where(
          and(
            eq(receipts.userId, userId),
            eq(receipts.fileHash, hash),
            sql`${receipts.status} <> 'discarded'`,
          ),
        )
        .orderBy(desc(receipts.createdAt))
        .limit(1)
      return row ?? null
    }, "Failed to check duplicates")
    if (dup.isErr()) return err(dup.error)
    if (dup.value) {
      return err(
        new ConflictError("You already scanned this", {
          receiptId: dup.value.id,
          scannedAt: dup.value.createdAt.toISOString(),
          status: dup.value.status,
        }),
      )
    }
  }

  const imagePaths: string[] = []
  try {
    for (const [i, b] of buffers.entries()) {
      imagePaths.push(
        await saveFile(
          userId,
          `${hash.slice(0, 16)}-${Date.now()}-${i}.${extensionFor(b.mime)}`,
          b.data,
        ),
      )
    }
  } catch (error) {
    await deleteFiles(imagePaths)
    logger.error("Failed to store upload", { error: String(error) })
    return err(new ValidationError("Could not store the file"))
  }

  const created = await dbTry(async (db) => {
    const [row] = await db
      .insert(receipts)
      .values({
        userId,
        source: input.source,
        status: "queued",
        fileName: input.originalName,
        mimeType:
          input.originalMime ??
          buffers[0]?.mime ??
          (text ? "text/plain" : null),
        fileSize: buffers.reduce((s, b) => s + b.data.byteLength, 0) || null,
        fileHash: hash,
        imagePaths,
        textContent: text,
        hintWalletId: input.hintWalletId,
      })
      .returning()
    if (!row) throw new Error("Insert returned nothing")
    return row
  }, "Failed to create receipt")
  if (created.isErr()) {
    await deleteFiles(imagePaths)
    return err(created.error)
  }

  try {
    await enqueue({ receiptId: created.value.id, timezone: input.timezone })
  } catch (error) {
    logger.error("Failed to enqueue receipt", { error: String(error) })
  }
  publishToUser(userId, {
    type: "receipt",
    receiptId: created.value.id,
    status: "queued",
  })
  publishToUser(userId, { type: "changed", scopes: ["receipts"] })
  return ok(toReceiptDto(created.value))
}

async function ownReceipt(
  userId: string,
  id: string,
): Promise<Result<Receipt, AppError>> {
  return dbTry(async (db) => {
    const [row] = await db
      .select()
      .from(receipts)
      .where(and(eq(receipts.id, id), eq(receipts.userId, userId)))
    if (!row) throw new NotFoundError("Scan not found")
    return row
  }, "Failed to load scan")
}

export async function getReceipt(
  userId: string,
  id: string,
): Promise<Result<ReceiptDto, AppError>> {
  return (await ownReceipt(userId, id)).map(toReceiptDto)
}

export async function getReceiptImagePath(
  userId: string,
  id: string,
  page: number,
): Promise<Result<string, AppError>> {
  const r = await ownReceipt(userId, id)
  if (r.isErr()) return err(r.error)
  const path = r.value.imagePaths[page]
  return path ? ok(path) : err(new NotFoundError("Page not found"))
}

export const ReceiptListQuerySchema = z.object({
  status: z.enum(["active", "all", ...RECEIPT_STATUSES]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
})

export async function listReceipts(
  userId: string,
  query: z.infer<typeof ReceiptListQuerySchema>,
): Promise<Result<ReceiptDto[], AppError>> {
  return dbTry(async (db) => {
    const status = query.status ?? "active"
    const statusFilter =
      status === "all"
        ? undefined
        : status === "active"
          ? inArray(receipts.status, [
              "queued",
              "processing",
              "ready",
              "failed",
            ])
          : eq(receipts.status, status)
    const rows = await db
      .select()
      .from(receipts)
      .where(and(eq(receipts.userId, userId), statusFilter))
      .orderBy(desc(receipts.createdAt))
      .limit(query.limit ?? 50)
    return rows.map(toReceiptDto)
  }, "Failed to list scans")
}

export async function retryReceipt(
  userId: string,
  id: string,
  timezone: string | null,
): Promise<Result<ReceiptDto, AppError>> {
  const r = await ownReceipt(userId, id)
  if (r.isErr()) return err(r.error)
  if (r.value.status === "processing" || r.value.status === "queued") {
    return ok(toReceiptDto(r.value))
  }
  const updated = await dbTry(async (db) => {
    // Re-reading a saved scan: forget transactions that were deleted since,
    // so confirming the new reading updates the one that still exists.
    const linked = r.value.transactionIds.length
      ? await db
          .select({ id: transactions.id })
          .from(transactions)
          .where(
            and(
              inArray(transactions.id, r.value.transactionIds),
              isNull(transactions.deletedAt),
            ),
          )
      : []
    const [row] = await db
      .update(receipts)
      .set({
        status: "queued",
        error: null,
        attempts: 0,
        transactionIds: r.value.transactionIds.filter((id) =>
          linked.some((t) => t.id === id),
        ),
        updatedAt: new Date(),
      })
      .where(eq(receipts.id, id))
      .returning()
    if (!row) throw new NotFoundError("Scan not found")
    return row
  }, "Failed to retry")
  if (updated.isErr()) return err(updated.error)
  await enqueue({ receiptId: id, timezone })
  publishToUser(userId, { type: "receipt", receiptId: id, status: "queued" })
  return ok(toReceiptDto(updated.value))
}

/**
 * Add pages to a scan (the next part of a long receipt) and read it again
 * with all of them. Works while it is queued or being read (that run's
 * result is dropped) and after it was saved (the new reading is a draft,
 * like "Read again").
 */
export async function addReceiptPages(
  userId: string,
  id: string,
  files: File[],
  timezone: string | null,
  /** "start" when the new part is the top of the receipt. */
  position: "start" | "end" = "end",
): Promise<Result<ReceiptDto, AppError>> {
  const r = await ownReceipt(userId, id)
  if (r.isErr()) return err(r.error)
  if (files.length === 0) return err(new ValidationError("Add a photo"))
  if (r.value.imagePaths.length === 0 && r.value.textContent) {
    return err(new ValidationError("This scan is text; start a new photo scan"))
  }
  if (r.value.imagePaths.length + files.length > MAX_PAGES) {
    return err(new ValidationError(`At most ${MAX_PAGES} parts per scan`))
  }
  const buffers: Array<{ data: Uint8Array; mime: string }> = []
  for (const f of files) {
    if (!ALLOWED_IMAGE_TYPES.has(f.type)) {
      return err(
        new ValidationError(`Unsupported file type ${f.type || "unknown"}`),
      )
    }
    if (f.size > config.MAX_UPLOAD_BYTES) {
      return err(new ValidationError("File too large"))
    }
    buffers.push({ data: new Uint8Array(await f.arrayBuffer()), mime: f.type })
  }
  const added: string[] = []
  try {
    for (const [i, b] of buffers.entries()) {
      added.push(
        await saveFile(
          userId,
          `${(await sha256([b.data])).slice(0, 16)}-${Date.now()}-p${r.value.imagePaths.length + i}.${extensionFor(b.mime)}`,
          b.data,
        ),
      )
    }
  } catch (error) {
    await deleteFiles(added)
    logger.error("Failed to store page", { error: String(error) })
    return err(new ValidationError("Could not store the file"))
  }

  const updated = await dbTry(async (db) => {
    // Forget transactions that were deleted, as "Read again" does.
    const linked = r.value.transactionIds.length
      ? await db
          .select({ id: transactions.id })
          .from(transactions)
          .where(
            and(
              inArray(transactions.id, r.value.transactionIds),
              isNull(transactions.deletedAt),
            ),
          )
      : []
    // Parts are read in order, top to bottom.
    const imagePaths =
      position === "start"
        ? [...added, ...r.value.imagePaths]
        : [...r.value.imagePaths, ...added]
    const [row] = await db
      .update(receipts)
      .set({
        imagePaths,
        fileHash: await sha256([r.value.fileHash ?? "", ...added]),
        fileSize:
          (r.value.fileSize ?? 0) +
          buffers.reduce((s, b) => s + b.data.byteLength, 0),
        status: "queued",
        error: null,
        attempts: 0,
        transactionIds: r.value.transactionIds.filter((tid) =>
          linked.some((t) => t.id === tid),
        ),
        updatedAt: new Date(),
      })
      .where(eq(receipts.id, id))
      .returning()
    if (!row) throw new NotFoundError("Scan not found")
    return row
  }, "Failed to add the page")
  if (updated.isErr()) {
    await deleteFiles(added)
    return err(updated.error)
  }
  await enqueue({ receiptId: id, timezone })
  publishToUser(userId, { type: "receipt", receiptId: id, status: "queued" })
  publishToUser(userId, { type: "changed", scopes: ["receipts"] })
  return ok(toReceiptDto(updated.value))
}

export async function discardReceipt(
  userId: string,
  id: string,
): Promise<Result<void, AppError>> {
  const r = await ownReceipt(userId, id)
  if (r.isErr()) return err(r.error)
  const result = await dbTry(async (db) => {
    await db
      .update(receipts)
      .set({ status: "discarded", updatedAt: new Date() })
      .where(eq(receipts.id, id))
  }, "Failed to discard")
  if (result.isOk())
    publishToUser(userId, { type: "changed", scopes: ["receipts"] })
  return result
}

/** Permanently delete a scan and its files. Linked transactions stay. */
export async function deleteReceipt(
  userId: string,
  id: string,
): Promise<Result<void, AppError>> {
  const r = await ownReceipt(userId, id)
  if (r.isErr()) return err(r.error)
  const result = await dbTry(async (db) => {
    await db.delete(receipts).where(eq(receipts.id, id))
  }, "Failed to delete scan")
  if (result.isOk()) {
    await deleteFiles(r.value.imagePaths)
    publishToUser(userId, {
      type: "changed",
      scopes: ["receipts", "transactions"],
    })
  }
  return result
}

/**
 * Store what the user changed vs the draft (accuracy tracking, and future
 * prompt improvements).
 */
export async function saveCorrections(
  userId: string,
  id: string,
  corrections: Record<string, { from: unknown; to: unknown }>,
): Promise<Result<void, AppError>> {
  const r = await ownReceipt(userId, id)
  if (r.isErr()) return err(r.error)
  return dbTry(async (db) => {
    await db
      .update(receipts)
      .set({ corrections, updatedAt: new Date() })
      .where(eq(receipts.id, id))
  }, "Failed to save corrections")
}

// ---------------------------------------------------------------------------
// Balance snapshots
// ---------------------------------------------------------------------------

export const ApplyBalancesSchema = z
  .object({
    walletId: z.uuid(),
    rows: z
      .array(
        z.object({
          assetCode: z.string().trim().min(1).max(20),
          /** The balance the wallet should have after applying. */
          balance: z
            .string()
            .trim()
            .regex(/^-?\d+(\.\d+)?$/),
        }),
      )
      .min(1)
      .max(100),
    status: z.enum(["confirmed", "needs_review"]).optional(),
  })
  .meta({ id: "ApplyBalancesInput" })

/**
 * Reconcile a wallet to scanned balances: creates missing accounts and one
 * adjustment per asset whose balance differs.
 */
export async function applyBalances(
  userId: string,
  receiptId: string,
  input: z.infer<typeof ApplyBalancesSchema>,
): Promise<Result<{ adjusted: number }, AppError>> {
  const r = await ownReceipt(userId, receiptId)
  if (r.isErr()) return err(r.error)

  const result = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        await assertWalletRole(tx, userId, input.walletId, "edit")
        const ids: string[] = []
        for (const row of input.rows) {
          const [asset] = await tx
            .select()
            .from(assets)
            .where(eq(assets.code, row.assetCode.toUpperCase()))
          if (!asset)
            throw new ValidationError(`Unknown asset ${row.assetCode}`)
          let [account] = await tx
            .select({ id: accounts.id })
            .from(accounts)
            .where(
              and(
                eq(accounts.walletId, input.walletId),
                eq(accounts.assetId, asset.id),
              ),
            )
          if (!account) {
            ;[account] = await tx
              .insert(accounts)
              .values({ walletId: input.walletId, assetId: asset.id })
              .returning({ id: accounts.id })
          }
          if (!account) throw new Error("Failed to create account")
          const target = parseAmount(row.balance, asset.decimals, {
            round: true,
          })
          if (target === null)
            throw new ValidationError(`Invalid balance for ${asset.code}`)
          const current =
            (await balancesByAccount(tx, [account.id])).get(account.id) ?? 0n
          const delta = target - current
          if (delta === 0n) continue
          const created = await createTransactionInTx(tx, userId, {
            kind: "adjustment",
            accountId: account.id,
            amount: toDecimalString(delta, asset.decimals),
            description: "Balance from scan",
            status: input.status ?? "confirmed",
            origin: originForSource(r.value.source),
            receiptId,
          })
          ids.push(created.id)
        }
        if (ids.length === 0) {
          await tx
            .update(receipts)
            .set({ status: "done", updatedAt: new Date() })
            .where(eq(receipts.id, receiptId))
        }
        return ids.length
      }),
    "Failed to apply balances",
  )
  if (result.isErr()) return err(result.error)
  void notifyWalletMembers(
    [input.walletId],
    ["wallets", "transactions", "receipts"],
  )
  return ok({ adjusted: result.value })
}

/** Mark a ready scan as done without creating anything (e.g. all rows skipped). */
export async function markReceiptDone(
  userId: string,
  id: string,
): Promise<Result<void, AppError>> {
  const r = await ownReceipt(userId, id)
  if (r.isErr()) return err(r.error)
  const result = await dbTry(async (db) => {
    await db
      .update(receipts)
      .set({ status: "done", updatedAt: new Date() })
      .where(eq(receipts.id, id))
  }, "Failed to update scan")
  // Without this the home screen kept showing it as a pending scan.
  if (result.isOk())
    publishToUser(userId, { type: "changed", scopes: ["receipts"] })
  return result
}
