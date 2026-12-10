import { Check, Repeat } from "lucide-react"
import { useState } from "react"
import { Button, Input, useToast } from "@/components/ui"
import { errorMessage, type Transaction } from "@/lib/api"
import { money } from "@/lib/format"
import { useConfirmAmount, useRecurringHistory } from "@/lib/queries"

/**
 * A varying recurring bill entered as an estimate: confirm it in one tap,
 * or type the real amount. Past payments are shown for reference.
 */
export function ConfirmAmount({
  tx,
  onDone,
}: {
  tx: Transaction
  onDone: () => void
}) {
  const leg = tx.legs.find((l) => !l.isFee)
  const history = useRecurringHistory(tx.recurringRuleId)
  const confirm = useConfirmAmount()
  const toast = useToast()
  const estimate = leg?.amount.replace(/^-/, "") ?? ""
  const [amount, setAmount] = useState(estimate)
  if (!leg) return null
  const past = (history.data?.payments ?? []).filter(
    (p) => p.transactionId !== tx.id,
  )

  const save = async () => {
    const value = amount.replace(/,/g, "").trim()
    try {
      await confirm.mutateAsync({ id: tx.id, amount: value })
      toast.show(`Confirmed ${money(value, leg.assetCode)}`)
      onDone()
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    }
  }

  return (
    <form
      className="space-y-2.5 rounded-2xl border border-warn/40 bg-warn-soft p-3"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <p className="flex items-center gap-2 text-sm font-medium text-warn">
        <Repeat className="size-4 shrink-0" />
        Estimated amount. What was the real bill?
      </p>
      <div className="flex gap-2">
        <Input
          aria-label="Real amount"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="num flex-1"
        />
        <Button
          type="submit"
          variant="primary"
          className="w-auto shrink-0"
          loading={confirm.isPending}
          disabled={!amount.trim()}
        >
          <Check className="size-4" /> Confirm
        </Button>
      </div>
      {past.length ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-muted">Before:</span>
          {past.slice(0, 4).map((p) => (
            <button
              key={p.transactionId}
              type="button"
              onClick={() => setAmount(p.amount)}
              className="num rounded-full border border-line bg-surface px-2 py-0.5 text-muted hover:text-ink"
            >
              {new Date(p.occurredAt).toLocaleDateString(undefined, {
                month: "short",
              })}{" "}
              {money(p.amount, leg.assetCode, { compact: true })}
            </button>
          ))}
        </div>
      ) : null}
    </form>
  )
}
