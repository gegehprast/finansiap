import type { LineKind } from "@finansiap/shared"
import {
  AlertTriangle,
  ArrowDown,
  ChevronDown,
  Plus,
  Trash2,
} from "lucide-react"
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react"
import {
  Button,
  Chip,
  cx,
  Field,
  Input,
  Textarea,
  useToast,
} from "@/components/ui"
import {
  ApiError,
  type DraftTx,
  errorMessage,
  type Transaction,
  type TransactionInput,
  type TxKind,
} from "@/lib/api"
import { abs, fromLocalInput, money, toLocalInput } from "@/lib/format"
import {
  type AccountOption,
  accountOptions,
  categoriesFor,
  saveCorrections,
  useCategories,
  useDeleteTransaction,
  usePlatforms,
  useSaveTransaction,
  useWallets,
} from "@/lib/queries"

/**
 * One form for every way a transaction is made: manual entry, quick-add,
 * editing, and confirming a scan. Flagged fields (low model confidence) get
 * an amber "check" marker.
 */

export interface TxFormInitial {
  kind?: TxKind
  amount?: string | null
  accountId?: string | null
  toAccountId?: string | null
  toAmount?: string | null
  fee?: string | null
  counterparty?: string | null
  counterpartyRaw?: string | null
  /** The merchant this name is filed under, and its name. */
  counterpartyId?: string | null
  merchant?: string | null
  /** Marketplace / app it was bought through. */
  platform?: string | null
  categoryId?: string | null
  occurredAt?: string | null
  description?: string | null
  note?: string | null
  tags?: string[]
  status?: "confirmed" | "needs_review"
  reviewNote?: string | null
  lineItems?: Line[]
  currency?: string | null
}

export function initialFromDraft(d: Partial<DraftTx>): TxFormInitial {
  return {
    kind: d.kind,
    amount: d.amount ?? null,
    accountId: d.accountId ?? null,
    toAccountId: d.toAccountId ?? null,
    toAmount: d.toAmount ?? null,
    fee: d.fee ?? null,
    counterparty: d.counterparty ?? null,
    counterpartyRaw: d.counterpartyRaw ?? null,
    counterpartyId: d.counterpartyId ?? null,
    merchant: d.merchant ?? null,
    platform: d.platform ?? null,
    categoryId: d.categoryId ?? null,
    occurredAt: d.occurredAt ?? null,
    description: d.description ?? null,
    note: d.note ?? null,
    lineItems: d.lineItems ?? [],
    currency: d.currency ?? null,
  }
}

export function initialFromTransaction(
  t: Transaction,
  duplicate = false,
): TxFormInitial {
  const main = t.legs.filter((l) => !l.isFee)
  const fee = t.legs.find((l) => l.isFee)
  const out = main.find((l) => l.amount.startsWith("-"))
  const into = main.find((l) => !l.amount.startsWith("-"))
  const isMove = t.kind === "transfer" || t.kind === "exchange"
  const leg = isMove ? out : (main[0] ?? t.legs[0])
  return {
    kind: t.kind,
    amount: leg
      ? t.kind === "adjustment"
        ? leg.amount
        : abs(leg.amount)
      : null,
    accountId: leg?.accountId ?? null,
    toAccountId: isMove ? (into?.accountId ?? null) : null,
    toAmount:
      isMove && into && out && into.assetCode !== out.assetCode
        ? into.amount
        : null,
    fee: fee ? abs(fee.amount) : null,
    counterparty: t.counterparty?.name ?? null,
    counterpartyId: t.counterparty?.id ?? null,
    merchant: t.counterparty?.merchant ?? null,
    platform: t.platform ?? null,
    categoryId: t.category?.id ?? null,
    occurredAt: duplicate ? new Date().toISOString() : t.occurredAt,
    description: t.description,
    note: t.note,
    tags: t.tags,
    status: duplicate ? "confirmed" : t.status,
    reviewNote: duplicate ? null : t.reviewNote,
    lineItems: t.lineItems.map((i) => ({
      kind: i.kind,
      name: i.name,
      quantity: i.quantity,
      amount: i.amount,
    })),
  }
}

type FormKind = "expense" | "income" | "transfer" | "adjustment"

