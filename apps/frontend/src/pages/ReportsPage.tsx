import { ChevronLeft, ChevronRight } from "lucide-react"
import { useState } from "react"
import { Link } from "wouter"
import { NetWorthCard } from "@/components/NetWorthChart"
import { Card, cx, Empty, IconButton, Segmented } from "@/components/ui"
import type { CategoryReport, Trend } from "@/lib/api"
import { money, monthLabel, shortMonth } from "@/lib/format"
import { useBudgets, useCategoryReport, useTrend } from "@/lib/queries"

export function ReportsPage() {
  const [month, setMonth] = useState(() => new Date())
  const [view, setView] = useState<"expense" | "income">("expense")
  const report = useCategoryReport(month)
  const trend = useTrend(6)
  const budgets = useBudgets(month)
  const r = report.data
  const code = r?.currency ?? ""
  const rows = r ? r[view] : []
  const total = rows.reduce((s, x) => s + x.total, 0)
  const budgetBy = new Map((budgets.data ?? []).map((b) => [b.categoryId, b]))
  const isCurrent =
    month.getFullYear() === new Date().getFullYear() &&
    month.getMonth() === new Date().getMonth()

  const shift = (delta: number) =>
    setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1))

  return (
    <div className="space-y-4">
      <h1 className="pt-2 text-2xl font-semibold">Reports</h1>
      <NetWorthCard />
      <div className="flex items-center gap-1 pt-2">
        <h2 className="flex-1 text-lg font-semibold">By month</h2>
        <IconButton label="Previous month" onClick={() => shift(-1)}>
          <ChevronLeft className="size-5" />
        </IconButton>
        <span className="w-32 text-center text-sm font-medium">
          {monthLabel(month)}
        </span>
        <IconButton
          label="Next month"
          onClick={() => shift(1)}
          disabled={isCurrent}
          className="disabled:opacity-30"
        >
          <ChevronRight className="size-5" />
        </IconButton>
      </div>

      <Segmented
        value={view}
        onChange={setView}
        options={[
          { value: "expense", label: "Spending" },
          { value: "income", label: "Income" },
        ]}
      />

      <Card className="p-4">
        <p className="text-sm text-muted">
          {view === "expense" ? "Spent" : "Earned"}
        </p>
        <p className="num text-3xl font-semibold">
          {money(total, code || "USD")}
        </p>
        {rows.length === 0 && report.isSuccess ? (
          <Empty title="Nothing this month" />
        ) : (
          <ul className="mt-4 space-y-3">
            {rows.map((c) => {
              const budget = c.categoryId
                ? budgetBy.get(c.categoryId)
                : undefined
              const pct = total > 0 ? c.total / total : 0
              return (
                <li key={c.categoryId ?? "none"}>
                  <Link
                    href={`/activity${c.categoryId ? `?category=${c.categoryId}` : ""}`}
                    className="block rounded-lg transition hover:bg-surface-2"
                  >
                    <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                      <span className="truncate">
                        {c.icon} {c.name}{" "}
                        <span className="text-faint">· {c.count}</span>
                      </span>
                      <span className="num shrink-0">
                        {money(c.total, code)}
                        <span className="ml-1.5 text-[12px] text-faint">
                          {Math.round(pct * 100)}%
                        </span>
                      </span>
                    </div>
                    <div className="relative h-2 rounded-full bg-surface-2">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(2, pct * 100)}%`,
                          background: c.color ?? "var(--color-accent)",
                        }}
                      />
                    </div>
                    {budget && view === "expense" ? (
                      <p
                        className={cx(
                          "mt-0.5 text-[12px]",
                          budget.spent > budget.amount
                            ? "text-neg"
                            : "text-faint",
                        )}
                      >
                        Budget{" "}
                        {money(budget.amount, budget.currency, {
                          compact: true,
                        })}{" "}
                        ·{" "}
                        {budget.spent > budget.amount
                          ? `${money(budget.spent - budget.amount, budget.currency, { compact: true })} over`
                          : `${money(budget.amount - budget.spent, budget.currency, { compact: true })} left`}
                      </p>
                    ) : null}
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      {view === "expense" && r && r.counterparties.length > 0 ? (
        <TopMerchants report={r} />
      ) : null}

      {trend.data ? <TrendChart trend={trend.data} /> : null}
    </div>
  )
}

function TopMerchants({ report }: { report: CategoryReport }) {
  return (
    <Card className="p-4">
      <h2 className="mb-2 font-semibold">Top places</h2>
      <ul className="divide-y divide-line text-sm">
        {report.counterparties.slice(0, 8).map((c) => (
          <li key={c.id ?? c.name} className="flex justify-between gap-3 py-2">
            <span className="truncate">
              {c.name} <span className="text-faint">· {c.count}×</span>
            </span>
            <span className="num shrink-0">
              {money(c.total, report.currency)}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function TrendChart({ trend }: { trend: Trend }) {
  const months = trend.months
  const max = Math.max(1, ...months.flatMap((m) => [m.income, m.expense]))
  const code = trend.currency
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="font-semibold">Last 6 months</h2>
        <span className="flex gap-3 text-[12px] text-muted">
          <span className="flex items-center gap-1">
            <i className="size-2 rounded-full bg-pos" /> In
          </span>
          <span className="flex items-center gap-1">
            <i className="size-2 rounded-full bg-ink/70" /> Out
          </span>
        </span>
      </div>
      <div
        className="flex h-36 items-end gap-2"
        role="img"
        aria-label="Monthly income and spending"
      >
        {months.map((m) => (
          <div
            key={m.month}
            className="flex h-full flex-1 flex-col items-center justify-end gap-1"
          >
            <div className="flex h-full w-full items-end justify-center gap-0.5">
              <div
                className="w-1/2 max-w-4 rounded-t bg-pos"
                style={{ height: `${(m.income / max) * 100}%` }}
                title={`In ${money(m.income, code)}`}
              />
              <div
                className="w-1/2 max-w-4 rounded-t bg-ink/70"
                style={{ height: `${(m.expense / max) * 100}%` }}
                title={`Out ${money(m.expense, code)}`}
              />
            </div>
            <span className="text-[11px] text-muted">
              {shortMonth(m.month)}
            </span>
          </div>
        ))}
      </div>
      <ul className="mt-3 divide-y divide-line text-sm">
        {[...months].reverse().map((m) => (
          <li key={m.month} className="flex justify-between py-1.5">
            <span className="text-muted">{shortMonth(m.month)}</span>
            <span className={cx("num", m.net < 0 ? "text-neg" : "text-pos")}>
              {money(m.net, code, { signed: true })}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}
