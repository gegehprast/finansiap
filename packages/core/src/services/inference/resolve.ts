import {
  accounts,
  assets,
  type Counterparty,
  categories,
  postings,
  transactions,
  users,
  wallets,
} from "@core/db/schemas"
import type { DbOrTx } from "@core/db/try"
import { walletRoles } from "@core/services/access"
import {
  matchCounterparty,
  normalizeName,
  trustedCategory,
} from "@core/services/counterparties"
import { balancesByAccount } from "@core/services/wallets"
import {
  DOC_TYPES,
  LINE_KINDS,
  type LineKind,
  parseAmount,
  TX_KINDS,
  toDecimalString,
} from "@finansiap/shared"
import { and, desc, eq, inArray, isNull } from "drizzle-orm"
import { z } from "zod"
import {
  type Extraction,
  implausibleItems,
  missingParts,
  taxIncludedInItems,
  totalsMismatch,
} from "./extraction"
import type { PromptContext } from "./prompt"

// ---------------------------------------------------------------------------
// Draft schema (what the confirm sheet receives)
// ---------------------------------------------------------------------------

export const DraftTxSchema = z.object({
  kind: z.enum(TX_KINDS),
  occurredAt: z.string(),
  /** The name as read; saved on the transaction. */
  counterparty: z.string().nullable(),
  counterpartyRaw: z.string().nullable(),
  /** The remembered merchant it matched (memory comes from here). */
  counterpartyId: z.string().nullable().default(null),
  merchant: z.string().nullable().default(null),
  /** Marketplace / app it was bought through ("Tokopedia"). */
  platform: z.string().nullable().default(null),
  categoryId: z.string().nullable(),
  description: z.string().nullable(),
  note: z.string().nullable(),
  accountId: z.string().nullable(),
  amount: z.string().nullable(),
  toAccountId: z.string().nullable(),
  toAmount: z.string().nullable(),
  fee: z.string().nullable(),
  currency: z.string().nullable(),
  lineItems: z.array(
    z.object({
      kind: z.enum(LINE_KINDS),
      name: z.string(),
      quantity: z.string().nullable(),
      amount: z.string(),
    }),
  ),
  /** Fields the user should double-check. */
  flags: z.array(z.string()),
  warnings: z.array(z.string()),
  suggestReview: z.boolean(),
})

export const DraftBalanceSchema = z.object({
  assetCode: z.string(),
  assetId: z.string().nullable(),
  accountId: z.string().nullable(),
  network: z.string().nullable(),
  scanned: z.string(),
  ledger: z.string().nullable(),
  delta: z.string().nullable(),
})

export const DraftSchema = z
  .object({
    docType: z.enum(DOC_TYPES),
    transactions: z.array(DraftTxSchema),
    balances: z.array(DraftBalanceSchema),
    walletId: z.string().nullable(),
    warnings: z.array(z.string()),
    confidence: z.number().nullable(),
    /** Ends of a receipt that aren't in the photo(s); add them as parts. */
    missingParts: z.array(z.enum(["top", "bottom"])).default([]),
  })
  .meta({ id: "ReceiptDraft" })

export type Draft = z.infer<typeof DraftSchema>
export type DraftTx = z.infer<typeof DraftTxSchema>

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

interface CtxAccount {
  id: string
  walletId: string
  assetId: string
  code: string
  decimals: number
}

interface CtxWallet {
  id: string
  name: string
  type: string
  institution: string | null
  address: string | null
  network: string | null
  cardLast4: string[]
  accounts: CtxAccount[]
}

export interface ResolveContext {
  userId: string
  displayCurrency: string
  timezone: string
  wallets: CtxWallet[]
  categories: Array<{ id: string; name: string; kind: string }>
  hintWalletId: string | null
}

