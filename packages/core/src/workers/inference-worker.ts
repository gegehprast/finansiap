import { logger } from "@core/core/logger"
import { blockingRedis, REDIS_KEYS } from "@core/core/redis"
import { getDatabase } from "@core/db/client"
import { receipts } from "@core/db/schemas"
import { publishToUser } from "@core/services/events"
import {
  type ChatMessage,
  chatJson,
  contextSize,
  modelInfo,
} from "@core/services/inference/client"
import {
  bucketCharges,
  dropOverlapRepeats,
  EXTRACTION_JSON_SCHEMA,
  type Extraction,
  ExtractionSchema,
  fixImplausibleItems,
  fixThousandsSeparators,
  implausibleItems,
  missingParts,
  totalsMismatch,
} from "@core/services/inference/extraction"
import {
  retryPrompt,
  systemPrompt,
  userPrompt,
} from "@core/services/inference/prompt"
import {
  loadResolveContext,
  resolveDraft,
  toPromptContext,
} from "@core/services/inference/resolve"
import { enqueue, type ReceiptJob } from "@core/services/receipts"
import { readFileBase64 } from "@core/services/storage"
import { and, eq, inArray } from "drizzle-orm"

/**
 * Inference worker. Runs in the app, one job at a time, pulling from the
 * in-memory queue; queued scans are re-queued from the database on start.
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const MAX_ATTEMPTS = 3
let running = false
let stopped: Promise<void> | null = null

export function startInferenceWorker(): void {
  if (running) return
  running = true
  stopped = loop()
}

export async function stopInferenceWorker(): Promise<void> {
  running = false
  await stopped
}

async function loop(): Promise<void> {
  await recoverStuckJobs()
  logger.info("🧠 Inference worker started")
  while (running) {
    let job: ReceiptJob | null = null
    try {
      const popped = await blockingRedis().brpop(REDIS_KEYS.inferenceQueue, 2)
      if (!popped) continue
      job = JSON.parse(popped[1]) as ReceiptJob
    } catch (error) {
      if (!running) break
      logger.warn("Queue read failed", { error: String(error) })
      await sleep(2000)
      continue
    }
    try {
      await processJob(job)
    } catch (error) {
      logger.error("Inference job crashed", {
        receiptId: job.receiptId,
        error: String(error),
      })
      await markFailed(
        job.receiptId,
        "Unexpected error while reading this scan",
      )
    }
  }
  logger.info("Inference worker stopped")
}

/** Jobs that were processing when the app was closed go back on the queue. */
async function recoverStuckJobs(): Promise<void> {
  const db = getDatabase()
  if (db.isErr()) return
  try {
    const stuck = await db.value
      .update(receipts)
      .set({ status: "queued" })
      .where(inArray(receipts.status, ["processing"]))
      .returning({ id: receipts.id })
    const queued = await db.value
      .select({ id: receipts.id })
      .from(receipts)
      .where(eq(receipts.status, "queued"))
    // Re-enqueue everything queued; duplicates are skipped in processJob.
    const ids = new Set([...stuck.map((s) => s.id), ...queued.map((q) => q.id)])
    for (const id of ids) await enqueue({ receiptId: id, timezone: null })
    if (ids.size > 0) logger.info(`Re-queued ${ids.size} scan(s)`)
  } catch (error) {
    logger.warn("Could not recover stuck jobs", { error: String(error) })
  }
}

async function markFailed(receiptId: string, message: string): Promise<void> {
  const db = getDatabase()
  if (db.isErr()) return
  const [row] = await db.value
    .update(receipts)
    .set({ status: "failed", error: message, updatedAt: new Date() })
    .where(and(eq(receipts.id, receiptId), eq(receipts.status, "processing")))
    .returning({ userId: receipts.userId })
  if (row) {
    publishToUser(row.userId, {
      type: "receipt",
      receiptId,
      status: "failed",
      error: message,
    })
    publishToUser(row.userId, { type: "changed", scopes: ["receipts"] })
  }
}

