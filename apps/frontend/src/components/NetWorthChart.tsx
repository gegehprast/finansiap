import { WALLET_TYPE_LABELS, type WalletType } from "@finansiap/shared"
import { AlertTriangle } from "lucide-react"
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react"
import { Card, cx, Segmented, Spinner } from "@/components/ui"
import type { NetWorth, NetWorthRange } from "@/lib/api"
import { compactNumber, money } from "@/lib/format"
import { useNetWorth } from "@/lib/queries"

const RANGES: Array<{ value: NetWorthRange; label: string }> = [
  { value: "1m", label: "1M" },
  { value: "3m", label: "3M" },
  { value: "1y", label: "1Y" },
  { value: "all", label: "All" },
]

const dayFmt = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
})
const axisFmt = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
})
const axisFmtYear = new Intl.DateTimeFormat(undefined, {
  month: "short",
  year: "2-digit",
})
const asDate = (day: string) => new Date(`${day}T12:00:00`)

/** Net worth over time, with a range picker and a per-wallet-type breakdown. */
export function NetWorthCard() {
  const [range, setRange] = useState<NetWorthRange>("3m")
  const q = useNetWorth(range)
  const data = q.data
  const [hover, setHover] = useState<number | null>(null)

  const points = data?.points ?? []
  const first = points[0]
  const last = points.at(-1)
  const shown = hover !== null ? points[hover] : last
  const code = data?.currency ?? ""
  const change = shown && first ? shown.total - first.total : 0
  const pct =
    first && first.total !== 0 ? (change / Math.abs(first.total)) * 100 : null

  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-muted">
            Net worth
            {shown && hover !== null
              ? ` · ${dayFmt.format(asDate(shown.day))}`
              : ""}
          </p>
          <p className="num truncate text-2xl font-semibold">
            {shown ? money(shown.total, code) : "—"}
          </p>
          {shown && first && points.length > 1 ? (
            <p className="num text-[13px] text-muted">
              <span className={change < 0 ? "text-neg" : "text-pos"}>
                {money(change, code, { signed: true })}
                {pct !== null
                  ? ` (${change >= 0 ? "+" : ""}${pct.toFixed(1)}%)`
                  : ""}
              </span>{" "}
              since {dayFmt.format(asDate(first.day))}
            </p>
          ) : null}
        </div>
        {q.isFetching ? <Spinner className="mt-1 size-4 text-faint" /> : null}
      </div>

      <Segmented
        className="mt-3"
        value={range}
        onChange={(r) => {
          setHover(null)
          setRange(r)
        }}
        options={RANGES}
      />

      <div className="mt-3">
        {points.length > 1 ? (
          <LineChart data={data as NetWorth} hover={hover} onHover={setHover} />
        ) : (
          <p className="py-10 text-center text-sm text-muted">
            {q.isPending
              ? "Loading…"
              : "The chart fills in as days pass with saved transactions."}
          </p>
        )}
      </div>

      {data?.hasUnpriced ? (
        <p className="mt-2 flex items-center gap-1 text-[12px] text-warn">
          <AlertTriangle className="size-3.5 shrink-0" /> Some balances have no
          price and aren't counted.
        </p>
      ) : null}

      {data && data.byType.length > 0 ? (
        <ul className="mt-4 divide-y divide-line text-sm">
          {data.byType.map((t) => {
            const delta = t.end - t.start
            return (
              <li key={t.type} className="flex items-baseline gap-3 py-2">
                <span className="flex-1 truncate">
                  {WALLET_TYPE_LABELS[t.type as WalletType] ?? t.type}
                </span>
                <span
                  className={cx(
                    "num text-[12px]",
                    delta === 0
                      ? "text-faint"
                      : delta < 0
                        ? "text-neg"
                        : "text-pos",
                  )}
                >
                  {delta === 0
                    ? "—"
                    : money(delta, code, { signed: true, compact: true })}
                </span>
                <span className="num w-28 shrink-0 text-right">
                  {money(t.end, code, { compact: true })}
                </span>
              </li>
            )
          })}
        </ul>
      ) : null}

      {points.length > 1 ? (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer py-1 text-[13px] text-muted select-none">
            Show as table
          </summary>
          <ul className="mt-1 max-h-64 divide-y divide-line overflow-y-auto">
            {[...points].reverse().map((p) => (
              <li key={p.day} className="flex justify-between py-1.5">
                <span className="text-muted">
                  {dayFmt.format(asDate(p.day))}
                </span>
                <span className="num">{money(p.total, code)}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Card>
  )
}

// ---------------------------------------------------------------------------
// The chart
// ---------------------------------------------------------------------------

const HEIGHT = 168
const PAD = { top: 18, right: 4, bottom: 22, left: 4 }

/** 3–4 round tick values covering [min, max]. */
function niceTicks(min: number, max: number): number[] {
  const span = max - min || Math.abs(max) || 1
  const raw = span / 3
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag
  const out: number[] = []
  for (let v = Math.floor(min / step) * step; v <= max + step / 2; v += step)
    out.push(v)
  return out
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(e?.contentRect.width ?? 0))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

function LineChart({
  data,
  hover,
  onHover,
}: {
  data: NetWorth
  hover: number | null
  onHover: (i: number | null) => void
}) {
  const [box, width] = useWidth<HTMLDivElement>()
  const pts = data.points
  const values = pts.map((p) => p.total)
  const ticks = niceTicks(Math.min(...values), Math.max(...values))
  const lo = ticks[0] ?? 0
  const hi = ticks.at(-1) ?? 1
  const w = Math.max(width, 1)
  const plotW = w - PAD.left - PAD.right
  const plotH = HEIGHT - PAD.top - PAD.bottom
  const t0 = asDate(pts[0]?.day ?? "").getTime()
  const t1 = asDate(pts.at(-1)?.day ?? "").getTime()
  const x = (i: number) =>
    PAD.left +
    (t1 === t0
      ? plotW / 2
      : ((asDate(pts[i]?.day ?? "").getTime() - t0) / (t1 - t0)) * plotW)
  const y = (v: number) =>
    PAD.top + (hi === lo ? plotH / 2 : (1 - (v - lo) / (hi - lo)) * plotH)

  const line = pts
    .map(
      (p, i) =>
        `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.total).toFixed(1)}`,
    )
    .join("")
  const area = `${line}L${x(pts.length - 1).toFixed(1)},${PAD.top + plotH}L${x(0).toFixed(1)},${PAD.top + plotH}Z`

  const spanDays = (t1 - t0) / 86_400_000
  const fmt = spanDays > 300 ? axisFmtYear : axisFmt
  const xLabels = [0, Math.floor((pts.length - 1) / 2), pts.length - 1]

  const nearest = (clientX: number, el: Element) => {
    const rect = el.getBoundingClientRect()
    const px = clientX - rect.left
    let best = 0
    for (let i = 1; i < pts.length; i++)
      if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i
    return best
  }
  const onMove = (e: PointerEvent<SVGSVGElement>) =>
    onHover(nearest(e.clientX, e.currentTarget))
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const cur = hover ?? pts.length - 1
    if (e.key === "ArrowLeft") onHover(Math.max(0, cur - 1))
    else if (e.key === "ArrowRight") onHover(Math.min(pts.length - 1, cur + 1))
    else if (e.key === "Escape") onHover(null)
    else return
    e.preventDefault()
  }
  const hx = hover !== null ? x(hover) : null
  const hy = hover !== null ? y(pts[hover]?.total ?? 0) : null

  return (
    <div ref={box} className="relative">
      {width > 0 ? (
        <svg
          width={w}
          height={HEIGHT}
          role="img"
          aria-label={`Net worth from ${pts[0]?.day} to ${pts.at(-1)?.day}. Use the arrow keys to read values.`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: arrow keys scrub the chart
          tabIndex={0}
          className="block touch-pan-y rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={() => onHover(null)}
          onKeyDown={onKey}
          onBlur={() => onHover(null)}
        >
          <defs>
            <linearGradient id="nw-fill" x1="0" x2="0" y1="0" y2="1">
              <stop
                offset="0"
                stopColor="var(--color-accent)"
                stopOpacity="0.22"
              />
              <stop
                offset="1"
                stopColor="var(--color-accent)"
                stopOpacity="0"
              />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={PAD.left}
                x2={w - PAD.right}
                y1={y(t)}
                y2={y(t)}
                stroke="var(--color-line)"
                strokeWidth={1}
              />
              <text
                x={PAD.left}
                y={y(t) - 4}
                fontSize={11}
                fill="var(--color-faint)"
              >
                {compactNumber(t)}
              </text>
            </g>
          ))}
          <path d={area} fill="url(#nw-fill)" />
          <path
            d={line}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {xLabels.map((i, k) => (
            <text
              key={`${i}-${k}`}
              x={x(i)}
              y={HEIGHT - 6}
              fontSize={11}
              fill="var(--color-faint)"
              textAnchor={k === 0 ? "start" : k === 2 ? "end" : "middle"}
            >
              {fmt.format(asDate(pts[i]?.day ?? ""))}
            </text>
          ))}
          {hx !== null && hy !== null ? (
            <g pointerEvents="none">
              <line
                x1={hx}
                x2={hx}
                y1={PAD.top}
                y2={PAD.top + plotH}
                stroke="var(--color-muted)"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
              <circle
                cx={hx}
                cy={hy}
                r={5}
                fill="var(--color-accent)"
                stroke="var(--color-surface)"
                strokeWidth={2}
              />
            </g>
          ) : null}
        </svg>
      ) : (
        <div style={{ height: HEIGHT }} />
      )}
    </div>
  )
}

/** Tiny 1-month trend line for the home screen. No axes, not interactive. */
export function NetWorthSparkline({ className }: { className?: string }) {
  const q = useNetWorth("1m")
  const [box, width] = useWidth<HTMLDivElement>()
  const pts = q.data?.points ?? []
  const h = 28
  let d = ""
  if (pts.length > 1 && width > 0) {
    const vals = pts.map((p) => p.total)
    const min = Math.min(...vals)
    const max = Math.max(...vals)
    d = pts
      .map((p, i) => {
        const px = 1 + (i / (pts.length - 1)) * (width - 2)
        const py =
          max === min
            ? h / 2
            : 2 + (1 - (p.total - min) / (max - min)) * (h - 4)
        return `${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`
      })
      .join("")
  }
  return (
    <div ref={box} className={className} aria-hidden="true">
      {d ? (
        <svg width={width} height={h} className="block" aria-hidden="true">
          <path
            d={d}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      ) : null}
    </div>
  )
}