/** Load everything the resolver and the prompt need, once per job. */
export async function loadResolveContext(
  db: DbOrTx,
  userId: string,
  options: { timezone?: string | null; hintWalletId?: string | null },
): Promise<ResolveContext> {
  const [user] = await db
    .select({ displayCurrency: users.displayCurrency })
    .from(users)
    .where(eq(users.id, userId))
  const roles = await walletRoles(db, userId)
  const editable = [...roles.entries()]
    .filter(([, r]) => r !== "viewer")
    .map(([id]) => id)
  const walletRows =
    editable.length > 0
      ? await db
          .select()
          .from(wallets)
          .where(
            and(inArray(wallets.id, editable), eq(wallets.archived, false)),
          )
          .orderBy(wallets.sortOrder, wallets.createdAt)
      : []
  const accountRows =
    walletRows.length > 0
      ? await db
          .select({
            id: accounts.id,
            walletId: accounts.walletId,
            assetId: accounts.assetId,
            code: assets.code,
            decimals: assets.decimals,
          })
          .from(accounts)
          .innerJoin(assets, eq(assets.id, accounts.assetId))
          .where(
            and(
              inArray(
                accounts.walletId,
                walletRows.map((w) => w.id),
              ),
              eq(accounts.archived, false),
            ),
          )
      : []
  const cats = await db
    .select({ id: categories.id, name: categories.name, kind: categories.kind })
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.archived, false)))
    .orderBy(categories.sortOrder)

  return {
    userId,
    displayCurrency: user?.displayCurrency ?? "USD",
    timezone: options.timezone || "UTC",
    wallets: walletRows.map((w) => ({
      id: w.id,
      name: w.name,
      type: w.type,
      institution: w.institution,
      address: w.address,
      network: w.network,
      cardLast4: w.cardLast4,
      accounts: accountRows.filter((a) => a.walletId === w.id),
    })),
    categories: cats,
    hintWalletId:
      options.hintWalletId &&
      walletRows.some((w) => w.id === options.hintWalletId)
        ? options.hintWalletId
        : null,
  }
}

export function toPromptContext(ctx: ResolveContext): PromptContext {
  const hint = ctx.wallets.find((w) => w.id === ctx.hintWalletId)
  return {
    today: todayIn(ctx.timezone),
    timezone: ctx.timezone,
    displayCurrency: ctx.displayCurrency,
    wallets: ctx.wallets.map((w) => ({
      name: w.name,
      type: w.type,
      institution: w.institution,
      currencies: w.accounts.map((a) => a.code),
      cardLast4: w.cardLast4,
    })),
    expenseCategories: ctx.categories
      .filter((c) => c.kind === "expense")
      .map((c) => c.name),
    incomeCategories: ctx.categories
      .filter((c) => c.kind === "income")
      .map((c) => c.name),
    hintWallet: hint
      ? { name: hint.name, assets: hint.accounts.map((a) => a.code) }
      : null,
  }
}

