import { DOC_TYPES, RECEIPT_STATUSES } from "@finansiap/shared"
import { index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core"
import { primaryId, timestamps } from "./_helpers"
import { users } from "./users.schema"

export const RECEIPT_SOURCES = [
  "camera",
  "upload",
  "paste",
  "share",
  "text",
] as const
export type ReceiptSource = (typeof RECEIPT_SOURCES)[number]

/**
 * Receipts / scans: an uploaded image, PDF render or pasted text, plus what
 * the model extracted from it.
 */
export const receipts = pgTable(
  "receipts",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status", { enum: RECEIPT_STATUSES })
      .notNull()
      .default("queued"),
    source: text("source", { enum: RECEIPT_SOURCES }).notNull(),
    fileName: text("file_name"),
    mimeType: text("mime_type"),
    fileSize: integer("file_size"),
    /** sha256 of the original upload (dedupe). */
    fileHash: text("file_hash"),
    /** Paths (relative to UPLOAD_DIR) of the images sent to the model. */
    imagePaths: text("image_paths").array().notNull().default([]),
    /** Text content (pasted text or text layer extracted from a PDF). */
    textContent: text("text_content"),
    /** Wallet the user said this scan is about (balance snapshots). */
    hintWalletId: uuid("hint_wallet_id"),
    docType: text("doc_type", { enum: DOC_TYPES }),
    /** Raw validated model output. */
    extraction: jsonb("extraction"),
    /** Resolved suggestion (wallets/categories matched) for the confirm sheet. */
    draft: jsonb("draft"),
    /** Fields the user changed vs the draft, recorded on save. */
    corrections: jsonb("corrections"),
    model: text("model"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    durationMs: integer("duration_ms"),
    transactionIds: uuid("transaction_ids").array().notNull().default([]),
    ...timestamps({ withTimezone: true }),
  },
  (t) => [
    index("receipts_user_status_idx").on(t.userId, t.status),
    index("receipts_hash_idx").on(t.userId, t.fileHash),
  ],
)

export type Receipt = typeof receipts.$inferSelect
export type NewReceipt = typeof receipts.$inferInsert
