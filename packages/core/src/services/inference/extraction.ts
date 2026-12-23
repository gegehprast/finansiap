import { DOC_TYPES } from "@finansiap/shared"
import { z } from "zod"

/**
 * What the model must return. Kept flat with nullable fields: small local
 * models follow flat schemas far more reliably than nested unions.
 *
 * Validation is lenient (coerces "35.000" style strings, clamps confidences)
 * because the model's JSON is constrained by Ollama but its *values* are not.
 */

const num = z.preprocess((v) => {
  if (v === null || v === undefined || v === "") return null
  if (typeof v === "number") return Number.isFinite(v) ? v : null
  if (typeof v === "string") {
    const raw = v.replace(/[^\d.,-]/g, "")
    // Sign handled separately so "-10.000" reads as -10000, not -10.
    const negative = raw.startsWith("-")
    const cleaned = raw.replace(/-/g, "")
    // "35.000" / "1.234.567" => thousands dots; "12,50" => decimal comma
    let normal = cleaned
    if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) normal = cleaned.replace(/\./g, "")
    else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleaned))
      normal = cleaned.replace(/,/g, "")
    else if (/^\d+,\d{1,2}$/.test(cleaned)) normal = cleaned.replace(",", ".")
    const n = Number(normal)
    return Number.isFinite(n) ? (negative ? -n : n) : null
  }
  return null
}, z.number().nullable())

const str = z.preprocess(
  (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null),
  z.string().nullable(),
)

const conf = z.preprocess((v) => {
  const n = typeof v === "number" ? v : Number(v)
  if (!Number.isFinite(n)) return null
  return Math.min(1, Math.max(0, n > 1 ? n / 100 : n))
}, z.number().nullable())

export const ExtractionSchema = z.object({
  docType: z.preprocess(
    (v) =>
      typeof v === "string" && (DOC_TYPES as readonly string[]).includes(v)
        ? v
        : "unknown",
    z.enum(DOC_TYPES),
  ),
  merchant: str,
  merchantRaw: str,
  date: str,
  time: str,
  currency: str,
  /**
   * The label printed on the final total line ("TOTAL", "Total Tagihan").
   * null means that line isn't in the photo: the bottom is cut off.
   */
  totalLabel: str,
  total: num,
  subtotal: num,
  tax: num,
  serviceCharge: num,
  /** Shipping, delivery insurance, platform / admin / packaging fees. */
  shipping: num,
  tip: num,
  discount: num,
  /** Marketplace or app the order went through (Tokopedia, GoFood…). */
  platform: str,
  /**
   * Every line between the items and the total, as printed. The model only
   * copies them; bucketCharges() sorts and sums them into tax / service /
   * shipping / tip / discount, which small models do unreliably.
   */
  charges: z
    .array(
      z.object({
        label: z.preprocess(
          (v) => (typeof v === "string" ? v.trim() : ""),
          z.string(),
        ),
        amount: num,
      }),
    )
    .catch([]),
  items: z
    .array(
      z.object({
        name: z.preprocess(
          (v) => (typeof v === "string" ? v.trim() : ""),
          z.string(),
        ),
        quantity: num,
        unitPrice: num,
        total: num,
      }),
    )
    .catch([]),
  paymentMethod: str,
  paymentProvider: str,
  cardLast4: z.preprocess((v) => {
    if (typeof v !== "string" && typeof v !== "number") return null
    const digits = String(v).replace(/\D/g, "")
    return digits.length >= 4 ? digits.slice(-4) : null
  }, z.string().nullable()),
  direction: z.preprocess(
    (v) => (v === "in" || v === "out" ? v : null),
    z.enum(["in", "out"]).nullable(),
  ),
  fromName: str,
  fromAccount: str,
  toName: str,
  toAccount: str,
  fee: num,
  reference: str,
  accountName: str,
  balances: z
    .array(
      z.object({
        asset: z.preprocess(
          (v) => (typeof v === "string" ? v.trim() : ""),
          z.string(),
        ),
        amount: num,
        network: str,
      }),
    )
    .catch([]),
  statementRows: z
    .array(
      z.object({
        date: str,
        description: z.preprocess(
          (v) => (typeof v === "string" ? v.trim() : ""),
          z.string(),
        ),
        amount: num,
      }),
    )
    .catch([]),
  categoryGuess: str,
  notes: str,
  confidenceOverall: conf,
  confidenceTotal: conf,
  confidenceDate: conf,
  confidenceMerchant: conf,
})