function todayIn(timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

// ---------------------------------------------------------------------------
// Matching helpers
// ---------------------------------------------------------------------------

function nameScore(wallet: CtxWallet, raw: string | null): number {
  if (!raw) return 0
  const needle = normalizeName(raw)
  if (needle.length < 2) return 0
  let best = 0
  for (const candidate of [wallet.name, wallet.institution ?? ""]) {
    const key = normalizeName(candidate)
    if (!key) continue
    if (key === needle) best = Math.max(best, 3)
    else if (
      key.length >= 3 &&
      (needle.includes(key) || key.includes(needle))
    ) {
      best = Math.max(best, 2)
    }
  }
  return best
}

function accountIn(wallet: CtxWallet, code: string | null): CtxAccount | null {
  if (wallet.accounts.length === 0) return null
  if (code) {
    const exact = wallet.accounts.find((a) => a.code === code)
    if (exact) return exact
  }
  return wallet.accounts[0] ?? null
}

function knownCode(raw: string | null): string | null {
  if (!raw) return null
  const code = raw
    .trim()
    .toUpperCase()
    .replace(/^RP\.?$/, "IDR")
    .replace(/^\$$/, "USD")
  const symbols: Record<string, string> = {
    "€": "EUR",
    "£": "GBP",
    "¥": "JPY",
    RP: "IDR",
    RM: "MYR",
    S$: "SGD",
  }
  return symbols[code] ?? (/^[A-Z0-9.]{2,10}$/.test(code) ? code : null)
}

async function lastUsedAccount(
  db: DbOrTx,
  ctx: ResolveContext,
  code: string | null,
  kind: "expense" | "income",
): Promise<string | null> {
  const ids = ctx.wallets
    .flatMap((w) => w.accounts)
    .filter((a) => !code || a.code === code)
    .map((a) => a.id)
  if (ids.length === 0) return null
  const [row] = await db
    .select({ accountId: postings.accountId })
    .from(postings)
    .innerJoin(transactions, eq(transactions.id, postings.transactionId))
    .where(
      and(
        inArray(postings.accountId, ids),
        eq(transactions.kind, kind),
        eq(transactions.createdBy, ctx.userId),
        isNull(transactions.deletedAt),
      ),
    )
    .orderBy(desc(transactions.occurredAt))
    .limit(1)
  return row?.accountId ?? null
}

function findAccount(
  ctx: ResolveContext,
  id: string | null,
): CtxAccount | null {
  if (!id) return null
  for (const w of ctx.wallets) {
    const a = w.accounts.find((x) => x.id === id)
    if (a) return a
  }
  return null
}

function bestWalletByName(
  ctx: ResolveContext,
  ...names: Array<string | null>
): CtxWallet | null {
  let best: { w: CtxWallet; score: number } | null = null
  for (const w of ctx.wallets) {
    const score = Math.max(...names.map((n) => nameScore(w, n)))
    if (score > 0 && (!best || score > best.score)) best = { w, score }
  }
  return best?.w ?? null
}

/**
 * A merchant's remembered category wins over the model's guess once two saves
 * agreed on it (it reflects how the user files things). Before that the
 * model's guess wins, and the unconfirmed memory is only a fallback. Any
 * disagreement is flagged so the review shows "check".
 */
function pickCategory(
  ctx: ResolveContext,
  cp: Counterparty | null,
  guess: string | null,
  kind: "expense" | "income",
  flags: Set<string>,
): string | null {
  const guessed = categoryByGuess(ctx, guess, kind)
  const trusted = trustedCategory(cp)
  const remembered = cp?.defaultCategoryId ?? null
  const pick = trusted ?? guessed ?? remembered
  if (!pick) flags.add("categoryId")
  if (remembered && guessed && remembered !== guessed) flags.add("categoryId")
  return pick
}

function categoryByGuess(
  ctx: ResolveContext,
  guess: string | null,
  kind: "expense" | "income",
): string | null {
  if (!guess) return null
  const g = guess.trim().toLowerCase()
  const pool = ctx.categories.filter((c) => c.kind === kind)
  return (
    pool.find((c) => c.name.toLowerCase() === g)?.id ??
    pool.find(
      (c) =>
        c.name.toLowerCase().includes(g) || g.includes(c.name.toLowerCase()),
    )?.id ??
    null
  )
}

function occurredAt(
  ctx: ResolveContext,
  date: string | null,
  time: string | null,
): { iso: string; ok: boolean } {
  const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null
  const t =
    time && /^\d{1,2}:\d{2}/.test(time)
      ? time.slice(0, 5).padStart(5, "0")
      : "12:00"
  if (!d) return { iso: new Date().toISOString(), ok: false }
  const local = new Date(`${d}T${t}:00Z`)
  if (Number.isNaN(local.getTime()))
    return { iso: new Date().toISOString(), ok: false }
  // Interpret date/time in the user's timezone.
  const offsetMs = tzOffsetMs(ctx.timezone, local)
  const iso = new Date(local.getTime() - offsetMs).toISOString()
  const ageDays = (Date.now() - new Date(iso).getTime()) / 86_400_000
  return { iso, ok: ageDays > -2 && ageDays < 730 }
}

function tzOffsetMs(timeZone: string, at: Date): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(at)
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value)
    const asUtc = Date.UTC(
      get("year"),
      get("month") - 1,
      get("day"),
      get("hour"),
      get("minute"),
      get("second"),
    )
    return asUtc - at.getTime()
  } catch {
    return 0
  }
}

