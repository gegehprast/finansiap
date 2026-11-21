import { Download, Search, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { useSearch } from "wouter"
import { MultiPick } from "@/components/MultiPick"
import { TxList } from "@/components/TxList"
import {
  Button,
  Card,
  Chip,
  Empty,
  IconButton,
  Spinner,
  useToast,
} from "@/components/ui"
import { authFetch, errorMessage } from "@/lib/api"
import {
  type TxFilter,
  useCategories,
  useTransactions,
  useWallets,
} from "@/lib/queries"

type KindChip = "expense" | "income" | "transfer"
const KIND_CHIPS: Array<[KindChip, string]> = [
  ["expense", "Expenses"],
  ["income", "Income"],
  ["transfer", "Transfers"],
]

export function ActivityPage() {
  const search = useSearch()
  const params = new URLSearchParams(search)
  const [review, setReview] = useState(params.get("status") === "needs_review")
  const [kinds, setKinds] = useState<KindChip[]>([])
  const [q, setQ] = useState("")
  const [debouncedQ, setDebouncedQ] = useState("")
  const [walletIds, setWalletIds] = useState<string[]>(() => {
    const w = params.get("wallet")
    return w ? [w] : []
  })
  const [categoryIds, setCategoryIds] = useState<string[]>(() => {
    const c = params.get("category")
    return c ? [c] : []
  })
  const wallets = useWallets()
  const categories = useCategories()
  const toast = useToast()

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])

  const filter = useMemo<TxFilter>(() => {
    const f: TxFilter = {}
    if (debouncedQ) f.q = debouncedQ
    if (walletIds.length) f.walletIds = walletIds.join(",")
    if (categoryIds.length) f.categoryIds = categoryIds.join(",")
    if (kinds.length)
      // A cross-currency transfer is stored as an exchange.
      f.kinds = kinds
        .flatMap((k) => (k === "transfer" ? ["transfer", "exchange"] : [k]))
        .join(",")
    if (review) f.status = "needs_review"
    return f
  }, [debouncedQ, walletIds, categoryIds, kinds, review])
  const anyFilter =
    review || kinds.length > 0 || walletIds.length > 0 || categoryIds.length > 0
  const toggleKind = (k: KindChip) =>
    setKinds(kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k])

  const list = useTransactions(filter)
  const items = list.data?.pages.flatMap((p) => p.items) ?? []

  const exportCsv = async () => {
    try {
      const qs = new URLSearchParams(
        Object.entries(filter).filter(([, v]) => v) as Array<[string, string]>,
      )
      const res = await authFetch(`/api/export/transactions.csv?${qs}`)
      if (!res.ok) throw new Error("Export failed")
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement("a")
      a.href = url
      a.download = `finansiap-${new Date().toISOString().slice(0, 10)}.csv`
      a.click()
      URL.revokeObjectURL(url)
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 pt-2">
        <h1 className="flex-1 text-2xl font-semibold">Activity</h1>
        <IconButton label="Export CSV" onClick={() => void exportCsv()}>
          <Download className="size-5" />
        </IconButton>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search merchants, notes, items…"
          aria-label="Search"
          className="h-11 w-full rounded-xl border border-line bg-surface pr-10 pl-9 outline-none focus:border-accent"
        />
        {q ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setQ("")}
            className="absolute top-1/2 right-3 -translate-y-1/2 text-faint"
          >
            <X className="size-4" />
          </button>
        ) : null}
      </div>

      <div className="scrollbar-none -mx-4 flex gap-1.5 overflow-x-auto px-4">
        <Chip
          active={!review && kinds.length === 0}
          onClick={() => {
            setReview(false)
            setKinds([])
          }}
        >
          All
        </Chip>
        <Chip active={review} onClick={() => setReview(!review)}>
          To review
        </Chip>
        {KIND_CHIPS.map(([value, label]) => (
          <Chip
            key={value}
            active={kinds.includes(value)}
            onClick={() => toggleKind(value)}
          >
            {label}
          </Chip>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <MultiPick
          title="Wallets"
          allLabel="All wallets"
          noun="wallets"
          value={walletIds}
          onChange={setWalletIds}
          options={(wallets.data ?? []).map((w) => ({
            value: w.id,
            label: w.name,
          }))}
        />
        <MultiPick
          title="Categories"
          allLabel="All categories"
          noun="categories"
          value={categoryIds}
          onChange={setCategoryIds}
          options={[
            ...(categories.data ?? [])
              .filter((c) => !c.archived)
              .map((c) => ({
                value: c.id,
                label: c.name,
                icon: c.icon ?? undefined,
                group: c.kind === "income" ? "Income" : "Expense",
              })),
            { value: "none", label: "Uncategorised", group: "Other" },
          ]}
        />
      </div>
      {anyFilter ? (
        <button
          type="button"
          onClick={() => {
            setReview(false)
            setKinds([])
            setWalletIds([])
            setCategoryIds([])
          }}
          className="-mt-1 px-1 text-[13px] text-muted hover:text-ink"
        >
          Clear filters
        </button>
      ) : null}

      {list.isLoading ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : items.length === 0 ? (
        <Card>
          <Empty
            title={
              review && !debouncedQ && kinds.length === 0
                ? "Nothing to review 🎉"
                : "No transactions"
            }
          >
            {debouncedQ ? `Nothing matches "${debouncedQ}".` : null}
          </Empty>
        </Card>
      ) : (
        <>
          <TxList items={items} />
          {list.hasNextPage ? (
            <Button
              className="w-full"
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Load more
            </Button>
          ) : null}
        </>
      )}
    </div>
  )
}
