import type { DbOrTx } from "@core/db/try"
import {
  matchCounterparty,
  normalizeName,
  trustedCategory,
} from "@core/services/counterparties"
import type { DraftTx, ResolveContext } from "@core/services/inference/resolve"

/**
 * Local, instant parser for one-line entries — no model involved:
 *   "coffee 35k gopay"
 *   "+10jt bca salary"
 *   "lunch 45.000 food bca"
 *   "200 usdc ledger to binance fee 1"
 */

const MULTIPLIERS: Record<string, number> = {
  k: 1e3,
  rb: 1e3,
  ribu: 1e3,
  jt: 1e6,
  juta: 1e6,
  m: 1e6,
  mio: 1e6,
  b: 1e9,
}

const AMOUNT_RE = /^([+-])?(\d[\d.,]*)(k|rb|ribu|jt|juta|m|mio|b)?$/i

const INCOME_WORDS = new Set([
  "salary",
  "gaji",
  "income",
  "received",
  "receive",
  "refund",
  "bonus",
  "paid",
  "dividend",
  "interest",
  "terima",
])
const TRANSFER_WORDS = new Set(["to", "ke", "->", "→"])

/** Keyword → category name hints (matched against the user's categories). */
const CATEGORY_HINTS: Array<[RegExp, string]> = [
  [
    /^(coffee|kopi|lunch|dinner|breakfast|makan|food|eat|snack|drink|cafe|resto)/,
    "food",
  ],
  [/^(grocer|indomaret|alfamart|supermarket|market|sayur)/, "grocer"],
  [
    /^(grab|gojek|gocar|goride|taxi|uber|bus|train|krl|mrt|fuel|bensin|pertalite|parking|parkir|toll|tol)/,
    "transport",
  ],
  [/^(netflix|spotify|youtube|icloud|subscription|langganan)/, "subscri"],
  [/^(electric|listrik|pln|water|pdam|internet|wifi|phone|pulsa|bill)/, "bill"],
  [/^(rent|sewa|kos|kost)/, "hous"],
  [/^(doctor|dokter|pharmacy|apotek|medicine|obat|hospital)/, "health"],
  [/^(movie|cinema|bioskop|game|concert)/, "entertain"],
  [/^(salary|gaji)/, "salary"],
  [/^(refund)/, "refund"],
]

function parseAmountToken(
  token: string,
): { value: number; sign: 1 | -1 | 0 } | null {
  const m = AMOUNT_RE.exec(token)
  if (!m) return null
  let digits = m[2] ?? ""
  // "35.000" / "1.250.000" thousands dots, "1,250,000" commas, "12,5" decimal comma.
  if (/^\d{1,3}([.,]\d{3})+$/.test(digits)) digits = digits.replace(/[.,]/g, "")
  else if (/^\d+,\d+$/.test(digits)) digits = digits.replace(",", ".")
  else digits = digits.replace(/,/g, "")
  const n = Number(digits)
  if (!Number.isFinite(n)) return null
  const mult = m[3] ? (MULTIPLIERS[m[3].toLowerCase()] ?? 1) : 1
  return { value: n * mult, sign: m[1] === "+" ? 1 : m[1] === "-" ? -1 : 0 }
}

interface Hit {
  walletId: string
  start: number
  len: number
}

function findWallets(ctx: ResolveContext, words: string[]): Hit[] {
  const hits: Hit[] = []
  for (const w of ctx.wallets) {
    const keys = [w.name, w.institution ?? ""]
      .map(normalizeName)
      .filter((k) => k.length >= 2)
    for (let len = 3; len >= 1; len--) {
      for (let i = 0; i + len <= words.length; i++) {
        const phrase = normalizeName(words.slice(i, i + len).join(" "))
        if (phrase && keys.includes(phrase))
          hits.push({ walletId: w.id, start: i, len })
      }
    }
  }
  // Keep longest non-overlapping matches, in sentence order.
  hits.sort((a, b) => b.len - a.len)
  const used = new Set<number>()
  const out: Hit[] = []
  for (const h of hits) {
    const idx = Array.from({ length: h.len }, (_, k) => h.start + k)
    if (idx.some((i) => used.has(i))) continue
    if (out.some((o) => o.walletId === h.walletId)) continue
    for (const i of idx) used.add(i)
    out.push(h)
  }
  return out.sort((a, b) => a.start - b.start)
}