function fmt(n: number | null, decimals: number): string | null {
  if (n === null) return null
  const atomic = parseAmount(Math.abs(n), decimals, { round: true })
  return atomic === null ? null : toDecimalString(atomic, decimals)
}

const LOW = 0.6

// ---------------------------------------------------------------------------
// Resolve
// ---------------------------------------------------------------------------

export async function resolveDraft(
  db: DbOrTx,
  ctx: ResolveContext,
  x: Extraction,
): Promise<Draft> {
  const warnings: string[] = []
  const draft: Draft = {
    docType: x.docType,
    transactions: [],
    balances: [],
    walletId: null,
    warnings,
    confidence: x.confidenceOverall,
    missingParts: missingParts(x),
  }
  const code = knownCode(x.currency)

  if (x.docType === "balance") {
    await resolveBalances(db, ctx, x, draft)
    return draft
  }

  if (x.docType === "statement") {
    const wallet =
      ctx.wallets.find((w) => w.id === ctx.hintWalletId) ??
      bestWalletByName(ctx, x.accountName, x.paymentProvider)
    const account = wallet ? accountIn(wallet, code) : null
    if (!account) warnings.push("Pick the wallet this statement belongs to.")
    for (const row of x.statementRows) {
      if (row.amount === null || row.amount === 0) continue
      const kind = row.amount < 0 ? "expense" : "income"
      const decimals = account?.decimals ?? 2
      const when = occurredAt(ctx, row.date, null)
      const cp = row.description
        ? await matchCounterparty(db, ctx.userId, row.description)
        : null
      draft.transactions.push({
        kind,
        occurredAt: when.iso,
        counterparty: cp?.name ?? (row.description || null),
        counterpartyId: cp?.id ?? null,
        merchant: cp?.name ?? null,
        platform: null,
        counterpartyRaw: row.description || null,
        categoryId: cp?.defaultCategoryId ?? null,
        description: null,
        note: null,
        accountId: account?.id ?? null,
        amount: fmt(row.amount, decimals),
        toAccountId: null,
        toAmount: null,
        fee: null,
        currency: account?.code ?? code,
        lineItems: [],
        flags: [
          ...(when.ok ? [] : ["occurredAt"]),
          ...(cp?.defaultCategoryId ? [] : ["categoryId"]),
        ],
        warnings: [],
        suggestReview: !when.ok,
      })
    }
    if (draft.transactions.length === 0)
      warnings.push("No transactions were found in this statement.")
    draft.walletId = wallet?.id ?? null
    return draft
  }

  if (x.docType === "transfer") {
    draft.transactions.push(await resolveTransfer(db, ctx, x, code))
    return draft
  }

  // receipt / unknown -> expense
  draft.transactions.push(await resolveReceipt(db, ctx, x, code))
  if (x.docType === "unknown") {
    warnings.push("This doesn't look like a receipt. Check every field.")
  }
  return draft
}

