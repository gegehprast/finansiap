import { Download, Search, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { useSearch } from "wouter"
import { TxList } from "@/components/TxList"
import {
  Button,
  Card,
  Chip,
  Empty,
  IconButton,
  Select,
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

type Tab = "all" | "needs_review" | "expense" | "income" | "transfer"

export function ActivityPage() {
  const search = useSearch()
  const params = new URLSearchParams(search)
  const [tab, setTab] = useState<Tab>(
    params.get("status") === "needs_review" ? "needs_review" : "all",
  )
  const [q, setQ] = useState("")
  const [debouncedQ, setDebouncedQ] = useState("")
  const [walletId, setWalletId] = useState(params.get("wallet") ?? "")
  const [categoryId, setCategoryId] = useState(params.get("category") ?? "")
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
    if (walletId) f.walletId = walletId
    if (categoryId) f.categoryId = categoryId
    if (tab === "needs_review") f.status = "needs_review"
    else if (tab !== "all") f.kind = tab
    return f
  }, [debouncedQ, walletId, categoryId, tab])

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
        {(
          [
            ["all", "All"],
            ["needs_review", "To review"],
            ["expense", "Expenses"],
            ["income", "Income"],
            ["transfer", "Transfers"],
          ] as Array<[Tab, string]>
        ).map(([value, label]) => (
          <Chip
            key={value}
            active={tab === value}
            onClick={() => setTab(value)}
          >
            {label}
          </Chip>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Select
          value={walletId}
          onChange={(e) => setWalletId(e.target.value)}
          aria-label="Wallet filter"
          className="h-10 text-sm"
        >
          <option value="">All wallets</option>
          {wallets.data?.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </Select>
        <Select
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          aria-label="Category filter"
          className="h-10 text-sm"
        >
          <option value="">All categories</option>
          {categories.data
            ?.filter((c) => !c.archived)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.name}
              </option>
            ))}
        </Select>
      </div>

      {list.isLoading ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : items.length === 0 ? (
        <Card>
          <Empty
            title={
              tab === "needs_review"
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
