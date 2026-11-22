import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpToLine,
  Check,
  FileText,
  RotateCw,
  Scissors,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { useUi } from "@/components/app-state"
import { ReceiptImage } from "@/components/ReceiptImage"
import { initialFromDraft, TxForm } from "@/components/TxForm"
import { Button, cx, Select, Sheet, Spinner, useToast } from "@/components/ui"
import {
  authJson,
  type Draft,
  errorMessage,
  type Receipt,
  type TransactionInput,
} from "@/lib/api"
import { ScanCancelled } from "@/lib/crop"
import { dayLabel, money } from "@/lib/format"
import {
  accountOptions,
  categoriesFor,
  receiptAction,
  useCategories,
  useReceipt,
  useSaveTransactions,
  useWallets,
} from "@/lib/queries"
import { addScanPages, MAX_SCAN_PAGES } from "@/lib/scan"

/**
 * Review a scan. While the model is reading, shows progress (closing is fine —
 * the scan keeps going and the home screen lists it). When ready, shows the
 * right confirm UI for what was scanned.
 */
export function ScanSheet() {
  const ui = useUi()
  const receipt = useReceipt(ui.scanId)
  const toast = useToast()
  const [manual, setManual] = useState(false)

  useEffect(() => {
    if (!ui.scanId) setManual(false)
  }, [ui.scanId])

  const r = receipt.data
  const discard = async () => {
    if (!r) return
    await receiptAction(r.id, "discard")
    toast.show("Scan discarded")
    ui.closeScan()
  }

  const title = !r
    ? "Scan"
    : r.status === "ready"
      ? (DOC_TITLES[r.docType ?? "receipt"] ?? "Review")
      : r.status === "failed"
        ? "Couldn't read it"
        : r.status === "done"
          ? "Saved"
          : "Reading…"

  return (
    <Sheet open={!!ui.scanId} onClose={ui.closeScan} title={title} wide>
      {!r ? (
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      ) : (
        // Scroll-only review: the receipt first (or beside the form on wide
        // screens), then every field.
        <div className="space-y-4 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] sm:items-start sm:gap-5 sm:space-y-0">
          <div className="sm:sticky sm:top-0">
            <ScanHeader receipt={r} />
          </div>
          <div className="space-y-4">
            {manual ? (
              <TxForm
                initial={{ kind: "expense" }}
                receiptId={r.id}
                origin={originOf(r)}
                scan
                autoFocusAmount
                onSaved={() => ui.closeScan()}
                onDiscard={() => void discard()}
              />
            ) : r.status === "queued" || r.status === "processing" ? (
              <Pending
                receipt={r}
                onManual={() => setManual(true)}
                onClose={ui.closeScan}
              />
            ) : r.status === "failed" ? (
              <Failed
                receipt={r}
                onManual={() => setManual(true)}
                onDiscard={() => void discard()}
              />
            ) : r.status === "done" ? (
              <Done receipt={r} />
            ) : r.status === "discarded" ? (
              <p className="py-6 text-center text-muted">
                This scan was discarded.
              </p>
            ) : r.draft ? (
              <ReadyView
                receipt={r}
                draft={r.draft}
                onDone={ui.closeScan}
                onDiscard={() => void discard()}
              />
            ) : null}
          </div>
        </div>
      )}
    </Sheet>
  )
}

const DOC_TITLES: Record<string, string> = {
  receipt: "Confirm receipt",
  transfer: "Confirm transfer",
  balance: "Update balances",
  statement: "Review statement",
  unknown: "Confirm",
}

function originOf(r: Receipt): TransactionInput["origin"] {
  switch (r.source) {
    case "camera":
      return "camera"
    case "share":
      return "share"
    case "paste":
    case "text":
      return "paste"
    default:
      return "upload"
  }
}