export type Extraction = z.infer<typeof ExtractionSchema>

const nullable = (type: string) => ({ type: [type, "null"] })

/**
 * JSON Schema handed to Ollama's `format` (grammar-constrained decoding).
 * Hand-written so it uses `type: [x, "null"]` instead of anyOf, which
 * constrains small models better.
 */
export const EXTRACTION_JSON_SCHEMA = {
  type: "object",
  properties: {
    docType: { type: "string", enum: [...DOC_TYPES] },
    merchant: nullable("string"),
    merchantRaw: nullable("string"),
    date: nullable("string"),
    time: nullable("string"),
    currency: nullable("string"),
    totalLabel: nullable("string"),
    total: nullable("number"),
    subtotal: nullable("number"),
    platform: nullable("string"),
    charges: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          amount: nullable("number"),
        },
        required: ["label", "amount"],
      },
    },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          quantity: nullable("number"),
          unitPrice: nullable("number"),
          total: nullable("number"),
        },
        required: ["name", "quantity", "unitPrice", "total"],
      },
    },
    paymentMethod: nullable("string"),
    paymentProvider: nullable("string"),
    cardLast4: nullable("string"),
    direction: { type: ["string", "null"], enum: ["in", "out", null] },
    fromName: nullable("string"),
    fromAccount: nullable("string"),
    toName: nullable("string"),
    toAccount: nullable("string"),
    fee: nullable("number"),
    reference: nullable("string"),
    accountName: nullable("string"),
    balances: {
      type: "array",
      items: {
        type: "object",
        properties: {
          asset: { type: "string" },
          amount: nullable("number"),
          network: nullable("string"),
        },
        required: ["asset", "amount", "network"],
      },
    },
    statementRows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          date: nullable("string"),
          description: { type: "string" },
          amount: nullable("number"),
        },
        required: ["date", "description", "amount"],
      },
    },
    categoryGuess: nullable("string"),
    notes: nullable("string"),
    confidenceOverall: { type: "number" },
    confidenceTotal: { type: "number" },
    confidenceDate: { type: "number" },
    confidenceMerchant: { type: "number" },
  },
  required: [
    "docType",
    "merchant",
    "merchantRaw",
    "date",
    "time",
    "currency",
    "totalLabel",
    "total",
    "subtotal",
    "platform",
    "charges",
    "items",
    "paymentMethod",
    "paymentProvider",
    "cardLast4",
    "direction",
    "fromName",
    "fromAccount",
    "toName",
    "toAccount",
    "fee",
    "reference",
    "accountName",
    "balances",
    "statementRows",
    "categoryGuess",
    "notes",
    "confidenceOverall",
    "confidenceTotal",
    "confidenceDate",
    "confidenceMerchant",
  ],
} as const

/**
 * Currencies whose receipts never show cents but print thousands with dots
 * ("68.200" = 68,200). Small models sometimes read those as decimals (68.2).
 */
const NO_CENTS_CURRENCIES = new Set([
  "IDR",
  "VND",
  "KRW",
  "JPY",
  "CLP",
  "PYG",
  "UGX",
  "IRR",
])

const isFractional = (n: number | null) =>
  n !== null && Math.abs(n - Math.round(n)) > 1e-9

/**
 * Undo "68.200 read as 68.2" for no-cents currencies: if any amount is
 * fractional, every amount was read with the dot as a decimal point, so
 * multiply all of them by 1000. Returns whether it changed anything.
 */
export function fixThousandsSeparators(x: Extraction): boolean {
  const code = x.currency
    ?.trim()
    .toUpperCase()
    .replace(/^RP\.?$/, "IDR")
  if (!code || !NO_CENTS_CURRENCIES.has(code)) return false
  if (rescaleAll(x)) return true
  // Only the total misread (lines fine), else everything misread.
  if (rescaleTotal(x)) return true
  return TINY_IMPOSSIBLE.has(code) && rescaleTiny(x)
}

/** No coin or note is smaller than 100 in these: a total below it is misread. */
const TINY_IMPOSSIBLE = new Set(["IDR", "VND"])