async function processJob(job: ReceiptJob): Promise<void> {
  const dbResult = getDatabase()
  if (dbResult.isErr()) throw dbResult.error
  const db = dbResult.value

  // Claim the job atomically (skip if another worker / duplicate enqueue got it).
  const [receipt] = await db
    .update(receipts)
    .set({ status: "processing", updatedAt: new Date() })
    .where(and(eq(receipts.id, job.receiptId), eq(receipts.status, "queued")))
    .returning()
  if (!receipt) return
  if (receipt.attempts >= MAX_ATTEMPTS) {
    await markFailed(receipt.id, "Gave up after several attempts")
    return
  }

  publishToUser(receipt.userId, {
    type: "receipt",
    receiptId: receipt.id,
    status: "processing",
  })
  const started = Date.now()

  const images: string[] = []
  for (const path of receipt.imagePaths) {
    const b64 = await readFileBase64(path)
    if (b64) images.push(b64)
  }
  if (images.length === 0 && !receipt.textContent) {
    await markFailed(receipt.id, "The uploaded file is missing")
    return
  }

  const ctx = await loadResolveContext(db, receipt.userId, {
    timezone: job.timezone,
    hintWalletId: receipt.hintWalletId,
  })
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(toPromptContext(ctx)) },
    {
      role: "user",
      content: userPrompt(images.length > 0, receipt.textContent),
      ...(images.length > 0 ? { images } : {}),
    },
  ]

  let extraction: Extraction | null = null
  let model: string | null = null
  let lastError = ""
  let numCtx = contextSize(images.length, receipt.textContent?.length ?? 0)
  let numGpu: number | undefined
  const recovered = { outOfMemory: false, truncated: false }
  // One normal attempt + one self-correction attempt on bad JSON / bad totals.
  // Out-of-memory and cut-off answers each get one extra try on top, with
  // settings changed so the same failure doesn't repeat.
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await chatJson({
      messages,
      schema: EXTRACTION_JSON_SCHEMA,
      numCtx,
      numGpu,
    })
    if (reply.isErr()) {
      lastError = reply.error.message
      if (reply.error.kind === "out_of_memory" && !recovered.outOfMemory) {
        // Keep the context (shrinking it truncates the answer); put ~40% of
        // the layers on the CPU instead, freeing VRAM for the image encoder.
        recovered.outOfMemory = true
        const layers = (await modelInfo()).layers ?? 36
        numGpu = Math.floor(layers * 0.6)
        logger.info("Retrying scan with partial GPU offload", {
          receiptId: receipt.id,
          numGpu,
        })
        await sleep(1500) // Ollama unloads the model after an OOM
        attempt--
        continue
      }
      if (reply.error.kind === "truncated" && !recovered.truncated) {
        recovered.truncated = true
        numCtx = Math.min(32768, numCtx * 2)
        logger.info("Retrying scan with a larger context", {
          receiptId: receipt.id,
          numCtx,
        })
        attempt--
        continue
      }
      if (!reply.error.retryable) break
      continue
    }
    model = reply.value.model
    let json: unknown
    try {
      json = JSON.parse(reply.value.content)
    } catch {
      lastError = "The model returned invalid JSON"
      logger.warn("Model returned invalid JSON", {
        receiptId: receipt.id,
        model,
        answerStart: reply.value.content.slice(0, 300),
      })
      continue
    }
    const parsed = ExtractionSchema.safeParse(json)
    if (!parsed.success) {
      lastError = "The model's answer didn't match the expected format"
      continue
    }
    const candidate = parsed.data
    // The model copied the price lines; sort and sum them here.
    bucketCharges(candidate)
    if (fixThousandsSeparators(candidate)) {
      logger.debug("Rescaled amounts read with a decimal point", {
        receiptId: receipt.id,
      })
    }
    const repeats = dropOverlapRepeats(candidate)
    if (repeats > 0) {
      logger.debug("Dropped lines repeated in overlapping parts", {
        receiptId: receipt.id,
        repeats,
      })
    }
    // No total line in the photo: a total the model gave anyway is a guess.
    if (missingParts(candidate).includes("bottom")) candidate.total = null
    const mismatch = totalsMismatch(candidate)
    const implausible = implausibleItems(candidate)
    const problems = [
      ...(mismatch
        ? [
            `the line items add up to ${mismatch.expected} but you said the total is ${mismatch.got}`,
          ]
        : []),
      ...implausible.map(
        (i) =>
          `the price ${i.total} for "${i.name}" can't be right; it is probably a product code or barcode. The price is the amount at the end of that item's line`,
      ),
    ]
    if (problems.length && attempt === 0 && candidate.docType === "receipt") {
      extraction = candidate // keep as fallback
      messages.push({ role: "assistant", content: reply.value.content })
      messages.push({ role: "user", content: retryPrompt(problems.join("; ")) })
      continue
    }
    extraction = candidate
    break
  }
  // Still a code-like price after the retry: unit price × quantity if read.
  if (extraction) fixImplausibleItems(extraction)

  const attempts = receipt.attempts + 1
  if (!extraction) {
    await db
      .update(receipts)
      .set({ attempts, updatedAt: new Date() })
      .where(eq(receipts.id, receipt.id))
    await markFailed(receipt.id, lastError || "Couldn't read this scan")
    return
  }

  const draft = await resolveDraft(db, ctx, extraction)
  // Only if still ours: pages added meanwhile re-queue the scan, and that
  // newer run must not be overwritten by this (stale) result.
  const [saved] = await db
    .update(receipts)
    .set({
      status: "ready",
      docType: extraction.docType,
      extraction,
      draft,
      model,
      error: null,
      attempts,
      durationMs: Date.now() - started,
      updatedAt: new Date(),
    })
    .where(and(eq(receipts.id, receipt.id), eq(receipts.status, "processing")))
    .returning({ id: receipts.id })
  if (!saved) {
    logger.info("Scan changed while reading; result dropped", {
      receiptId: receipt.id,
    })
    return
  }

  logger.info("Scan ready", {
    receiptId: receipt.id,
    docType: extraction.docType,
    ms: Date.now() - started,
  })
  publishToUser(receipt.userId, {
    type: "receipt",
    receiptId: receipt.id,
    status: "ready",
    docType: extraction.docType,
  })
  publishToUser(receipt.userId, { type: "changed", scopes: ["receipts"] })
}
