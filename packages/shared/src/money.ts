/**
 * Money math on integer "atomic" units.
 *
 * Every amount is stored as a bigint count of the asset's smallest unit
 * (cents for USD, wei-like units for tokens). Floats are never used for
 * stored values — they only appear in display conversions.
 */

const DECIMAL_RE = /^([+-])?(\d*)(?:\.(\d*))?$/

/**
 * Parse a human/decimal string into atomic units.
 * Accepts "1234.5", "-0.01", "1,234.50" (commas are thousand separators).
 * Returns null when the string is not a number or has more decimals than allowed
 * (extra decimals are rounded half-up instead when `round` is true).
 */
export function parseAmount(
  input: string | number,
  decimals: number,
  options: { round?: boolean } = {},
): bigint | null {
  let text = typeof input === "number" ? numberToPlain(input) : input
  text = text.trim().replace(/[\s,_]/g, "")
  if (text === "" || text === "+" || text === "-" || text === ".") return null

  const match = DECIMAL_RE.exec(text)
  if (!match) return null

  const sign = match[1] === "-" ? -1n : 1n
  const whole = match[2] || "0"
  let frac = match[3] ?? ""

  let roundUp = false
  if (frac.length > decimals) {
    if (!options.round) return null
    roundUp = (frac[decimals] ?? "0") >= "5"
    frac = frac.slice(0, decimals)
  }
  frac = frac.padEnd(decimals, "0")

  let atomic = BigInt(whole + frac)
  if (roundUp) atomic += 1n
  return sign * atomic
}

/** Format atomic units as a plain decimal string ("-1234.50"), trimming trailing zeros beyond `minDecimals`. */
export function toDecimalString(
  atomic: bigint | string,
  decimals: number,
  minDecimals = 0,
): string {
  const value = typeof atomic === "string" ? BigInt(atomic) : atomic
  const negative = value < 0n
  const abs = negative ? -value : value
  const base = 10n ** BigInt(decimals)
  const whole = abs / base
  let frac = decimals > 0 ? (abs % base).toString().padStart(decimals, "0") : ""
  frac = frac.replace(/0+$/, "")
  if (frac.length < minDecimals) frac = frac.padEnd(minDecimals, "0")
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`
}

/** Lossy conversion for display math (charts, FX conversion). */
export function toNumber(atomic: bigint | string, decimals: number): number {
  return Number(toDecimalString(atomic, decimals))
}

/** Convert a JS number to a non-exponential decimal string. */
function numberToPlain(n: number): string {
  if (!Number.isFinite(n)) return "NaN"
  const s = String(n)
  if (!/e/i.test(s)) return s
  return n.toFixed(20).replace(/\.?0+$/, "")
}

/**
 * Format an amount for display using Intl. Uses the currency style for ISO
 * fiat codes and a plain number + symbol for tokens.
 */
export function formatMoney(
  value: number,
  code: string,
  options: { compact?: boolean; signed?: boolean; maxDecimals?: number } = {},
): string {
  const isFiat = /^[A-Z]{3}$/.test(code) && !CRYPTO_LIKE.has(code)
  const abs = Math.abs(value)
  const maxDecimals =
    options.maxDecimals ??
    (isFiat ? undefined : abs >= 1000 ? 2 : abs >= 1 ? 4 : 8)
  const sign = options.signed && value > 0 ? "+" : ""

  if (isFiat) {
    try {
      const formatted = new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: code,
        notation: options.compact ? "compact" : "standard",
        // Whole amounts without ".00" (IDR 1,500,000; $74), cents when present.
        ...(Number.isInteger(value) ? { minimumFractionDigits: 0 } : {}),
        maximumFractionDigits: options.compact ? 1 : maxDecimals,
      }).format(value)
      return sign + formatted
    } catch {
      // Unknown ISO code — fall through to plain formatting.
    }
  }

  const formatted = new Intl.NumberFormat(undefined, {
    notation: options.compact ? "compact" : "standard",
    maximumFractionDigits: options.compact ? 2 : (maxDecimals ?? 2),
  }).format(value)
  return `${sign}${formatted} ${code}`
}

/** Three-letter tickers that are not ISO currencies. */
const CRYPTO_LIKE = new Set(["BTC", "ETH", "SOL", "BNB", "XRP", "TRX", "TON"])