async function resolveReceipt(
  db: DbOrTx,
  ctx: ResolveContext,
  x: Extraction,
  code: string | null,
): Promise<DraftTx> {
  const flags = new Set<string>()
  const warnings: string[] = []
  const missing = missingParts(x)
  // With the header cut off, the "store name" is usually the first item.
  const merchant = missing.includes("top")
    ? null
    : (x.merchant ?? x.merchantRaw)
  const cp =
    (merchant ? await matchCounterparty(db, ctx.userId, merchant) : null) ??
    (merchant && x.merchantRaw && x.merchantRaw !== merchant
      ? await matchCounterparty(db, ctx.userId, x.merchantRaw)
      : null)

  // Account
  let account: CtxAccount | null = null
  let how = ""
  if (x.cardLast4) {
    const w = ctx.wallets.find((w) =>
      w.cardLast4.includes(x.cardLast4 as string),
    )
    if (w) {
      account = accountIn(w, code)
      how = "card"
    }
  }
  if (!account) {
    const w = bestWalletByName(ctx, x.paymentProvider, x.fromAccount)
    if (w) {
      account = accountIn(w, code)
      how = "provider"
    }
  }
  if (!account && cp?.defaultAccountId) {
    account = findAccount(ctx, cp.defaultAccountId)
    if (account) how = "merchant"
  }
  if (!account && x.paymentMethod === "cash") {
    const w =
      ctx.wallets.find(
        (w) => w.type === "cash" && accountIn(w, code)?.code === code,
      ) ?? ctx.wallets.find((w) => w.type === "cash")
    if (w) {
      account = accountIn(w, code)
      how = "cash"
    }
  }
  if (!account) {
    account = findAccount(ctx, await lastUsedAccount(db, ctx, code, "expense"))
    if (account) how = "recent"
  }
  if (!account) {
    account =
      ctx.wallets
        .flatMap((w) => w.accounts)
        .find((a) => a.code === (code ?? ctx.displayCurrency)) ??
      ctx.wallets[0]?.accounts[0] ??
      null
    how = "fallback"
  }
  if (!account) {
    flags.add("accountId")
    warnings.push("Add a wallet first, then pick it here.")
  } else if (how === "recent" || how === "fallback") {
    flags.add("accountId")
  }
  if (account && code && account.code !== code) {
    flags.add("amount")
    warnings.push(
      `The receipt is in ${code} but the chosen wallet holds ${account.code}. Enter the amount charged in ${account.code}.`,
    )
  }

  const decimals = account?.decimals ?? 2
  const when = occurredAt(ctx, x.date, x.time)
  if (!when.ok) flags.add("occurredAt")
  if ((x.confidenceDate ?? 1) < LOW) flags.add("occurredAt")

  // A cut-off bottom is shown as its own prompt to add the rest.
  if (x.total === null) {
    flags.add("amount")
    if (!missing.includes("bottom")) warnings.push("Couldn't read the total.")
  }
  if ((x.confidenceTotal ?? 1) < LOW) flags.add("amount")
  const mismatch = totalsMismatch(x)
  if (mismatch) {
    flags.add("amount")
    warnings.push(
      `Items add up to ${mismatch.expected.toLocaleString()} but the total says ${mismatch.got.toLocaleString()}.`,
    )
  }
  for (const bad of implausibleItems(x)) {
    flags.add("amount")
    warnings.push(
      `"${bad.name}" reads as ${bad.total.toLocaleString()}, which looks like a product code, not a price. Check it.`,
    )
  }
  if (!merchant || (x.confidenceMerchant ?? 1) < LOW) flags.add("counterparty")

  const categoryId = pickCategory(ctx, cp, x.categoryGuess, "expense", flags)

  const lineItems: DraftTx["lineItems"] = x.items
    .filter((i) => i.name && i.total !== null)
    .map((i) => ({
      kind: "item" as const,
      name: i.name,
      quantity: i.quantity === null ? null : String(i.quantity),
      amount: fmt(i.total, decimals) ?? "0",
    }))
  // Tax / service / shipping / tip / discount become typed breakdown lines.
  // Tax already inside the prices is not added again; it goes in the note.
  const taxIncluded = taxIncludedInItems(x)
  const breakdown: Array<[LineKind, string, number | null]> = [
    ["tax", "Tax", taxIncluded ? null : x.tax],
    ["service", "Service charge", x.serviceCharge],
    ["shipping", "Shipping & fees", x.shipping],
    ["tip", "Tip", x.tip],
    ["discount", "Discount", x.discount],
  ]
  for (const [kind, name, value] of breakdown) {
    const amount = value ? fmt(Math.abs(value), decimals) : null
    if (amount && Number(amount) !== 0) {
      lineItems.push({ kind, name, quantity: null, amount })
    }
  }

  // No total in the photo: start from what the lines add up to.
  const amount =
    x.total === null && lineItems.length
      ? fmt(
          lineItems.reduce(
            (sum, l) =>
              l.kind === "discount"
                ? sum - Number(l.amount)
                : sum + Number(l.amount),
            0,
          ),
          decimals,
        )
      : fmt(x.total, decimals)

  return {
    kind: "expense",
    occurredAt: when.iso,
    // Keep the name as printed; the matched merchant supplies the memory.
    counterparty: merchant ?? cp?.name ?? null,
    counterpartyId: cp?.id ?? null,
    merchant: cp?.name ?? null,
    counterpartyRaw: x.merchantRaw ?? merchant,
    platform: x.platform,
    categoryId,
    description: null,
    note:
      taxIncluded && x.tax
        ? `Prices include tax ${fmt(x.tax, decimals)}`
        : null,
    accountId: account?.id ?? null,
    amount,
    toAccountId: null,
    toAmount: null,
    fee: null,
    currency: code ?? account?.code ?? null,
    lineItems,
    flags: [...flags],
    warnings,
    suggestReview:
      flags.has("amount") ||
      flags.has("accountId") ||
      (x.confidenceOverall ?? 1) < LOW,
  }
}