/**
 * "20,000" read with the comma as a decimal point gives 20 — a whole number,
 * so the fractional check misses it. An IDR total below 100 can't be real.
 */
function rescaleTiny(x: Extraction): boolean {
  if (x.total === null || x.total <= 0 || x.total >= 100) return false
  scaleAll(x)
  return true
}

/**
 * "Rp 20.000" read as 20 while the item line was read as 20000: the total is
 * an integer, so the fractional check misses it. If the total is exactly a
 * thousandth of what the lines add up to, it was misread.
 */
function rescaleTotal(x: Extraction): boolean {
  if (x.total === null || x.total === 0 || x.items.length === 0) return false
  const lines =
    x.items.reduce((s, i) => s + (i.total ?? 0), 0) +
    (x.tax ?? 0) +
    (x.serviceCharge ?? 0) +
    (x.shipping ?? 0) +
    (x.tip ?? 0) -
    Math.abs(x.discount ?? 0)
  const candidates = [lines, x.subtotal].filter(
    (n): n is number => n !== null && n > 0,
  )
  const scaled = x.total * 1000
  if (!candidates.some((n) => Math.abs(n - scaled) <= Math.max(1, n * 0.01)))
    return false
  x.total = scaled
  return true
}

function rescaleAll(x: Extraction): boolean {
  const money = [
    x.total,
    x.subtotal,
    x.tax,
    x.serviceCharge,
    x.shipping,
    x.tip,
    x.discount,
    x.fee,
    ...x.items.flatMap((i) => [i.total, i.unitPrice]),
  ]
  if (!money.some(isFractional)) return false
  scaleAll(x)
  return true
}

function scaleAll(x: Extraction): void {
  const scale = (n: number | null) => (n === null ? null : Math.round(n * 1000))
  x.total = scale(x.total)
  x.subtotal = scale(x.subtotal)
  x.tax = scale(x.tax)
  x.serviceCharge = scale(x.serviceCharge)
  x.shipping = scale(x.shipping)
  x.tip = scale(x.tip)
  x.discount = scale(x.discount)
  x.fee = scale(x.fee)
  for (const item of x.items) {
    item.total = scale(item.total)
    item.unitPrice = scale(item.unitPrice)
  }
}

export type ChargeBucket =
  | "skip"
  | "tax"
  | "service"
  | "shipping"
  | "tip"
  | "discount"
  | "other"

/**
 * Which bucket a printed price line belongs to. Order matters: totals and
 * payment lines first (they repeat other numbers), then the specific kinds.
 */
export function classifyCharge(label: string, amount: number): ChargeBucket {
  const l = label.toLowerCase()
  if (
    /sub\s*-?total|^total\s*:?\s*$|grand total|\btotal (belanja|harga|tagihan|bayar|pembayaran|pesanan|item|order|amount|due)|tunai|kembali|kembalian|\bchange\b|\bcash\b|dibayar|\bbayar\b|\bpaid\b|dpp|harga jual|saldo|poin|points?\b/.test(
      l,
    )
  )
    return "skip"
  if (
    amount < 0 ||
    /diskon|discount|voucher|potongan|promo|cashback|hemat|coupon|kupon|rabat|\bdisc\b/.test(
      l,
    )
  )
    return "discount"
  if (/pajak|ppn|pb1|pb 1|\bvat\b|\bgst\b|\btax\b|ppn/.test(l)) return "tax"
  if (/service charge|\bsc\b|servis|service \d+%/.test(l)) return "service"
  if (/\btip\b|tips|gratuity|tip driver|tip pengemudi/.test(l)) return "tip"
  if (
    /ongkir|ongkos|kirim|delivery|pengiriman|shipping|asuransi|insurance|biaya|\bfee\b|layanan|admin|kemasan|packaging|handling|aplikasi|platform|parkir|toll|tol\b/.test(
      l,
    )
  )
    return "shipping"
  return "other"
}

/**
 * Turn the copied charge lines into the breakdown fields. Unknown positive
 * lines become items (named as printed) so nothing disappears silently.
 * No-op when the model returned no charges.
 */
