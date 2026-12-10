import {
  Check,
  Copy,
  Flag,
  Pencil,
  RotateCcw,
  RotateCw,
  Trash2,
} from "lucide-react"
import { useState } from "react"
import { useUi } from "@/components/app-state"
import { ConfirmAmount } from "@/components/ConfirmAmount"
import { ReceiptImage } from "@/components/ReceiptImage"
import { Button, cx, Sheet, Spinner, useToast } from "@/components/ui"
import { errorMessage } from "@/lib/api"
import { dayLabel, money, timeLabel } from "@/lib/format"
import {
  receiptAction,
  useDeleteTransaction,
  useReceipt,
  useSetStatus,
  useTransaction,
} from "@/lib/queries"

export function TxDetailSheet() {
  const ui = useUi()
  const tx = useTransaction(ui.detailId)
  const del = useDeleteTransaction()
  const setStatus = useSetStatus()
  const toast = useToast()
  const t = tx.data
  const receipt = useReceipt(t?.receiptId ?? null)
  const [rereading, setRereading] = useState(false)

  // Re-read the attached scan. The new reading opens as a draft; this
  // transaction only changes if it's confirmed with Replace.
  const reread = async () => {
    if (!t?.receiptId) return
    setRereading(true)
    try {
      await receiptAction(t.receiptId, "retry")
      ui.closeDetail()
      ui.openScan(t.receiptId)
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    } finally {
      setRereading(false)
    }
  }

  const restore = async () => {
    if (!t) return
    try {
      await del.mutateAsync({ id: t.id, restore: true })
      ui.closeDetail()
      toast.show("Restored")
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    }
  }

  const remove = async () => {
    if (!t) return
    try {
      await del.mutateAsync({ id: t.id })
      ui.closeDetail()
      toast.show("Deleted", {
        action: {
          label: "Undo",
          run: () => del.mutate({ id: t.id, restore: true }),
        },
      })
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    }
  }

  const toggleReview = async () => {
    if (!t) return
    const next = t.status === "needs_review" ? "confirmed" : "needs_review"
    await setStatus.mutateAsync({ id: t.id, status: next })
    toast.show(
      next === "confirmed" ? "Marked as reviewed" : "Flagged for review",
    )
  }

  return (
    <Sheet
      open={!!ui.detailId}
      onClose={ui.closeDetail}
      title={
        t
          ? (t.counterparty?.name ??
            t.description ??
            t.category?.name ??
            "Transaction")
          : ""
      }
    >
      {!t ? (
        <div className="flex justify-center py-12">
          {tx.isError ? <p className="text-muted">Not found</p> : <Spinner />}
        </div>
      ) : (
        <div className="space-y-4">
          {t.status === "needs_review" &&
          t.recurringRuleId &&
          t.canEdit &&
          !t.deleted &&
          (t.kind === "expense" || t.kind === "income") ? (
            <ConfirmAmount key={t.id} tx={t} onDone={ui.closeDetail} />
          ) : t.status === "needs_review" ? (
            <div className="flex items-center gap-2 rounded-xl bg-warn-soft px-3 py-2 text-sm text-warn">
              <Flag className="size-4 shrink-0" />
              <span className="flex-1">{t.reviewNote ?? "Needs review"}</span>
              {t.canEdit ? (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={setStatus.isPending}
                  onClick={() => void toggleReview()}
                >
                  <Check className="size-4" /> Looks right
                </Button>
              ) : null}
            </div>
          ) : null}

          <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
            {t.legs.map((l) => (
              <li
                key={l.id}
                className="flex items-center justify-between px-3 py-2.5"
              >
                <span>
                  <span className="font-medium">{l.walletName}</span>
                  {l.isFee ? (
                    <span className="ml-2 text-[12px] text-muted">fee</span>
                  ) : null}
                </span>
                <span
                  className={cx(
                    "num font-semibold",
                    !l.amount.startsWith("-") && "text-pos",
                  )}
                >
                  {money(l.amount, l.assetCode, { signed: true })}
                </span>
              </li>
            ))}
          </ul>

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted">When</dt>
            <dd>
              {dayLabel(t.occurredAt)}, {timeLabel(t.occurredAt)}
            </dd>
            {t.category ? (
              <>
                <dt className="text-muted">Category</dt>
                <dd>
                  {t.category.icon} {t.category.name}
                </dd>
              </>
            ) : null}
            {t.counterparty &&
            t.counterparty.merchant.toLowerCase() !==
              t.counterparty.name.toLowerCase() ? (
              <>
                <dt className="text-muted">Merchant</dt>
                <dd>{t.counterparty.merchant}</dd>
              </>
            ) : null}
            {t.platform ? (
              <>
                <dt className="text-muted">Via</dt>
                <dd>{t.platform}</dd>
              </>
            ) : null}
            {t.description && t.counterparty ? (
              <>
                <dt className="text-muted">Description</dt>
                <dd>{t.description}</dd>
              </>
            ) : null}
            {t.note ? (
              <>
                <dt className="text-muted">Note</dt>
                <dd className="whitespace-pre-wrap">{t.note}</dd>
              </>
            ) : null}
            {t.tags.length ? (
              <>
                <dt className="text-muted">Tags</dt>
                <dd>{t.tags.map((x) => `#${x}`).join(" ")}</dd>
              </>
            ) : null}
            <dt className="text-muted">Added</dt>
            <dd className="text-muted">
              {t.origin === "manual" ? "manually" : `via ${t.origin}`}
              {t.createdBy.name ? ` by ${t.createdBy.name}` : ""}
            </dd>
          </dl>

          {t.lineItems.length ? (
            <ul className="divide-y divide-line rounded-2xl border border-line bg-surface text-sm">
              {t.lineItems.map((i) => (
                <li
                  key={i.id}
                  className={cx(
                    "flex justify-between gap-3 px-3 py-2",
                    i.kind !== "item" && "text-muted",
                  )}
                >
                  <span className="min-w-0 truncate">
                    {i.quantity && i.quantity !== "1" ? (
                      <span className="text-muted">{i.quantity}× </span>
                    ) : null}
                    {i.name}
                  </span>
                  <span className="num shrink-0">
                    {i.kind === "discount" ? "−" : ""}
                    {money(i.amount, t.legs[0]?.assetCode ?? "")}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}

          {t.receiptId && (receipt.data?.pageCount ?? 0) > 0 ? (
            <div className="space-y-2">
              {Array.from({ length: receipt.data?.pageCount ?? 0 }, (_, i) => (
                <ReceiptImage
                  key={i}
                  receiptId={t.receiptId as string}
                  page={i}
                  full
                />
              ))}
            </div>
          ) : null}
          {t.receiptId && t.canEdit && !t.deleted && receipt.data ? (
            <Button
              variant="ghost"
              size="sm"
              loading={rereading}
              onClick={() => void reread()}
            >
              <RotateCw className="size-4" /> Read the receipt again
            </Button>
          ) : null}

          {t.deleted ? (
            <div className="space-y-2 pt-1">
              <p className="text-center text-sm text-muted">
                Deleted. It isn't counted in balances or reports.
              </p>
              {t.canEdit ? (
                <Button
                  variant="primary"
                  className="w-full"
                  loading={del.isPending}
                  onClick={() => void restore()}
                >
                  <RotateCcw className="size-4" /> Restore
                </Button>
              ) : null}
            </div>
          ) : t.canEdit ? (
            <div className="grid grid-cols-4 gap-2 pt-1">
              <Button
                variant="secondary"
                onClick={() => ui.openEditor({ mode: "edit", transaction: t })}
              >
                <Pencil className="size-4" />
                <span className="sr-only sm:not-sr-only">Edit</span>
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  ui.openEditor({ mode: "duplicate", transaction: t })
                }
              >
                <Copy className="size-4" />
                <span className="sr-only sm:not-sr-only">Copy</span>
              </Button>
              <Button
                variant="secondary"
                loading={setStatus.isPending}
                onClick={() => void toggleReview()}
              >
                <Flag className="size-4" />
                <span className="sr-only sm:not-sr-only">
                  {t.status === "needs_review" ? "Unflag" : "Flag"}
                </span>
              </Button>
              <Button
                variant="danger"
                className="bg-surface-2"
                loading={del.isPending}
                onClick={() => void remove()}
              >
                <Trash2 className="size-4" />
                <span className="sr-only sm:not-sr-only">Delete</span>
              </Button>
            </div>
          ) : (
            <p className="text-center text-sm text-muted">
              Read-only — shared with you as a viewer.
            </p>
          )}
        </div>
      )}
    </Sheet>
  )
}
