import { useQueryClient } from "@tanstack/react-query"
import { Repeat } from "lucide-react"
import { useState } from "react"
import { Button, Card, useToast } from "@/components/ui"
import { api, errorMessage, type RecurringSuggestion, unwrap } from "@/lib/api"
import { money } from "@/lib/format"
import { useRecurringSuggestions } from "@/lib/queries"

const EVERY = {
  weekly: "every week",
  monthly: "every month",
  yearly: "every year",
}

/**
 * Payments that repeat on a schedule but have no rule yet. "Add" makes the
 * rule starting at the next expected date (so nothing is created twice);
 * a bill whose amount varies is flagged for review each time.
 */
export function RecurringSuggestions() {
  const list = useRecurringSuggestions()
  if (!list.data?.length) return null
  return (
    <Card className="p-4">
      <h2 className="flex items-center gap-2 font-semibold">
        <Repeat className="size-4 text-accent" /> Looks recurring
      </h2>
      <p className="mt-0.5 text-[13px] text-muted">
        These repeat on a schedule. Add them and they're entered automatically.
      </p>
      <ul className="mt-3 divide-y divide-line">
        {list.data.map((s) => (
          <SuggestionRow key={s.key} s={s} />
        ))}
      </ul>
    </Card>
  )
}

function SuggestionRow({ s }: { s: RecurringSuggestion }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [busy, setBusy] = useState<"add" | "dismiss" | null>(null)
  const next = new Date(s.nextAt)

  const add = async () => {
    setBusy("add")
    try {
      unwrap(
        await api.POST("/api/recurring", {
          body: {
            name: s.name,
            interval: s.interval,
            startAt: s.nextAt,
            requireReview: s.variable,
            template: {
              kind: s.kind,
              accountId: s.accountId,
              amount: s.amount,
              counterparty: s.name,
              counterpartyId: s.counterpartyId,
              categoryId: s.categoryId,
            },
          },
        }),
      )
      toast.show(`${s.name} added; next on ${next.toLocaleDateString()}`)
      void qc.invalidateQueries({ queryKey: ["recurring"] })
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
      setBusy(null)
    }
  }
  const dismiss = async () => {
    setBusy("dismiss")
    try {
      unwrap(
        await api.POST("/api/recurring/suggestions/dismiss", {
          body: { key: s.key },
        }),
      )
      void qc.invalidateQueries({ queryKey: ["recurring", "suggestions"] })
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
      setBusy(null)
    }
  }

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-baseline justify-between gap-2">
        <p className="min-w-0 truncate font-medium">{s.name}</p>
        <p className="num shrink-0 text-sm">
          {s.variable ? "≈ " : ""}
          {s.kind === "income" ? "+" : "−"}
          {money(s.amount, s.assetCode)}
        </p>
      </div>
      <p className="text-[13px] text-muted">
        {EVERY[s.interval]} · {s.occurrences} times so far · next around{" "}
        {next.toLocaleDateString(undefined, { day: "numeric", month: "short" })}
        {s.variable ? " · amount varies, you'll confirm each one" : ""}
      </p>
      <div className="mt-2 flex gap-2">
        <Button
          size="sm"
          variant="primary"
          className="w-auto"
          loading={busy === "add"}
          disabled={!!busy}
          onClick={() => void add()}
        >
          Add as recurring
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="w-auto"
          loading={busy === "dismiss"}
          disabled={!!busy}
          onClick={() => void dismiss()}
        >
          Not recurring
        </Button>
      </div>
    </li>
  )
}