export async function quickParse(
  db: DbOrTx,
  ctx: ResolveContext,
  text: string,
): Promise<DraftTx | null> {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return null
  const used = new Set<number>()

  // Amounts (first = main, a number after "fee"/"biaya" = fee)
  let amount: { value: number; sign: 1 | -1 | 0 } | null = null
  let fee: number | null = null
  for (let i = 0; i < words.length; i++) {
    const token = words[i] ?? ""
    const parsed = parseAmountToken(token)
    if (!parsed) continue
    const prev = (words[i - 1] ?? "").toLowerCase()
    if ((prev === "fee" || prev === "biaya") && amount) {
      fee = parsed.value
      used.add(i).add(i - 1)
    } else if (!amount) {
      amount = parsed
      used.add(i)
    }
  }
  if (!amount) return null

  // Asset code (usdc, btc, usd...)
  const allCodes = new Set(
    ctx.wallets.flatMap((w) => w.accounts.map((a) => a.code)),
  )
  let code: string | null = null
  words.forEach((w, i) => {
    const upper = w.toUpperCase()
    if (!code && allCodes.has(upper) && !used.has(i)) {
      code = upper
      used.add(i)
    }
  })

  const walletHits = findWallets(ctx, words).filter(
    (h) =>
      !Array.from({ length: h.len }, (_, k) => h.start + k).some((i) =>
        used.has(i),
      ),
  )
  for (const h of walletHits)
    for (let k = 0; k < h.len; k++) used.add(h.start + k)

  const lower = words.map((w) => w.toLowerCase())
  const transferIdx = lower.findIndex(
    (w, i) => TRANSFER_WORDS.has(w) && !used.has(i),
  )
  const isIncome = amount.sign === 1 || lower.some((w) => INCOME_WORDS.has(w))
  const isTransfer =
    walletHits.length >= 2 ||
    (transferIdx >= 0 &&
      walletHits.length >= 1 &&
      walletHits.some((h) => h.start > transferIdx))
  if (transferIdx >= 0) used.add(transferIdx)

  const accountFor = (walletId: string | undefined) => {
    const w = ctx.wallets.find((x) => x.id === walletId)
    if (!w) return null
    return (
      w.accounts.find((a) => a.code === code) ??
      w.accounts.find((a) => a.code === ctx.displayCurrency) ??
      w.accounts[0] ??
      null
    )
  }

  const rest = words.filter((_, i) => !used.has(i))
  const restText = rest.join(" ").trim()
  const cp = restText ? await matchCounterparty(db, ctx.userId, restText) : null

  // Category: user's category names, then keyword hints.
  const kind = isTransfer ? "transfer" : isIncome ? "income" : "expense"
  const pool = ctx.categories.filter(
    (c) => c.kind === (kind === "income" ? "income" : "expense"),
  )
  // Quick add has no model: a trusted memory first, then the words typed,
  // then an unconfirmed memory.
  let categoryId: string | null = trustedCategory(cp)
  let categoryWordIdx = -1
  if (!categoryId && kind !== "transfer") {
    rest.forEach((word, i) => {
      if (categoryId) return
      const w = word.toLowerCase()
      const direct = pool.find(
        (c) => c.name.toLowerCase().startsWith(w) && w.length >= 3,
      )
      if (direct) {
        categoryId = direct.id
        categoryWordIdx = i
        return
      }
      for (const [re, hint] of CATEGORY_HINTS) {
        if (re.test(w)) {
          const cat = pool.find((c) => c.name.toLowerCase().includes(hint))
          if (cat) {
            categoryId = cat.id
            return
          }
        }
      }
    })
  }
  if (!categoryId && kind !== "transfer")
    categoryId = cp?.defaultCategoryId ?? null
  const description = rest
    .filter((_, i) => i !== categoryWordIdx)
    .join(" ")
    .trim()

  const fromHit = walletHits[0]
  const toHit = isTransfer ? walletHits[1] : undefined
  const from =
    accountFor(fromHit?.walletId) ??
    (cp?.defaultAccountId
      ? (ctx.wallets
          .flatMap((w) => w.accounts)
          .find((a) => a.id === cp.defaultAccountId) ?? null)
      : null)
  const to = accountFor(toHit?.walletId)

  const flags: string[] = []
  if (!from) flags.push("accountId")
  if (kind === "transfer" && !to) flags.push("toAccountId")
  if (kind !== "transfer" && !categoryId) flags.push("categoryId")

  const decimals = from?.decimals ?? 2
  const fmt = (n: number) => String(Number(n.toFixed(decimals)))
  return {
    kind,
    occurredAt: new Date().toISOString(),
    counterparty:
      kind === "transfer" ? null : (cp?.name ?? (description || null)),
    counterpartyRaw: null,
    counterpartyId: kind === "transfer" ? null : (cp?.id ?? null),
    merchant: kind === "transfer" ? null : (cp?.name ?? null),
    platform: null,
    categoryId,
    description: kind === "transfer" ? description || null : null,
    note: null,
    accountId: from?.id ?? null,
    amount: fmt(Math.abs(amount.value)),
    toAccountId: to?.id ?? null,
    toAmount: null,
    fee: fee !== null ? fmt(fee) : null,
    currency: from?.code ?? code,
    lineItems: [],
    flags,
    warnings: [],
    suggestReview: false,
  }
}
