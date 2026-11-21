import { ArrowLeftRight, Camera, Flag, Scale } from "lucide-react"
import { Fragment } from "react"
import { useUi } from "@/components/app-state"
import { cx } from "@/components/ui"
import type { Transaction } from "@/lib/api"
import { abs, dayKey, dayLabel, money, timeLabel } from "@/lib/format"

/** Transactions grouped by day. */
export function TxList({
  items,
  showDayTotals = true,
}: {
  items: Transaction[]
  showDayTotals?: boolean
}) {
  const groups: Array<{ key: string; label: string; items: Transaction[] }> = []
  for (const t of items) {
    const key = dayKey(t.occurredAt)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.items.push(t)
    else groups.push({ key, label: dayLabel(t.occurredAt), items: [t] })
  }
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <Fragment key={g.key}>
          <section>
            <div className="mb-1 flex items-baseline justify-between px-1">
              <h3 className="text-[13px] font-semibold text-muted">
                {g.label}
              </h3>
              {showDayTotals ? <DayTotal items={g.items} /> : null}
            </div>
            <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
              {g.items.map((t) => (
                <TxRow key={t.id} tx={t} />
              ))}
            </ul>
          </section>
        </Fragment>
      ))}
    </div>
  )
}

function DayTotal({ items }: { items: Transaction[] }) {
  // Sum spending per currency (expenses + fees) for the day.
  const totals = new Map<string, number>()
  for (const t of items) {
    for (const l of t.legs) {
      if (t.kind === "expense" || l.isFee)
        totals.set(
          l.assetCode,
          (totals.get(l.assetCode) ?? 0) + Number(l.amount),
        )
    }
  }
  const parts = [...totals.entries()].filter(([, v]) => v !== 0)
  if (parts.length === 0) return null
  return (
    <span className="num text-[12px] text-faint">
      {parts.map(([code, v]) => money(v, code)).join(" · ")}
    </span>
  )
}

export function TxRow({ tx }: { tx: Transaction }) {
  const ui = useUi()
  const main = tx.legs.filter((l) => !l.isFee)
  const out = main.find((l) => l.amount.startsWith("-"))
  const into = main.find((l) => !l.amount.startsWith("-"))
  const leg = main[0] ?? tx.legs[0]

  let title =
    tx.counterparty?.name ??
    tx.description ??
    tx.category?.name ??
    KIND_LABEL[tx.kind]
  let subtitle = [
    tx.platform ? `via ${tx.platform}` : null,
    tx.category?.name,
    leg?.walletName,
  ]
    .filter(Boolean)
    .join(" · ")
  let amount = leg ? money(leg.amount, leg.assetCode, { signed: true }) : ""
  let amountTone = leg && !leg.amount.startsWith("-") ? "text-pos" : "text-ink"

  if ((tx.kind === "transfer" || tx.kind === "exchange") && out && into) {
    title =
      tx.description ??
      (tx.kind === "exchange"
        ? `${out.assetCode} → ${into.assetCode}`
        : "Transfer")
    subtitle = `${out.walletName} → ${into.walletName}`
    amount =
      tx.kind === "exchange"
        ? `${money(abs(out.amount), out.assetCode)} → ${money(into.amount, into.assetCode)}`
        : money(abs(out.amount), out.assetCode)
    amountTone = "text-muted"
  }

  return (
    <li>
      <button
        type="button"
        onClick={() => ui.openDetail(tx.id)}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-surface-2"
      >
        <span
          className={cx(
            "flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[17px]",
            tx.status === "needs_review" && "ring-2 ring-warn",
          )}
          aria-hidden
        >
          {tx.category?.icon ?? KIND_ICON[tx.kind]}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium">{title}</span>
            {tx.status === "needs_review" ? (
              <Flag
                className="size-3.5 shrink-0 text-warn"
                aria-label="Needs review"
              />
            ) : null}
            {tx.receiptId ? (
              <Camera
                className="size-3.5 shrink-0 text-faint"
                aria-label="From scan"
              />
            ) : null}
          </span>
          <span className="block truncate text-[13px] text-muted">
            {subtitle || timeLabel(tx.occurredAt)}
          </span>
        </span>
        <span className={cx("num shrink-0 text-right font-medium", amountTone)}>
          {amount}
        </span>
      </button>
    </li>
  )
}

const KIND_LABEL: Record<Transaction["kind"], string> = {
  expense: "Expense",
  income: "Income",
  transfer: "Transfer",
  exchange: "Exchange",
  adjustment: "Balance adjustment",
}

const KIND_ICON: Record<Transaction["kind"], React.ReactNode> = {
  expense: "💸",
  income: "💰",
  transfer: <ArrowLeftRight className="size-4 text-muted" />,
  exchange: <ArrowLeftRight className="size-4 text-muted" />,
  adjustment: <Scale className="size-4 text-muted" />,
}
