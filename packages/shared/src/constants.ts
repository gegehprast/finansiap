/** Shared enums used by the API and the UI. */

export const WALLET_TYPES = [
  "cash",
  "bank",
  "ewallet",
  "crypto",
  "credit",
  "loan",
  "other",
] as const
export type WalletType = (typeof WALLET_TYPES)[number]

export const WALLET_TYPE_LABELS: Record<WalletType, string> = {
  cash: "Cash",
  bank: "Bank",
  ewallet: "E-wallet",
  crypto: "Crypto",
  credit: "Credit card",
  loan: "Loan / debt",
  other: "Other",
}

export const WALLET_ROLES = ["owner", "editor", "viewer"] as const
export type WalletRole = (typeof WALLET_ROLES)[number]

/**
 * expense    one negative leg
 * income     one positive leg
 * transfer   same asset moves between accounts (+ optional fee leg)
 * exchange   different assets (swap, currency exchange)
 * adjustment balance correction (reconcile)
 */
export const TX_KINDS = [
  "expense",
  "income",
  "transfer",
  "exchange",
  "adjustment",
] as const
export type TxKind = (typeof TX_KINDS)[number]

export const TX_STATUSES = ["confirmed", "needs_review"] as const
export type TxStatus = (typeof TX_STATUSES)[number]

export const TX_ORIGINS = [
  "manual",
  "quick",
  "camera",
  "upload",
  "paste",
  "share",
  "import",
] as const
export type TxOrigin = (typeof TX_ORIGINS)[number]

export const CATEGORY_KINDS = ["expense", "income"] as const
export type CategoryKind = (typeof CATEGORY_KINDS)[number]

export const RECEIPT_STATUSES = [
  "queued",
  "processing",
  "ready",
  "failed",
  "done",
  "discarded",
] as const
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number]

/** What the model decided the document is. */
export const DOC_TYPES = [
  "receipt",
  "transfer",
  "balance",
  "statement",
  "unknown",
] as const
export type DocType = (typeof DOC_TYPES)[number]

export const ASSET_KINDS = ["fiat", "crypto", "other"] as const
export type AssetKind = (typeof ASSET_KINDS)[number]

/** The system-wide pivot currency. All historical values are stored in it. */
export const BASE_CURRENCY = "USD"

/**
 * Receipt lines. "item" lines are what was bought; the rest break down how
 * the total was reached: total = items + tax + service + tip - discount.
 * All amounts are stored positive; the kind gives the sign.
 */
export const LINE_KINDS = [
  "item",
  "tax",
  "service",
  "shipping",
  "tip",
  "discount",
] as const
export type LineKind = (typeof LINE_KINDS)[number]