function ScanHeader({ receipt }: { receipt: Receipt }) {
  if (receipt.pageCount === 0) {
    return receipt.textPreview ? (
      <div className="space-y-2">
        <div className="flex gap-3 rounded-xl bg-surface p-3">
          <FileText className="size-5 shrink-0 text-faint" />
          <p className="font-mono text-[12px] whitespace-pre-wrap text-muted">
            {receipt.textPreview}
          </p>
        </div>
        <div className="flex justify-end">
          <RereadButton receipt={receipt} />
        </div>
      </div>
    ) : null
  }
  // Indexes shift when a top part is added; the version busts the cache.
  const missing =
    receipt.status === "ready" ? (receipt.draft?.missingParts ?? []) : []
  return (
    <div className="space-y-2">
      <AddPart
        receipt={receipt}
        position="start"
        highlight={missing.includes("top")}
      />
      {Array.from({ length: receipt.pageCount }, (_, i) => (
        <ReceiptImage
          key={`${receipt.pageCount}:${i}`}
          receiptId={receipt.id}
          page={i}
          version={receipt.pageCount}
          full
          className="w-full"
        />
      ))}
      <AddPart
        receipt={receipt}
        position="end"
        highlight={missing.includes("bottom")}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <span className="text-[12px] text-faint">
          {receipt.durationMs
            ? `Read in ${(receipt.durationMs / 1000).toFixed(1)}s`
            : ""}
          {receipt.pageCount > 1 ? ` · ${receipt.pageCount} parts` : ""}
        </span>
        <RereadButton receipt={receipt} />
      </div>
    </div>
  )
}

type Part = "start" | "end"

/** File picker that adds photos above or below the scan's current parts. */
function useAddPart(receipt: Receipt) {
  const toast = useToast()
  const input = useRef<HTMLInputElement>(null)
  const where = useRef<Part>("end")
  const [busy, setBusy] = useState<Part | null>(null)
  const can =
    receipt.pageCount > 0 &&
    receipt.status !== "discarded" &&
    receipt.pageCount < MAX_SCAN_PAGES
  const element = (
    <input
      ref={input}
      type="file"
      accept="image/*"
      multiple
      hidden
      onChange={async (e) => {
        const files = Array.from(e.target.files ?? [])
        e.target.value = ""
        if (!files.length) return
        const position = where.current
        setBusy(position)
        try {
          await addScanPages(receipt, files, position)
          toast.show("Added. Reading all parts…")
        } catch (err) {
          if (!(err instanceof ScanCancelled))
            toast.show(errorMessage(err), { tone: "error" })
        } finally {
          setBusy(null)
        }
      }}
    />
  )
  const pick = (position: Part) => {
    where.current = position
    input.current?.click()
  }
  return { can, element, pick, busy }
}

/**
 * Long receipt that didn't fit in one photo: add the part above or below.
 * The whole scan is read again with every part, top to bottom (a saved one
 * becomes a draft to Replace, as with "Read again").
 */
function AddPart({
  receipt,
  position,
  highlight,
}: {
  receipt: Receipt
  position: Part
  highlight: boolean
}) {
  const add = useAddPart(receipt)
  if (!add.can) return null
  const top = position === "start"
  return (
    <>
      {add.element}
      <button
        type="button"
        disabled={!!add.busy}
        onClick={() => add.pick(position)}
        className={cx(
          "flex w-full items-center justify-center gap-2 rounded-xl border border-dashed px-3 py-2 text-[13px] transition disabled:opacity-60",
          highlight
            ? "border-warn bg-warn-soft text-warn"
            : "border-line text-muted hover:border-accent hover:text-ink",
        )}
      >
        {add.busy ? (
          <Spinner className="size-4" />
        ) : top ? (
          <ArrowUpToLine className="size-4" />
        ) : (
          <ArrowDownToLine className="size-4" />
        )}
        {highlight
          ? top
            ? "Top cut off · add the part above"
            : "Bottom cut off · add the part below"
          : top
            ? "Add the part above"
            : "Add the part below"}
      </button>
    </>
  )
}

