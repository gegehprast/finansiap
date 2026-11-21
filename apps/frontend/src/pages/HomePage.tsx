import {
  AlertTriangle,
  ChevronRight,
  Flag,
  Loader2,
  ScanLine,
} from "lucide-react"
import { Link } from "wouter"
import { useUi } from "@/components/app-state"
import { NetWorthSparkline } from "@/components/NetWorthChart"
import { TxList } from "@/components/TxList"
import { Card, cx, Empty } from "@/components/ui"
import type { Receipt } from "@/lib/api"
import { compactNumber, money, monthLabel, relativeTime } from "@/lib/format"
import {
  useBudgets,
  useMe,
  useReceipts,
  useSummary,
  useTransactions,
} from "@/lib/queries"

export function HomePage() {
  const now = new Date()
  const me = useMe()
  const summary = useSummary(now)
  const recent = useTransactions({}, { limit: 8 })
  const budgets = useBudgets(now)
  const scans = useReceipts("active")
  const ui = useUi()
  const s = summary.data
  const code = s?.currency ?? me.data?.displayCurrency ?? "USD"
  const items = recent.data?.pages.flatMap((p) => p.items) ?? []

  return (
    <div className="space-y-5">
      <header className="pt-2">
        <Link
          href="/reports"
          className="block rounded-xl transition hover:opacity-90"
        >
          <span className="block text-sm text-muted">Net worth</span>
          <span className="num block text-[34px] leading-tight font-semibold tracking-tight">
            {s ? (
              money(s.netWorth, code)
            ) : (
              <span className="text-faint">—</span>
            )}
          </span>
          <NetWorthSparkline className="mt-1" />
        </Link>
        {s?.hasUnpricedAssets ? (
          <p className="mt-1 flex items-center gap-1 text-[13px] text-warn">
            <AlertTriangle className="size-3.5" /> Some assets have no price yet
            and aren't counted.
          </p>
        ) : null}
      </header>

      <ScanStrip receipts={scans.data ?? []} onOpen={ui.openScan} />

      {s && s.reviewCount > 0 ? (
        <Link
          href="/activity?status=needs_review"
          className="flex items-center gap-3 rounded-2xl bg-warn-soft px-4 py-3 text-warn transition hover:brightness-[0.98]"
        >
          <Flag className="size-4" />
          <span className="flex-1 text-sm font-medium">
            {s.reviewCount} transaction{s.reviewCount > 1 ? "s" : ""} to review
          </span>
          <ChevronRight className="size-4" />
        </Link>
      ) : null}

      <Card className="p-4">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="font-semibold">
            {monthLabel(now)}{" "}
            <span className="text-sm font-normal text-faint">· {code}</span>
          </h2>
          <Link href="/reports" className="text-sm text-accent">
            Reports
          </Link>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Stat
            label="In"
            value={s ? compactNumber(s.period.income) : "—"}
            tone="text-pos"
          />
          <Stat
            label="Out"
            value={s ? compactNumber(s.period.expense + s.period.fees) : "—"}
          />
          <Stat
            label="Net"
            value={s ? compactNumber(s.period.net, { signed: true }) : "—"}
            tone={s && s.period.net < 0 ? "text-neg" : "text-pos"}
          />
        </div>
        {s && s.topCategories.length > 0 ? (
          <ul className="mt-4 space-y-2">
            {s.topCategories.slice(0, 4).map((c) => {
              const max = s.topCategories[0]?.total ?? 1
              return (
                <li key={c.categoryId ?? "none"} className="text-sm">
                  <div className="mb-1 flex justify-between">
                    <span>
                      {c.icon} {c.name}
                    </span>
                    <span className="num text-muted">
                      {money(c.total, code, { compact: true })}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-surface-2">
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{
                        width: `${Math.max(3, (c.total / max) * 100)}%`,
                      }}
                    />
                  </div>
                </li>
              )
            })}
          </ul>
        ) : null}
      </Card>

      {budgets.data && budgets.data.length > 0 ? (
        <Card className="p-4">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="font-semibold">Budgets</h2>
            <Link href="/more/budgets" className="text-sm text-accent">
              Edit
            </Link>
          </div>
          <ul className="space-y-3">
            {budgets.data.slice(0, 3).map((b) => {
              const pct = b.amount > 0 ? b.spent / b.amount : 0
              return (
                <li key={b.id} className="text-sm">
                  <div className="mb-1 flex justify-between">
                    <span>
                      {b.categoryIcon} {b.categoryName}
                    </span>
                    <span
                      className={cx("num", pct > 1 ? "text-neg" : "text-muted")}
                    >
                      {money(b.spent, b.currency, { compact: true })} /{" "}
                      {money(b.amount, b.currency, { compact: true })}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-surface-2">
                    <div
                      className={cx(
                        "h-full rounded-full",
                        pct > 1
                          ? "bg-neg"
                          : pct > 0.85
                            ? "bg-warn"
                            : "bg-accent",
                      )}
                      style={{ width: `${Math.min(100, pct * 100)}%` }}
                    />
                  </div>
                </li>
              )
            })}
          </ul>
        </Card>
      ) : null}

      <section>
        <div className="mb-2 flex items-baseline justify-between px-1">
          <h2 className="font-semibold">Recent</h2>
          <Link href="/activity" className="text-sm text-accent">
            See all
          </Link>
        </div>
        {items.length > 0 ? (
          <TxList items={items} showDayTotals={false} />
        ) : recent.isSuccess ? (
          <Card>
            <Empty icon={<ScanLine className="size-8" />} title="Nothing yet">
              Tap <b>+</b> to add, or paste a receipt anywhere.
            </Empty>
          </Card>
        ) : null}
      </section>
    </div>
  )
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: string
}) {
  return (
    <div className="rounded-xl bg-surface-2 px-3 py-2">
      <p className="text-[12px] text-muted">{label}</p>
      <p className={cx("num truncate text-lg font-semibold", tone)}>{value}</p>
    </div>
  )
}

function ScanStrip({
  receipts,
  onOpen,
}: {
  receipts: Receipt[]
  onOpen: (id: string) => void
}) {
  if (receipts.length === 0) return null
  return (
    <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4">
      {receipts.map((r) => {
        const busy = r.status === "queued" || r.status === "processing"
        const label = busy
          ? "Reading…"
          : r.status === "failed"
            ? "Couldn't read"
            : (r.draft?.transactions[0]?.counterparty ??
              (r.docType === "balance"
                ? "Balances"
                : r.docType === "statement"
                  ? "Statement"
                  : "Ready"))
        return (
          <button
            key={r.id}
            type="button"
            onClick={() => onOpen(r.id)}
            className={cx(
              "flex shrink-0 items-center gap-2 rounded-full border px-3 py-2 text-sm transition",
              r.status === "ready" &&
                "border-accent bg-accent-soft text-accent",
              r.status === "failed" && "border-neg/40 text-neg",
              busy && "border-line bg-surface text-muted",
            )}
          >
            {busy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <ScanLine className="size-4" />
            )}
            <span className="max-w-40 truncate font-medium">{label}</span>
            <span className="text-[12px] opacity-70">
              {relativeTime(r.createdAt)}
            </span>
          </button>
        )
      })}
    </div>
  )
}