export function bucketCharges(x: Extraction): void {
  if (x.charges.length === 0) return
  const items = x.items
  // Identical lines are normally real (two "Diskon ongkir -10.000"
  // vouchers). Only when counting them all breaks the totals, and counting
  // them once balances, were they copied twice from overlapping parts.
  const all = sortCharges(x, items, false)
  if (!totalsMismatch({ ...x, ...all })) return void Object.assign(x, all)
  const once = sortCharges(x, items, true)
  Object.assign(x, totalsMismatch({ ...x, ...once }) ? all : once)
}

function sortCharges(
  x: Extraction,
  baseItems: Extraction["items"],
  dedupe: boolean,
): Pick<
  Extraction,
  "items" | "tax" | "serviceCharge" | "shipping" | "tip" | "discount"
> {
  const sums = { tax: 0, service: 0, shipping: 0, tip: 0, discount: 0 }
  const items = [...baseItems]
  const seen = new Set<string>()
  for (const c of x.charges) {
    if (c.amount === null || c.amount === 0 || !c.label) continue
    const key = `${c.label.toLowerCase()}|${c.amount}`
    if (dedupe && seen.has(key)) continue
    seen.add(key)
    const bucket = classifyCharge(c.label, c.amount)
    if (bucket === "skip") continue
    if (bucket === "other") {
      // A summary of an item already listed ("Total proteksi produk" next
      // to the item "Proteksi Produk") is a repeat, not a new line.
      const words = new Set(
        c.label
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length > 2 && w !== "total"),
      )
      const amount = Math.abs(c.amount)
      const repeat = items.some(
        (i) =>
          i.total === amount &&
          i.name
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .some((w) => words.has(w)),
      )
      if (!repeat)
        items.push({
          name: c.label,
          quantity: null,
          unitPrice: null,
          total: amount,
        })
      continue
    }
    sums[bucket] += Math.abs(c.amount)
  }
  const orNull = (n: number) => (n === 0 ? null : n)
  return {
    items,
    tax: orNull(sums.tax),
    serviceCharge: orNull(sums.service),
    shipping: orNull(sums.shipping),
    tip: orNull(sums.tip),
    discount: orNull(sums.discount),
  }
}

/**
 * Parts of a long receipt overlap, and the model sometimes lists the lines
 * in the overlap twice. If the items add up to more than the total and
 * dropping exact repeats (same name and line total) makes them match it,
 * the repeats were overlap: drop them. Real repeated purchases survive,
 * because dropping them wouldn't balance. Returns how many were dropped.
 */
export function dropOverlapRepeats(x: Extraction): number {
  if (x.total === null || x.items.length < 2) return 0
  const mismatch = totalsMismatch(x)
  if (!mismatch || mismatch.expected <= mismatch.got) return 0
  const seen = new Set<string>()
  const kept: typeof x.items = []
  for (const item of x.items) {
    const key = `${item.name.trim().toLowerCase()}|${item.total}`
    if (seen.has(key)) continue
    seen.add(key)
    kept.push(item)
  }
  const dropped = x.items.length - kept.length
  if (dropped === 0) return 0
  const candidate = { ...x, items: kept }
  if (totalsMismatch(candidate)) return 0
  x.items = kept
  return dropped
}

/**
 * Tax already inside the item prices (Indonesian minimarkets print
 * "DPP= 12,716 PPN= 1,526" under a total that already includes it). True
 * when the items match the total without the tax and not with it.
 */
export function taxIncludedInItems(x: Extraction): boolean {
  if (!x.tax || x.tax <= 0 || x.total === null || x.items.length === 0)
    return false
  const itemsSum = x.items.reduce((s, i) => s + (i.total ?? 0), 0)
  const rest =
    itemsSum +
    (x.serviceCharge ?? 0) +
    (x.shipping ?? 0) +
    (x.tip ?? 0) -
    Math.abs(x.discount ?? 0)
  const tolerance = Math.max(1, Math.abs(x.total) * 0.001)
  return (
    Math.abs(rest - x.total) <= tolerance &&
    Math.abs(rest + x.tax - x.total) > tolerance
  )
}

export interface ImplausibleItem {
  index: number
  name: string
  total: number
  /** unit price × quantity when the model read both, else null. */
  fix: number | null
}