/**
 * Says which end of the receipt isn't in the photo and what that means for
 * the draft, with the button to add it right there.
 */
function MissingParts({
  receipt,
  missing,
}: {
  receipt: Receipt
  missing: Array<"top" | "bottom">
}) {
  const add = useAddPart(receipt)
  if (missing.length === 0) return null
  const top = missing.includes("top")
  const bottom = missing.includes("bottom")
  return (
    <div className="space-y-2 rounded-xl bg-warn-soft px-3 py-2.5 text-sm text-warn">
      {add.element}
      <p className="flex gap-2">
        <Scissors className="mt-0.5 size-4 shrink-0" />
        <span>
          {top && bottom
            ? "The store name and the total aren't in the photo. "
            : top
              ? "The store name isn't in the photo. "
              : "The total isn't in the photo. "}
          {bottom ? "The amount is what the lines add up to for now. " : ""}
          {add.can
            ? "Add the missing part and it's all read again."
            : "Fill in the rest by hand."}
        </span>
      </p>
      {add.can ? (
        <div className="flex flex-wrap gap-2 pl-6">
          {top ? (
            <Button
              size="sm"
              variant="secondary"
              className="w-auto"
              loading={add.busy === "start"}
              onClick={() => add.pick("start")}
            >
              <ArrowUpToLine className="size-4" /> Add the top
            </Button>
          ) : null}
          {bottom ? (
            <Button
              size="sm"
              variant="secondary"
              className="w-auto"
              loading={add.busy === "end"}
              onClick={() => add.pick("end")}
            >
              <ArrowDownToLine className="size-4" /> Add the bottom
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** Run the model on the same pages again (after a bad read, or to test a prompt). */
function RereadButton({ receipt }: { receipt: Receipt }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  if (receipt.status === "queued" || receipt.status === "processing")
    return null
  return (
    <Button
      size="sm"
      variant="ghost"
      className="w-auto"
      loading={busy}
      onClick={async () => {
        setBusy(true)
        try {
          await receiptAction(receipt.id, "retry")
        } catch (e) {
          toast.show(errorMessage(e), { tone: "error" })
        } finally {
          setBusy(false)
        }
      }}
    >
      <RotateCw className="size-4" /> Read again
    </Button>
  )
}

function Pending({
  receipt,
  onManual,
  onClose,
}: {
  receipt: Receipt
  onManual: () => void
  onClose: () => void
}) {
  return (
    <div className="flex flex-col items-center gap-3 py-6 text-center">
      <Spinner className="size-8 text-accent" />
      <div>
        <p className="font-medium">
          {receipt.status === "queued"
            ? "Waiting for the model…"
            : "Reading the details…"}
        </p>
        <p className="mt-1 text-sm text-muted">
          Usually 10–20 seconds. You can close this — it keeps going.
          {receipt.pageCount > 0
            ? " Long receipt? Add the rest with Next part."
            : ""}
        </p>
      </div>
      <div className="flex gap-2">
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
        <Button variant="ghost" onClick={onManual}>
          Enter manually
        </Button>
      </div>
    </div>
  )
}

function Failed({
  receipt,
  onManual,
  onDiscard,
}: {
  receipt: Receipt
  onManual: () => void
  onDiscard: () => void
}) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="space-y-4 py-2 text-center">
      <p className="flex items-center justify-center gap-2 text-neg">
        <AlertTriangle className="size-4" />
        {receipt.error ?? "The model couldn't read this."}
      </p>
      <div className="flex justify-center gap-2">
        <Button
          variant="secondary"
          loading={busy}
          onClick={async () => {
            setBusy(true)
            await receiptAction(receipt.id, "retry").finally(() =>
              setBusy(false),
            )
          }}
        >
          <RotateCw className="size-4" /> Try again
        </Button>
        <Button variant="primary" onClick={onManual}>
          Enter manually
        </Button>
      </div>
      <button
        type="button"
        onClick={onDiscard}
        className="text-sm text-muted hover:text-neg"
      >
        Discard
      </button>
    </div>
  )
}

function Done({ receipt }: { receipt: Receipt }) {
  const ui = useUi()
  return (
    <div className="space-y-3 py-4 text-center">
      <p className="flex items-center justify-center gap-2 text-pos">
        <Check className="size-4" /> Saved from this scan
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {receipt.transactionIds.map((id, i) => (
          <Button
            key={id}
            size="sm"
            variant="secondary"
            onClick={() => ui.openDetail(id)}
          >
            Open transaction
            {receipt.transactionIds.length > 1 ? ` ${i + 1}` : ""}
          </Button>
        ))}
      </div>
    </div>
  )
}

function ReadyView({
  receipt,
  draft,
  onDone,
  onDiscard,
}: {
  receipt: Receipt
  draft: Draft
  onDone: () => void
  onDiscard: () => void
}) {
  if (draft.docType === "balance") {
    return (
      <BalanceReview
        receipt={receipt}
        draft={draft}
        onDone={onDone}
        onDiscard={onDiscard}
      />
    )
  }
  if (draft.docType === "statement") {
    return (
      <StatementReview
        receipt={receipt}
        draft={draft}
        onDone={onDone}
        onDiscard={onDiscard}
      />
    )
  }
  const tx = draft.transactions[0]
  // A re-read of a scan that was already saved: confirming updates that
  // transaction instead of adding a second one.
  const existing =
    receipt.transactionIds.length === 1 ? receipt.transactionIds[0] : undefined
  return (
    <>
      {existing ? (
        <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm text-muted">
          New reading of a scan you already saved. Nothing changes until you tap
          Replace; discarding keeps the saved transaction as it is.
        </p>
      ) : null}
      <MissingParts receipt={receipt} missing={draft.missingParts ?? []} />
      <TxForm
        key={`${receipt.id}:${receipt.updatedAt}`}
        initial={initialFromDraft(tx ?? {})}
        flags={tx?.flags}
        warnings={[...draft.warnings, ...(tx?.warnings ?? [])]}
        receiptId={receipt.id}
        transactionId={existing}
        origin={originOf(receipt)}
        scan
        onSaved={onDone}
        onDiscard={
          existing ? () => void keepSaved(receipt.id, onDone) : onDiscard
        }
        discardLabel={existing ? "Discard new reading (keep saved)" : undefined}
        saveLabel={existing ? "Replace" : undefined}
      />
    </>
  )
}

async function keepSaved(receiptId: string, onDone: () => void) {
  await receiptAction(receiptId, "done")
  onDone()
}

// ---------------------------------------------------------------------------
// Statement: many rows, pick which to import
// ---------------------------------------------------------------------------

function StatementReview({
  receipt,
  draft,
  onDone,
  onDiscard,
}: {
  receipt: Receipt
  draft: Draft
  onDone: () => void
  onDiscard: () => void
}) {
  const wallets = useWallets()
  const categories = useCategories()
  const saveMany = useSaveTransactions()
  const toast = useToast()
  const options = useMemo(
    () => accountOptions(wallets.data).filter((a) => a.canEdit),
    [wallets.data],
  )
  const [accountId, setAccountId] = useState(
    draft.transactions[0]?.accountId ?? "",
  )
  const [rows, setRows] = useState(() =>
    draft.transactions.map((t, i) => ({
      key: i,
      include: true,
      categoryId: t.categoryId ?? "",
      tx: t,
    })),
  )
  const code = options.find((o) => o.id === accountId)?.assetCode ?? ""
  const selected = rows.filter((r) => r.include)

  const save = async (status: "confirmed" | "needs_review") => {
    if (!accountId)
      return toast.show("Pick the wallet first", { tone: "error" })
    try {
      await saveMany.mutateAsync(
        selected.map((r) => ({
          kind: r.tx.kind,
          occurredAt: r.tx.occurredAt,
          accountId,
          amount: r.tx.amount ?? "0",
          counterparty: r.tx.counterparty,
          counterpartyRaw: r.tx.counterpartyRaw,
          counterpartyId: r.tx.counterpartyId,
          categoryId: r.categoryId || null,
          status: r.tx.flags.length > 0 ? "needs_review" : status,
          origin: originOf(receipt),
          receiptId: receipt.id,
        })),
      )
      toast.show(`Imported ${selected.length} transactions`)
      onDone()
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    }
  }

  return (
    <div className="space-y-3">
      {draft.warnings.map((w) => (
        <p
          key={w}
          className="rounded-xl bg-warn-soft px-3 py-2 text-sm text-warn"
        >
          {w}
        </p>
      ))}
      <Select
        value={accountId}
        onChange={(e) => setAccountId(e.target.value)}
        flagged={!accountId}
        aria-label="Wallet"
      >
        <option value="">Which wallet is this statement for?</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </Select>
      <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
        {rows.map((row) => {
          const cats = categoriesFor(categories.data, row.tx.kind)
          return (
            <li
              key={row.key}
              className={cx(
                "flex items-center gap-3 px-3 py-2",
                !row.include && "opacity-45",
              )}
            >
              <input
                type="checkbox"
                checked={row.include}
                aria-label="Include"
                onChange={(e) =>
                  setRows(
                    rows.map((r) =>
                      r.key === row.key
                        ? { ...r, include: e.target.checked }
                        : r,
                    ),
                  )
                }
                className="size-4 accent-accent"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {row.tx.counterparty ?? "—"}
                </p>
                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-muted">
                    {dayLabel(row.tx.occurredAt)}
                  </span>
                  <select
                    value={row.categoryId}
                    onChange={(e) =>
                      setRows(
                        rows.map((r) =>
                          r.key === row.key
                            ? { ...r, categoryId: e.target.value }
                            : r,
                        ),
                      )
                    }
                    className="max-w-36 truncate bg-transparent text-[12px] text-accent outline-none"
                    aria-label="Category"
                  >
                    <option value="">No category</option>
                    {cats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.icon} {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <span
                className={cx(
                  "num text-sm font-medium",
                  row.tx.kind === "income" && "text-pos",
                )}
              >
                {row.tx.kind === "income" ? "+" : "−"}
                {money(row.tx.amount ?? "0", code)}
              </span>
            </li>
          )
        })}
      </ul>
      <div className="flex gap-2">
        <Button
          variant="warn"
          className="flex-1"
          loading={saveMany.isPending}
          onClick={() => void save("needs_review")}
        >
          Import &amp; flag
        </Button>
        <Button
          variant="primary"
          className="flex-[1.4]"
          disabled={selected.length === 0}
          loading={saveMany.isPending}
          onClick={() => void save("confirmed")}
        >
          Import {selected.length}
        </Button>
      </div>
      <button
        type="button"
        onClick={onDiscard}
        className="mx-auto block text-sm text-muted hover:text-neg"
      >
        Discard scan
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Balance snapshot: reconcile a wallet
// ---------------------------------------------------------------------------

function BalanceReview({
  receipt,
  draft,
  onDone,
  onDiscard,
}: {
  receipt: Receipt
  draft: Draft
  onDone: () => void
  onDiscard: () => void
}) {
  const wallets = useWallets()
  const toast = useToast()
  const [walletId, setWalletId] = useState(draft.walletId ?? "")
  const [busy, setBusy] = useState(false)
  const wallet = wallets.data?.find((w) => w.id === walletId)
  const [rows, setRows] = useState(() =>
    draft.balances.map((b) => ({
      ...b,
      include: !!b.assetId && b.delta !== "0",
      value: b.scanned,
    })),
  )

  const ledgerFor = (code: string) =>
    wallet?.accounts.find((a) => a.assetCode === code)?.balance ?? "0"
  const apply = async (status: "confirmed" | "needs_review") => {
    if (!walletId) return toast.show("Pick the wallet first", { tone: "error" })
    const chosen = rows.filter((r) => r.include && r.assetId)
    if (chosen.length === 0) {
      await receiptAction(receipt.id, "done")
      onDone()
      return
    }
    setBusy(true)
    try {
      const res = await authJson<{ adjusted: number }>(
        `/api/receipts/${receipt.id}/apply-balances`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            walletId,
            status,
            rows: chosen.map((r) => ({
              assetCode: r.assetCode,
              balance: r.value,
            })),
          }),
        },
      )
      toast.show(
        res.adjusted
          ? `Updated ${res.adjusted} balance${res.adjusted > 1 ? "s" : ""}`
          : "Balances already matched",
      )
      onDone()
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      {draft.warnings.map((w) => (
        <p
          key={w}
          className="rounded-xl bg-warn-soft px-3 py-2 text-sm text-warn"
        >
          {w}
        </p>
      ))}
      <Select
        value={walletId}
        onChange={(e) => setWalletId(e.target.value)}
        flagged={!walletId}
        aria-label="Wallet"
      >
        <option value="">Which wallet is this?</option>
        {wallets.data
          ?.filter((w) => w.role !== "viewer")
          .map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
      </Select>
      <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
        {rows.map((row, i) => {
          const ledger = ledgerFor(row.assetCode)
          const delta = Number(row.value) - Number(ledger)
          return (
            <li
              key={row.assetCode}
              className={cx(
                "flex items-center gap-3 px-3 py-2.5",
                !row.include && "opacity-45",
              )}
            >
              <input
                type="checkbox"
                checked={row.include}
                disabled={!row.assetId}
                aria-label={`Apply ${row.assetCode}`}
                onChange={(e) =>
                  setRows(
                    rows.map((r, j) =>
                      j === i ? { ...r, include: e.target.checked } : r,
                    ),
                  )
                }
                className="size-4 accent-accent"
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{row.assetCode}</p>
                <p className="num text-[12px] text-muted">
                  {row.assetId
                    ? `now ${money(ledger, row.assetCode)}`
                    : "not tracked — add the asset in Settings"}
                </p>
              </div>
              <div className="text-right">
                <input
                  value={row.value}
                  inputMode="decimal"
                  aria-label={`${row.assetCode} balance`}
                  onChange={(e) =>
                    setRows(
                      rows.map((r, j) =>
                        j === i ? { ...r, value: e.target.value } : r,
                      ),
                    )
                  }
                  className="num w-32 rounded-lg border border-line bg-bg px-2 py-1 text-right text-sm outline-none focus:border-accent"
                />
                {row.assetId && Number.isFinite(delta) && delta !== 0 ? (
                  <p
                    className={cx(
                      "num text-[12px]",
                      delta > 0 ? "text-pos" : "text-neg",
                    )}
                  >
                    {delta > 0 ? "+" : ""}
                    {money(delta, row.assetCode)}
                  </p>
                ) : row.assetId ? (
                  <p className="text-[12px] text-pos">matches</p>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
      <p className="text-[13px] text-faint">
        Checked rows become balance adjustments so the wallet matches the
        screenshot. Nothing is read from the chain.
      </p>
      <div className="flex gap-2">
        <Button
          variant="warn"
          className="flex-1"
          loading={busy}
          onClick={() => void apply("needs_review")}
        >
          Apply &amp; flag
        </Button>
        <Button
          variant="primary"
          className="flex-[1.4]"
          loading={busy}
          onClick={() => void apply("confirmed")}
        >
          Apply
        </Button>
      </div>
      <button
        type="button"
        onClick={onDiscard}
        className="mx-auto block text-sm text-muted hover:text-neg"
      >
        Discard scan
      </button>
    </div>
  )
}