interface Props {
  initial: TxFormInitial
  flags?: string[]
  warnings?: string[]
  transactionId?: string
  receiptId?: string
  origin?: TransactionInput["origin"]
  /** Scan mode shows Save & flag + Discard. */
  scan?: boolean
  autoFocusAmount?: boolean
  onSaved: (tx: Transaction) => void
  onDiscard?: () => void
  discardLabel?: string
  /** Label for the confirm button in scan mode. */
  saveLabel?: string
}

const CATS_SHOWN = 3

function sumLines(items: Line[], breakdown: Breakdown): number {
  return (
    items.reduce((sum, i) => sum + (Number(i.amount) || 0), 0) +
    BREAKDOWN.reduce(
      (sum, [k]) =>
        sum + (k === "discount" ? -1 : 1) * (Number(breakdown[k]) || 0),
      0,
    )
  )
}

export function TxForm({
  initial,
  flags = [],
  warnings = [],
  transactionId,
  receiptId,
  origin,
  scan,
  autoFocusAmount,
  onSaved,
  onDiscard,
  discardLabel = "Discard scan",
  saveLabel = "Save",
}: Props) {
  const wallets = useWallets()
  const categories = useCategories()
  const save = useSaveTransaction()
  const del = useDeleteTransaction()
  const toast = useToast()
  const options = useMemo(
    () => accountOptions(wallets.data).filter((a) => a.canEdit),
    [wallets.data],
  )

  const startKind: FormKind =
    initial.kind === "exchange"
      ? "transfer"
      : ((initial.kind as FormKind | undefined) ?? "expense")
  const [kind, setKind] = useState<FormKind>(startKind)
  const [amount, setAmount] = useState(initial.amount ?? "")
  const [accountId, setAccountId] = useState(initial.accountId ?? "")
  const [toAccountId, setToAccountId] = useState(initial.toAccountId ?? "")
  const [toAmount, setToAmount] = useState(initial.toAmount ?? "")
  const [fee, setFee] = useState(initial.fee ?? "")
  const [counterparty, setCounterparty] = useState(initial.counterparty ?? "")
  const [platform, setPlatform] = useState(initial.platform ?? "")
  const platforms = usePlatforms()
  const [categoryId, setCategoryId] = useState(initial.categoryId ?? "")
  const [when, setWhen] = useState(
    toLocalInput(initial.occurredAt ?? new Date().toISOString()),
  )
  const [note, setNote] = useState(initial.note ?? "")
  const [description, setDescription] = useState(initial.description ?? "")
  const [tags, setTags] = useState((initial.tags ?? []).join(" "))
  const [items, setItems] = useState<Line[]>(() =>
    (initial.lineItems ?? []).filter((l) => (l.kind ?? "item") === "item"),
  )
  const [breakdown, setBreakdown] = useState<Breakdown>(() =>
    breakdownFrom(initial.lineItems ?? []),
  )
  const [flagForReview, setFlagForReview] = useState(
    initial.status === "needs_review",
  )
  const [reviewNote, setReviewNote] = useState(initial.reviewNote ?? "")
  const [allCats, setAllCats] = useState(false)
  const [moreOpen, setMore] = useState(
    Boolean(
      initial.fee ||
        initial.note ||
        initial.tags?.length ||
        (initial.lineItems?.length ?? 0) > 0,
    ),
  )
  // Reviewing a scan should be scroll-only: every field is shown.
  const more = scan || moreOpen
  const [error, setError] = useState<{
    field?: string
    message: string
  } | null>(null)
  const idempotencyKey = useRef(newId())
  const amountRef = useRef<HTMLInputElement>(null)

  // Default account: last used, else first account in the user's display currency.
  useEffect(() => {
    if (accountId || options.length === 0) return
    let last: string | null = null
    try {
      last = localStorage.getItem(`fa.lastAccount.${kind}`)
    } catch {}
    const pick = options.find((o) => o.id === last) ?? options[0]
    if (pick) setAccountId(pick.id)
  }, [options, accountId, kind])

  useEffect(() => {
    if (autoFocusAmount) amountRef.current?.focus()
  }, [autoFocusAmount])

  const from = options.find((o) => o.id === accountId)
  const to = options.find((o) => o.id === toAccountId)
  const crossAsset =
    kind === "transfer" && from && to && from.assetCode !== to.assetCode
  const cats = categoriesFor(
    categories.data,
    kind === "income" ? "income" : "expense",
  )
  const flagged = (f: string) => flags.includes(f)
  const hasLines =
    items.length > 0 || BREAKDOWN.some(([k]) => breakdown[k].trim() !== "")
  const sameName =
    counterparty.trim().toLowerCase() ===
    (initial.counterparty ?? "").trim().toLowerCase()
  const filedUnder =
    sameName &&
    initial.merchant &&
    initial.merchant.toLowerCase() !== counterparty.trim().toLowerCase()
      ? initial.merchant
      : null
  const linesTotal = sumLines(items, breakdown)
  // Editing items, tax or charges recomputes the total. Typing the total
  // directly leaves the lines alone (the warning below shows any gap).
  const followLines = (nextItems: Line[], nextBreakdown: Breakdown) => {
    const total = sumLines(nextItems, nextBreakdown)
    if (total > 0) setAmount(String(Number(total.toFixed(8))))
  }
  const editItems = (next: Line[]) => {
    setItems(next)
    followLines(next, breakdown)
  }
  const editBreakdown = (next: Breakdown) => {
    setBreakdown(next)
    followLines(items, next)
  }
  // Most used / most recent first. Collapsed: the top 3, plus the selected
  // one if it isn't among them.
  const rankedCats = [...cats].sort((a, b) => b.usage - a.usage)
  const shownCats = allCats
    ? rankedCats
    : rankedCats.filter(
        (c, i) => i < CATS_SHOWN || (c.id === categoryId && categoryId !== ""),
      )

  const submit = async (status: "confirmed" | "needs_review") => {
    setError(null)
    if (!accountId)
      return setError({ field: "accountId", message: "Pick a wallet" })
    if (!amount || Number(amount) === 0)
      return setError({ field: "amount", message: "Enter an amount" })
    if (kind === "transfer" && !toAccountId)
      return setError({ field: "toAccountId", message: "Pick where it went" })
    if (crossAsset && !toAmount)
      return setError({
        field: "toAmount",
        message: "Enter the amount received",
      })

    const finalKind: TxKind =
      kind === "transfer" && crossAsset ? "exchange" : kind
    const input: TransactionInput = {
      kind: finalKind,
      occurredAt: fromLocalInput(when),
      accountId,
      amount: amount.trim(),
      toAccountId: kind === "transfer" ? toAccountId : null,
      toAmount: crossAsset ? toAmount.trim() : null,
      fee: fee.trim() || null,
      counterparty:
        kind === "transfer" || kind === "adjustment"
          ? null
          : counterparty.trim() || null,
      counterpartyRaw: initial.counterpartyRaw ?? null,
      // Still the name it came with: keep it filed under the same merchant.
      // Typed a different name: let the engine find (or make) the merchant.
      counterpartyId: sameName ? (initial.counterpartyId ?? null) : null,
      platform:
        kind === "expense" || kind === "income"
          ? platform.trim() || null
          : null,
      categoryId:
        kind === "expense" || kind === "income" ? categoryId || null : null,
      description: description.trim() || null,
      note: note.trim() || null,
      tags: tags
        .split(/[\s,]+/)
        .map((t) => t.replace(/^#/, ""))
        .filter(Boolean),
      status,
      reviewNote:
        status === "needs_review"
          ? reviewNote.trim() || "Flagged when saving"
          : null,
      origin: origin ?? "manual",
      receiptId: receiptId ?? null,
      lineItems: [
        ...items
          .filter((i) => i.name.trim() && i.amount.trim())
          .map((i) => ({
            kind: "item" as const,
            name: i.name.trim(),
            quantity: normalizeQuantity(i.quantity),
            amount: i.amount.trim(),
          })),
        ...BREAKDOWN.filter(([k]) => Number(breakdown[k]) > 0).map(
          ([k, label]) => ({
            kind: k,
            name: label,
            quantity: null,
            amount: normalizeAmount(breakdown[k].trim()),
          }),
        ),
      ],
    }

    try {
      const tx = await save.mutateAsync({
        id: transactionId,
        input,
        idempotencyKey: idempotencyKey.current,
      })
      try {
        localStorage.setItem(`fa.lastAccount.${kind}`, accountId)
      } catch {}
      if (receiptId) {
        const changed: Record<string, { from: unknown; to: unknown }> = {}
        const cmp = (k: string, a: unknown, b: unknown) => {
          if ((a ?? "") !== (b ?? ""))
            changed[k] = { from: a ?? null, to: b ?? null }
        }
        cmp("kind", initial.kind, finalKind)
        cmp("amount", initial.amount, input.amount)
        cmp("accountId", initial.accountId, input.accountId)
        cmp("toAccountId", initial.toAccountId, input.toAccountId)
        cmp("counterparty", initial.counterparty, input.counterparty)
        cmp("categoryId", initial.categoryId, input.categoryId)
        cmp(
          "date",
          initial.occurredAt?.slice(0, 10),
          input.occurredAt?.slice(0, 10),
        )
        cmp("fee", initial.fee, input.fee)
        void saveCorrections(receiptId, changed)
      }
      if (!transactionId) {
        toast.show(
          status === "needs_review" ? "Saved · flagged for review" : "Saved",
          {
            action: { label: "Undo", run: () => del.mutate({ id: tx.id }) },
          },
        )
      } else {
        toast.show("Updated")
      }
      onSaved(tx)
    } catch (e) {
      const field =
        e instanceof ApiError && Array.isArray(e.details)
          ? ((e.details[0] as { field?: string; path?: string } | undefined)
              ?.field ?? (e.details[0] as { path?: string } | undefined)?.path)
          : undefined
      setError({ field, message: errorMessage(e) })
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    // In scan mode the review checkbox is hidden: Save means "this is right",
    // and "Save & flag" is the explicit way to flag.
    void submit(!scan && flagForReview ? "needs_review" : "confirmed")
  }

  if (wallets.isSuccess && options.length === 0) {
    return (
      <div className="py-8 text-center text-muted">
        Add a wallet first — then you can record money in and out of it.
      </div>
    )
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 pb-2">
      {warnings.length > 0 ? (
        <div className="space-y-1 rounded-xl bg-warn-soft px-3 py-2 text-sm text-warn">
          {warnings.map((w) => (
            <p key={w} className="flex gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              {w}
            </p>
          ))}
        </div>
      ) : null}

      {kind === "adjustment" ? (
        <p className="text-sm text-muted">
          Balance adjustment — a signed correction to one account.
        </p>
      ) : (
        <div className="flex rounded-xl bg-surface-2 p-1">
          {(["expense", "income", "transfer"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={cx(
                "h-9 flex-1 rounded-lg text-sm font-medium capitalize transition",
                kind === k ? "bg-surface text-ink shadow-sm" : "text-muted",
                flagged("kind") && kind === k && "ring-2 ring-warn",
              )}
            >
              {k === "transfer" && crossAsset ? "exchange" : k}
            </button>
          ))}
        </div>
      )}

      <AmountInput
        inputRef={amountRef}
        value={amount}
        onChange={setAmount}
        code={from?.assetCode ?? initial.currency ?? ""}
        flagged={flagged("amount") || error?.field === "amount"}
        sign={kind === "expense" ? "-" : kind === "income" ? "+" : ""}
        signedInput={kind === "adjustment"}
      />
      {error?.field === "amount" ? (
        <p className="-mt-2 text-center text-sm text-neg">{error.message}</p>
      ) : null}
      {hasLines && Math.abs(linesTotal - Number(amount || 0)) > 0.009 ? (
        <p className="-mt-2 text-center text-[13px] text-warn">
          Items, tax and charges add up to{" "}
          {money(linesTotal, from?.assetCode ?? "")}
        </p>
      ) : null}

      <AccountPicker
        label={
          kind === "income"
            ? "Into"
            : kind === "transfer"
              ? "From"
              : kind === "adjustment"
                ? "Account"
                : "Paid from"
        }
        options={options}
        value={accountId}
        onChange={setAccountId}
        flagged={flagged("accountId") || error?.field === "accountId"}
        error={error?.field === "accountId" ? error.message : null}
      />

      {kind === "transfer" ? (
        <>
          <div className="-my-2 flex justify-center text-faint">
            <ArrowDown className="size-4" />
          </div>
          <AccountPicker
            label="To"
            options={options.filter((o) => o.id !== accountId)}
            value={toAccountId}
            onChange={setToAccountId}
            flagged={flagged("toAccountId") || error?.field === "toAccountId"}
            error={error?.field === "toAccountId" ? error.message : null}
          />
          {crossAsset ? (
            <Field
              label={`Received (${to?.assetCode})`}
              error={error?.field === "toAmount" ? error.message : null}
            >
              <Input
                inputMode="decimal"
                value={toAmount}
                onChange={(e) => setToAmount(e.target.value)}
                placeholder="0"
                className="num"
              />
            </Field>
          ) : null}
        </>
      ) : null}

      {kind === "expense" || kind === "income" ? (
        <>
          <Field
            label={kind === "income" ? "From" : "Where / who"}
            flagged={flagged("counterparty")}
            hint={
              filedUnder ? (
                <>
                  Filed under <span className="text-muted">{filedUnder}</span>
                </>
              ) : undefined
            }
          >
            <Input
              value={counterparty}
              onChange={(e) => setCounterparty(e.target.value)}
              placeholder={
                kind === "income"
                  ? "Employer, client, friend…"
                  : "Merchant or person"
              }
              flagged={flagged("counterparty")}
              autoComplete="off"
            />
          </Field>
          {scan || more || platform ? (
            <Field
              label="Via"
              hint="Marketplace or app, when you bought from a seller on it"
            >
              <Input
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                placeholder="Tokopedia, Shopee, GoFood…"
                list="tx-platforms"
                autoComplete="off"
              />
              <datalist id="tx-platforms">
                {(platforms.data ?? []).map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </Field>
          ) : null}
          <div>
            <span className="mb-1 flex items-center gap-1.5 text-[13px] font-medium text-muted">
              Category
              {flagged("categoryId") ? (
                <span className="rounded bg-warn-soft px-1.5 py-px text-[11px] font-semibold text-warn">
                  check
                </span>
              ) : null}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {shownCats.map((c) => (
                <Chip
                  key={c.id}
                  active={categoryId === c.id}
                  onClick={() => {
                    setCategoryId(categoryId === c.id ? "" : c.id)
                    setAllCats(false)
                  }}
                >
                  <span>{c.icon}</span>
                  {c.name}
                </Chip>
              ))}
              {rankedCats.length > shownCats.length || allCats ? (
                <Chip active={false} onClick={() => setAllCats(!allCats)}>
                  {allCats
                    ? "Less"
                    : `More (${rankedCats.length - shownCats.length})`}
                </Chip>
              ) : null}
            </div>
          </div>
        </>
      ) : (
        <Field label="Description">
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional"
          />
        </Field>
      )}

      <Field label="When" flagged={flagged("occurredAt")}>
        <Input
          type="datetime-local"
          value={when}
          onChange={(e) => setWhen(e.target.value)}
          flagged={flagged("occurredAt")}
        />
      </Field>

      {scan ? null : (
        <button
          type="button"
          onClick={() => setMore(!moreOpen)}
          className="flex items-center gap-1 text-sm font-medium text-muted hover:text-ink"
        >
          <ChevronDown
            className={cx("size-4 transition", more && "rotate-180")}
          />
          {more ? "Less" : "Via, items, tax, fee, note, tags"}
        </button>
      )}

      {more ? (
        <div className="space-y-4">
          {kind === "expense" || kind === "income" ? (
            <>
              <LineItems
                items={items}
                onChange={editItems}
                code={from?.assetCode ?? ""}
              />
              <div>
                <span className="mb-1 block text-[13px] font-medium text-muted">
                  Included in the total
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {BREAKDOWN.map(([k, label]) => (
                    <Field
                      key={k}
                      label={
                        k === "discount"
                          ? "Discount (−)"
                          : k === "shipping"
                            ? "Shipping & fees"
                            : label
                      }
                      hint={
                        k === "discount"
                          ? "Vouchers, promos, cashback"
                          : k === "shipping"
                            ? "Delivery, insurance, app fees"
                            : undefined
                      }
                      // The odd one out spans the row.
                      className={k === "discount" ? "col-span-2" : undefined}
                    >
                      <Input
                        inputMode="decimal"
                        value={breakdown[k]}
                        onChange={(e) =>
                          editBreakdown({ ...breakdown, [k]: e.target.value })
                        }
                        placeholder="0"
                        className="num"
                      />
                    </Field>
                  ))}
                </div>
              </div>
            </>
          ) : null}
          {kind !== "adjustment" ? (
            <Field
              label={`Fee${from ? ` (${from.assetCode})` : ""}`}
              hint="Charged on top, from the same wallet"
            >
              <Input
                inputMode="decimal"
                value={fee}
                onChange={(e) => setFee(e.target.value)}
                placeholder="0"
                className="num"
              />
            </Field>
          ) : null}
          <Field label="Note">
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
            />
          </Field>
          <Field label="Tags" hint="Space-separated, e.g. trip-bali work">
            <Input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              autoComplete="off"
            />
          </Field>
        </div>
      ) : null}

      {!scan ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={flagForReview}
            onChange={(e) => setFlagForReview(e.target.checked)}
            className="size-4 accent-warn"
          />
          Needs review
        </label>
      ) : null}
      {flagForReview || scan ? (
        <Field label="Review note">
          <Input
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            placeholder="What to check later (optional)"
          />
        </Field>
      ) : null}

      {error &&
      !["amount", "accountId", "toAccountId", "toAmount"].includes(
        error.field ?? "",
      ) ? (
        <p className="rounded-xl bg-neg/10 px-3 py-2 text-sm text-neg">
          {error.message}
        </p>
      ) : null}

      <div className="sticky bottom-0 -mx-5 flex gap-2 bg-bg px-5 pt-2 pb-1">
        {scan ? (
          <>
            <Button
              variant="warn"
              className="flex-1"
              loading={save.isPending}
              onClick={() => void submit("needs_review")}
            >
              {saveLabel} &amp; flag
            </Button>
            <Button
              type="submit"
              variant="primary"
              className="flex-[1.4]"
              loading={save.isPending}
            >
              {saveLabel}
            </Button>
          </>
        ) : (
          <Button
            type="submit"
            variant="primary"
            className="flex-1"
            size="lg"
            loading={save.isPending}
          >
            {transactionId ? "Save changes" : "Save"}
          </Button>
        )}
      </div>
      {scan && onDiscard ? (
        <button
          type="button"
          onClick={onDiscard}
          className="mx-auto block text-sm text-muted hover:text-neg"
        >
          {discardLabel}
        </button>
      ) : null}
    </form>
  )
}

function AmountInput({
  value,
  onChange,
  code,
  flagged,
  sign,
  signedInput,
  inputRef,
}: {
  value: string
  onChange: (v: string) => void
  code: string
  flagged?: boolean
  sign: string
  signedInput?: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
}) {
  return (
    <div
      className={cx(
        "flex items-baseline justify-center gap-2 rounded-2xl px-4 py-3",
        flagged ? "bg-warn-soft ring-2 ring-warn" : "bg-surface",
      )}
    >
      {sign ? (
        <span className="text-3xl font-semibold text-faint">{sign}</span>
      ) : null}
      <input
        ref={inputRef}
        inputMode="decimal"
        aria-label="Amount"
        value={value}
        onChange={(e) =>
          onChange(
            signedInput
              ? e.target.value.replace(/[^\d.,-]/g, "")
              : e.target.value.replace(/[^\d.,]/g, ""),
          )
        }
        onBlur={() => onChange(normalizeAmount(value))}
        placeholder="0"
        className="num w-full min-w-0 bg-transparent text-center text-4xl font-semibold outline-none placeholder:text-faint"
        style={{ maxWidth: `${Math.max(3, value.length + 1)}ch` }}
      />
      <span className="text-lg font-medium text-muted">{code}</span>
    </div>
  )
}

/** "35.000" (thousands dots) -> "35000", "12,50" -> "12.50", "1,234.5" -> "1234.5". */
export function normalizeAmount(v: string): string {
  const s = v.trim()
  if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) return s.replace(/\./g, "")
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return s.replace(/,/g, "")
  if (/^-?\d+,\d+$/.test(s)) return s.replace(",", ".")
  return s
}

/** "28,43" -> "28.43". Quantities have no thousands, so a comma is decimal. */
function normalizeQuantity(v: string | null): string | null {
  const s = v?.trim() ?? ""
  if (!s) return null
  return /^\d+,\d+$/.test(s) ? s.replace(",", ".") : s
}

function AccountPicker({
  label,
  options,
  value,
  onChange,
  flagged,
  error,
}: {
  label: string
  options: AccountOption[]
  value: string
  onChange: (id: string) => void
  flagged?: boolean
  error?: string | null
}) {
  return (
    <div>
      <span className="mb-1 flex items-center gap-1.5 text-[13px] font-medium text-muted">
        {label}
        {flagged ? (
          <span className="rounded bg-warn-soft px-1.5 py-px text-[11px] font-semibold text-warn">
            check
          </span>
        ) : null}
      </span>
      <div className="scrollbar-none -mx-5 flex gap-1.5 overflow-x-auto px-5 pb-1">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            onClick={() => onChange(o.id)}
            aria-pressed={o.id === value}
            className={cx(
              "flex shrink-0 flex-col items-start rounded-xl border px-3 py-2 text-left transition",
              o.id === value
                ? "border-accent bg-accent-soft"
                : flagged && !value
                  ? "border-warn bg-surface"
                  : "border-line bg-surface hover:bg-surface-2",
            )}
          >
            <span
              className={cx(
                "text-sm font-medium",
                o.id === value && "text-accent",
              )}
            >
              {o.label}
            </span>
            <span className="num text-[12px] text-muted">
              {money(o.balance, o.assetCode, { compact: true })}
            </span>
          </button>
        ))}
      </div>
      {error ? <p className="mt-1 text-[13px] text-neg">{error}</p> : null}
    </div>
  )
}