/**
 * Item prices that can't be right, usually a barcode / product code read as
 * the price ("000010254011 38,800 1 38,800" → 10,254,011). An item is
 * implausible when its total disagrees with unit price × quantity by a wide
 * margin, is larger than the receipt's subtotal / total, or is a long number
 * dwarfing every other item put together.
 */
export function implausibleItems(x: Extraction): ImplausibleItem[] {
  if (x.docType !== "receipt") return []
  const out: ImplausibleItem[] = []
  const totals = x.items.map((i) => Math.abs(i.total ?? 0))
  const sum = totals.reduce((a, b) => a + b, 0)
  const ceiling = Math.max(Math.abs(x.subtotal ?? 0), Math.abs(x.total ?? 0))
  for (const [index, item] of x.items.entries()) {
    const t = Math.abs(item.total ?? 0)
    if (t === 0) continue
    const fromUnit =
      item.unitPrice !== null && item.quantity !== null && item.unitPrice > 0
        ? Math.round(item.unitPrice * item.quantity * 100) / 100
        : null
    const others = sum - t
    // Only the barcode direction: a price far above unit price × quantity.
    const offUnit = fromUnit !== null && fromUnit > 0 && t > fromUnit * 1.5
    const overCeiling = ceiling > 0 && x.items.length > 1 && t > ceiling * 1.01
    const codeLike =
      Math.round(t).toString().length >= 7 && others > 0 && t > others * 20
    if (offUnit || overCeiling || codeLike) {
      out.push({
        index,
        name: item.name,
        total: t,
        fix: fromUnit !== null && fromUnit !== t ? fromUnit : null,
      })
    }
  }
  return out
}

/**
 * After the retry: use unit price × quantity where the model read both.
 * Returns the items still left implausible (the resolver warns about them).
 */
export function fixImplausibleItems(x: Extraction): ImplausibleItem[] {
  const left: ImplausibleItem[] = []
  for (const bad of implausibleItems(x)) {
    const item = x.items[bad.index]
    if (item && bad.fix !== null && bad.fix <= bad.total) item.total = bad.fix
    else left.push(bad)
  }
  return left
}

export type ReceiptPart = "top" | "bottom"

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")

/**
 * Which ends of a receipt aren't in the photo(s). The top is missing when no
 * store name was read, or the "store name" is really the first item (the
 * header was cut off). The bottom is missing when no final total line was
 * seen; a SUBTOTAL alone doesn't count. The model is told to give a null
 * total then, and any number it gave anyway is dropped: it would be a guess.
 */
export function missingParts(x: Extraction): ReceiptPart[] {
  if (x.docType !== "receipt") return []
  const out: ReceiptPart[] = []
  const merchant = x.merchant ?? x.merchantRaw
  const items = new Set(x.items.map((i) => squash(i.name)))
  if (!merchant || items.has(squash(merchant))) out.push("top")
  if (!x.totalLabel || /^\s*sub\s*-?\s*total/i.test(x.totalLabel))
    out.push("bottom")
  return out
}

/**
 * Arithmetic check: items + tax + service + tip - discount should equal total.
 * Returns null when there is not enough data to check.
 */
export function totalsMismatch(
  x: Extraction,
): { expected: number; got: number } | null {
  if (x.total === null || x.items.length === 0) return null
  const itemsSum = x.items.reduce((s, i) => s + (i.total ?? 0), 0)
  if (itemsSum === 0) return null
  const base = x.subtotal ?? itemsSum
  const computed =
    base +
    (x.tax ?? 0) +
    (x.serviceCharge ?? 0) +
    (x.shipping ?? 0) +
    (x.tip ?? 0) -
    Math.abs(x.discount ?? 0)
  // Receipts are printed exactly; allow only per-line rounding.
  const tolerance = Math.max(1, Math.abs(x.total) * 0.001)
  // Accept either the subtotal-based or the items-based computation.
  const computedFromItems =
    itemsSum +
    (x.tax ?? 0) +
    (x.serviceCharge ?? 0) +
    (x.shipping ?? 0) +
    (x.tip ?? 0) -
    Math.abs(x.discount ?? 0)
  if (
    Math.abs(computed - x.total) <= tolerance ||
    Math.abs(computedFromItems - x.total) <= tolerance ||
    Math.abs(itemsSum - x.total) <= tolerance
  ) {
    return null
  }
  return { expected: computedFromItems, got: x.total }
}