async function resolveTransfer(
  db: DbOrTx,
  ctx: ResolveContext,
  x: Extraction,
  code: string | null,
): Promise<DraftTx> {
  const flags = new Set<string>()
  const warnings: string[] = []
  const fromW = bestWalletByName(
    ctx,
    x.fromAccount,
    x.fromName,
    x.paymentProvider,
  )
  const toW = bestWalletByName(ctx, x.toAccount, x.toName)
  const when = occurredAt(ctx, x.date, x.time)
  if (!when.ok || (x.confidenceDate ?? 1) < LOW) flags.add("occurredAt")
  if (x.total === null || (x.confidenceTotal ?? 1) < LOW) flags.add("amount")

  const direction = x.direction ?? (toW && !fromW ? "in" : "out")
  const base = {
    occurredAt: when.iso,
    description: x.reference ? `Ref ${x.reference}` : null,
    note: x.notes,
    toAmount: null,
    currency: code,
    lineItems: [],
    warnings,
  }

  if (fromW && toW && fromW.id !== toW.id) {
    const from = accountIn(fromW, code)
    const to = accountIn(toW, code)
    const decimals = from?.decimals ?? 2
    return {
      ...base,
      kind: "transfer",
      counterparty: null,
      counterpartyRaw: null,
      counterpartyId: null,
      merchant: null,
      platform: null,
      categoryId: null,
      accountId: from?.id ?? null,
      amount: fmt(x.total, decimals),
      toAccountId: to?.id ?? null,
      fee: x.fee ? fmt(x.fee, decimals) : null,
      flags: [...flags],
      suggestReview: flags.size > 0,
    }
  }

  if (direction === "in") {
    const w = toW ?? fromW
    const account = w
      ? accountIn(w, code)
      : findAccount(ctx, await lastUsedAccount(db, ctx, code, "income"))
    if (!account || !w) flags.add("accountId")
    const name = x.fromName ?? x.fromAccount
    const cp = name ? await matchCounterparty(db, ctx.userId, name) : null
    const categoryId = pickCategory(ctx, cp, x.categoryGuess, "income", flags)
    return {
      ...base,
      kind: "income",
      counterparty: cp?.name ?? name,
      counterpartyId: cp?.id ?? null,
      merchant: cp?.name ?? null,
      platform: null,
      counterpartyRaw: name,
      categoryId,
      accountId: account?.id ?? null,
      amount: fmt(x.total, account?.decimals ?? 2),
      toAccountId: null,
      fee: null,
      flags: [...flags],
      suggestReview: flags.has("amount") || flags.has("accountId"),
    }
  }

  const w = fromW
  const account = w
    ? accountIn(w, code)
    : findAccount(ctx, await lastUsedAccount(db, ctx, code, "expense"))
  if (!account || !w) flags.add("accountId")
  const name = x.toName ?? x.toAccount ?? x.merchant
  const cp = name ? await matchCounterparty(db, ctx.userId, name) : null
  const categoryId = pickCategory(ctx, cp, x.categoryGuess, "expense", flags)
  const decimals = account?.decimals ?? 2
  return {
    ...base,
    kind: "expense",
    counterparty: cp?.name ?? name,
    counterpartyId: cp?.id ?? null,
    merchant: cp?.name ?? null,
    platform: null,
    counterpartyRaw: name,
    categoryId,
    accountId: account?.id ?? null,
    amount: fmt(x.total, decimals),
    toAccountId: null,
    fee: x.fee ? fmt(x.fee, decimals) : null,
    flags: [...flags],
    suggestReview: flags.has("amount") || flags.has("accountId"),
  }
}

