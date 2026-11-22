import { Pencil } from "lucide-react"
import { cx } from "@/components/ui"
import type { Budget } from "@/lib/api"
import { money } from "@/lib/format"

const compact = { compact: true } as const

/** One line on how a budget is doing: left per day, pace, or overspend. */
export function budgetHint(b: Budget): string {
  const left = b.available - b.spent
  if (left < 0) return `Over by ${money(-left, b.currency, compact)}`
  if (b.daysLeft !== null) {
    if (b.projected !== null && b.projected > b.available * 1.05) {
      return `On pace for ${money(b.projected, b.currency, compact)} · ${money(
        left / b.daysLeft,
        b.currency,
        compact,
      )}/day keeps it in`
    }
    return `${money(left, b.currency, compact)} left · ${money(
      left / b.daysLeft,
      b.currency,
      compact,
    )}/day for ${b.daysLeft} day${b.daysLeft === 1 ? "" : "s"}`
  }
  return `${money(left, b.currency, compact)} left`
}

/** Carried-over money, when the budget rolls over. */
export function carriedLabel(b: Budget): string | null {
  if (!b.rollover || Math.abs(b.carried) < 0.005) return null
  return b.carried > 0
    ? `+${money(b.carried, b.currency, compact)} from earlier months`
    : `−${money(-b.carried, b.currency, compact)} overspent earlier`
}

export function BudgetBar({
  budget: b,
  thick,
  editable,
}: {
  budget: Budget
  thick?: boolean
  /** Show a pencil: the row opens an editor. */
  editable?: boolean
}) {
  const pct = b.available > 0 ? b.spent / b.available : b.spent > 0 ? 2 : 0
  const carried = carriedLabel(b)
  return (
    <div className="text-sm">
      <div className="mb-1 flex justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <span className="truncate">
            {b.categoryIcon} {b.categoryName}
          </span>
          {editable ? (
            <Pencil className="size-3.5 shrink-0 text-faint" />
          ) : null}
        </span>
        <span
          className={cx(
            "num shrink-0",
            b.status === "over" ? "text-neg" : "text-muted",
          )}
        >
          {money(b.spent, b.currency, compact)} /{" "}
          {money(b.available, b.currency, compact)}
        </span>
      </div>
      <div className={cx("rounded-full bg-surface-2", thick ? "h-2" : "h-1.5")}>
        <div
          className={cx(
            "h-full rounded-full",
            b.status === "over"
              ? "bg-neg"
              : b.status === "warn"
                ? "bg-warn"
                : "bg-accent",
          )}
          style={{ width: `${Math.min(100, pct * 100)}%` }}
        />
      </div>
      <p
        className={cx(
          "mt-1 text-[12px]",
          b.status === "over"
            ? "text-neg"
            : b.status === "warn"
              ? "text-warn"
              : "text-faint",
        )}
      >
        {budgetHint(b)}
        {carried ? <span className="text-faint"> · {carried}</span> : null}
      </p>
    </div>
  )
}
