import { err, ok, type Result } from "@bunkit/result"
import type { AppError } from "@core/core/errors"
import {
  listTransactions,
  type TransactionDto,
  type TransactionFilter,
} from "@core/services/transactions"

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ""
  const s = String(value)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** All matching transactions as CSV, one row per leg. */
export async function exportTransactionsCsv(
  userId: string,
  filter: Omit<TransactionFilter, "cursor" | "limit">,
): Promise<Result<string, AppError>> {
  const header = [
    "date",
    "kind",
    "status",
    "counterparty",
    "category",
    "description",
    "wallet",
    "asset",
    "amount",
    "usd_value",
    "is_fee",
    "tags",
    "note",
    "transaction_id",
  ]
  const lines = [header.join(",")]
  let cursor: string | undefined
  const all: TransactionDto[] = []
  for (let page = 0; page < 1000; page++) {
    const res = await listTransactions(userId, {
      ...filter,
      cursor,
      limit: 200,
    })
    if (res.isErr()) return err(res.error)
    all.push(...res.value.items)
    if (!res.value.nextCursor) break
    cursor = res.value.nextCursor
  }
  for (const t of all) {
    for (const leg of t.legs) {
      lines.push(
        [
          t.occurredAt,
          t.kind,
          t.status,
          t.counterparty?.name,
          t.category?.name,
          t.description,
          leg.walletName,
          leg.assetCode,
          leg.amount,
          leg.usdValue === null ? null : leg.usdValue.toFixed(2),
          leg.isFee ? "1" : "0",
          t.tags.join(" "),
          t.note,
          t.id,
        ]
          .map(csvCell)
          .join(","),
      )
    }
  }
  return ok(`${lines.join("\n")}\n`)
}