/** A receipt line; kind defaults to "item". */
export interface Line {
  kind?: LineKind
  name: string
  quantity: string | null
  amount: string
}

type BreakdownKind = Exclude<LineKind, "item">
type Breakdown = Record<BreakdownKind, string>

/** Breakdown fields (all included in the total; discount subtracts). */
const BREAKDOWN: Array<[BreakdownKind, string]> = [
  ["tax", "Tax"],
  ["service", "Service charge"],
  ["shipping", "Shipping & fees"],
  ["tip", "Tip"],
  ["discount", "Discount"],
]

function breakdownFrom(lines: Line[]): Breakdown {
  const out: Breakdown = {
    tax: "",
    service: "",
    shipping: "",
    tip: "",
    discount: "",
  }
  for (const l of lines) {
    if (l.kind && l.kind !== "item") {
      out[l.kind] = String(Number(out[l.kind] || 0) + Number(l.amount || 0))
    }
  }
  return out
}

function LineItems({
  items,
  onChange,
  code,
}: {
  items: Line[]
  onChange: (items: Line[]) => void
  code: string
}) {
  const update = (i: number, patch: Partial<Line>) =>
    onChange(items.map((it, idx) => (idx === i ? { ...it, ...patch } : it)))
  return (
    <div>
      <span className="mb-1 block text-[13px] font-medium text-muted">
        Items{code ? ` (${code})` : ""}
      </span>
      <div className="space-y-1.5">
        {items.map((item, i) => (
          <div key={i} className="flex gap-1.5">
            <Input
              value={item.quantity ?? ""}
              onChange={(e) => update(i, { quantity: e.target.value || null })}
              placeholder="1"
              inputMode="decimal"
              className="w-16 px-1.5 text-center"
              aria-label="Quantity"
            />
            <Input
              value={item.name}
              onChange={(e) => update(i, { name: e.target.value })}
              placeholder="Item"
              aria-label="Item"
            />
            <Input
              value={item.amount}
              onChange={(e) => update(i, { amount: e.target.value })}
              inputMode="decimal"
              className="num w-28 text-right"
              aria-label="Line total"
            />
            <button
              type="button"
              aria-label="Remove item"
              onClick={() => onChange(items.filter((_, idx) => idx !== i))}
              className="px-1 text-faint hover:text-neg"
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() =>
          onChange([...items, { name: "", quantity: null, amount: "" }])
        }
        className="mt-1.5 flex items-center gap-1 text-sm font-medium text-accent"
      >
        <Plus className="size-4" /> Add item
      </button>
    </div>
  )
}

/** Random id that also works over plain HTTP (crypto.randomUUID needs a secure context). */
function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}
