import { Check, ChevronDown, Search } from "lucide-react"
import { type ReactNode, useState } from "react"
import { Button, cx, Sheet } from "@/components/ui"

export interface PickOption {
  value: string
  label: string
  icon?: ReactNode
  /** Options with the same group are listed under one heading. */
  group?: string
}

/**
 * A filter button that opens a checklist. Nothing picked means "all".
 * Changes apply as you tick, so the list behind updates live.
 */
export function MultiPick({
  title,
  allLabel,
  noun,
  options,
  value,
  onChange,
}: {
  title: string
  /** Button text when nothing is picked ("All wallets"). */
  allLabel: string
  /** Plural used for "3 wallets". */
  noun: string
  options: PickOption[]
  value: string[]
  onChange: (value: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const picked = new Set(value)
  const first = options.find((o) => picked.has(o.value))
  const summary =
    value.length === 0
      ? allLabel
      : value.length === 1 && first
        ? first.label
        : `${value.length} ${noun}`

  const needle = q.trim().toLowerCase()
  const shown = options.filter(
    (o) => !needle || o.label.toLowerCase().includes(needle),
  )
  const groups = [...new Set(shown.map((o) => o.group ?? ""))]

  const toggle = (v: string) =>
    onChange(picked.has(v) ? value.filter((x) => x !== v) : [...value, v])

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${title}: ${summary}`}
        className={cx(
          "flex h-10 w-full min-w-0 items-center gap-2 rounded-xl border bg-surface px-3 text-left text-sm transition",
          value.length ? "border-accent text-ink" : "border-line text-ink",
        )}
      >
        {value.length === 1 && first?.icon ? (
          <span className="shrink-0">{first.icon}</span>
        ) : null}
        <span className="min-w-0 flex-1 truncate">{summary}</span>
        <ChevronDown className="size-4 shrink-0 text-faint" />
      </button>
      <Sheet
        open={open}
        onClose={() => {
          setOpen(false)
          setQ("")
        }}
        title={title}
        footer={
          <div className="flex gap-2 pb-2">
            <Button
              variant="secondary"
              className="flex-1"
              disabled={value.length === 0}
              onClick={() => onChange([])}
            >
              Clear
            </Button>
            <Button
              variant="primary"
              className="flex-[1.4]"
              onClick={() => {
                setOpen(false)
                setQ("")
              }}
            >
              Done
            </Button>
          </div>
        }
      >
        {options.length > 8 ? (
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search"
              aria-label="Search options"
              className="h-10 w-full rounded-xl border border-line bg-surface pr-3 pl-9 text-sm outline-none focus:border-accent"
            />
          </div>
        ) : null}
        {groups.map((g) => (
          <div key={g || "_"} className="mb-2">
            {g ? (
              <p className="px-1 pt-2 pb-1 text-[12px] font-medium tracking-wide text-faint uppercase">
                {g}
              </p>
            ) : null}
            <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
              {shown
                .filter((o) => (o.group ?? "") === g)
                .map((o) => {
                  const on = picked.has(o.value)
                  return (
                    <li key={o.value}>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        onClick={() => toggle(o.value)}
                        className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-surface-2"
                      >
                        <span
                          className={cx(
                            "flex size-5 shrink-0 items-center justify-center rounded-md border",
                            on
                              ? "border-accent bg-accent text-white dark:text-[#0b1a13]"
                              : "border-line",
                          )}
                        >
                          {on ? <Check className="size-3.5" /> : null}
                        </span>
                        {o.icon ? <span>{o.icon}</span> : null}
                        <span className="min-w-0 flex-1 truncate">
                          {o.label}
                        </span>
                      </button>
                    </li>
                  )
                })}
            </ul>
          </div>
        ))}
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">No matches</p>
        ) : null}
      </Sheet>
    </>
  )
}
