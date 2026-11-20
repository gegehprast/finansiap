import { formatMoney } from "@finansiap/shared"

export { formatMoney }

/** "1,234.5 USDC" / "Rp 35.000" from a decimal string. */
export function money(
  value: string | number,
  code: string,
  options: { signed?: boolean; compact?: boolean } = {},
): string {
  const n = typeof value === "string" ? Number(value) : value
  return formatMoney(Number.isFinite(n) ? n : 0, code, options)
}

/** "337.5K", "-1.2M" — number only, for tight tiles where the currency is shown once nearby. */
export function compactNumber(
  value: number,
  options: { signed?: boolean } = {},
): string {
  const text = new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value)
  return options.signed && value > 0 ? `+${text}` : text
}

export function amountClass(value: string | number): string {
  const n = typeof value === "string" ? Number(value) : value
  if (n > 0) return "text-pos"
  if (n < 0) return "text-ink"
  return "text-muted"
}

const dayFmt = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
})
const dayYearFmt = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
})
const timeFmt = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
})
const monthFmt = new Intl.DateTimeFormat(undefined, {
  month: "long",
  year: "numeric",
})
const shortMonthFmt = new Intl.DateTimeFormat(undefined, { month: "short" })

export function dayKey(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

export function dayLabel(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return "Today"
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday"
  return d.getFullYear() === today.getFullYear()
    ? dayFmt.format(d)
    : dayYearFmt.format(d)
}

export function timeLabel(iso: string): string {
  return timeFmt.format(new Date(iso))
}

export function monthLabel(d: Date): string {
  return monthFmt.format(d)
}

export function shortMonth(yyyyMm: string): string {
  const [y, m] = yyyyMm.split("-").map(Number)
  return shortMonthFmt.format(new Date(y ?? 2000, (m ?? 1) - 1, 1))
}

export function relativeTime(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000
  if (diff < 60) return "just now"
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  return dayLabel(iso)
}

/** Month range [from, to) in local time, as ISO strings. */
export function monthRange(d: Date): { from: string; to: string } {
  const from = new Date(d.getFullYear(), d.getMonth(), 1)
  const to = new Date(d.getFullYear(), d.getMonth() + 1, 1)
  return { from: from.toISOString(), to: to.toISOString() }
}

/** Value for <input type="datetime-local"> from an ISO string. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function fromLocalInput(value: string): string {
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString()
}

export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

/** Strip a leading minus. */
export function abs(value: string): string {
  return value.replace(/^-/, "")
}