async function resolveBalances(
  db: DbOrTx,
  ctx: ResolveContext,
  x: Extraction,
  draft: Draft,
): Promise<void> {
  const wallet =
    ctx.wallets.find((w) => w.id === ctx.hintWalletId) ??
    bestWalletByName(ctx, x.accountName, x.paymentProvider) ??
    null
  draft.walletId = wallet?.id ?? null
  if (!wallet)
    draft.warnings.push("Pick which wallet these balances belong to.")

  // Models sometimes answer "Ethereum" / "USD Coin" instead of tickers:
  // index every asset by code and by name.
  const assetRows = await db
    .select({
      id: assets.id,
      code: assets.code,
      name: assets.name,
      decimals: assets.decimals,
    })
    .from(assets)
  const assetByCode = new Map<string, (typeof assetRows)[number]>()
  for (const a of assetRows) {
    assetByCode.set(a.name.toUpperCase(), a)
    assetByCode.set(a.name.toUpperCase().replace(/\s+/g, ""), a)
  }
  for (const a of assetRows) assetByCode.set(a.code, a)
  const ledger = wallet
    ? await balancesByAccount(
        db,
        wallet.accounts.map((a) => a.id),
      )
    : new Map()

  const seen = new Set<string>()
  for (const b of x.balances) {
    const raw = b.asset.trim().toUpperCase()
    const asset =
      assetByCode.get(raw) ?? assetByCode.get(raw.replace(/\s+/g, ""))
    const codeUpper = asset?.code ?? raw
    if (!codeUpper || b.amount === null || seen.has(codeUpper)) continue
    seen.add(codeUpper)
    const decimals = asset?.decimals ?? 8
    const scanned = parseAmount(b.amount, decimals, { round: true })
    if (scanned === null) continue
    const account = wallet?.accounts.find((a) => a.code === codeUpper) ?? null
    const current = account ? (ledger.get(account.id) ?? 0n) : null
    draft.balances.push({
      assetCode: codeUpper,
      assetId: asset?.id ?? null,
      accountId: account?.id ?? null,
      network: b.network,
      scanned: toDecimalString(scanned, decimals),
      ledger: current === null ? null : toDecimalString(current, decimals),
      delta:
        current === null
          ? toDecimalString(scanned, decimals)
          : toDecimalString(scanned - current, decimals),
    })
  }
  const unknown = draft.balances
    .filter((b) => !b.assetId)
    .map((b) => b.assetCode)
  if (unknown.length > 0) {
    draft.warnings.push(
      `Unknown assets: ${unknown.join(", ")}. Add them in Settings → Assets to track them.`,
    )
  }
  if (draft.balances.length === 0)
    draft.warnings.push("No balances were found.")
}
