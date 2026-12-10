import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useToast } from "@/components/ui"
import {
  api,
  authJson,
  type Category,
  getToken,
  type NetWorthRange,
  type Receipt,
  type TransactionInput,
  type TxKind,
  unwrap,
  type Wallet,
} from "@/lib/api"
import { formatMoney, monthRange, timeZone } from "@/lib/format"

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: async () => unwrap(await api.GET("/auth/me")),
    enabled: !!getToken(),
    staleTime: 60_000,
  })
}

export function useUpdateMe() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: {
      name?: string | null
      displayCurrency?: string
    }) => unwrap(await api.PATCH("/auth/me", { body })),
    onSuccess: (user) => {
      qc.setQueryData(["me"], user)
      void qc.invalidateQueries({ queryKey: ["summary"] })
      void qc.invalidateQueries({ queryKey: ["reports"] })
      void qc.invalidateQueries({ queryKey: ["budgets"] })
    },
  })
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export function useWallets(options: { archived?: boolean } = {}) {
  return useQuery({
    queryKey: ["wallets", options.archived ?? false],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/wallets", {
          params: {
            query: { archived: options.archived ? "true" : undefined },
          },
        }),
      ),
    staleTime: 15_000,
  })
}

export function useWallet(id: string | undefined) {
  return useQuery({
    queryKey: ["wallet", id],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/wallets/{id}", {
          params: { path: { id: id as string } },
        }),
      ),
    enabled: !!id,
  })
}

export function useAssets() {
  return useQuery({
    queryKey: ["assets"],
    queryFn: async () => unwrap(await api.GET("/api/assets")),
    staleTime: 5 * 60_000,
  })
}

export function usePlatforms() {
  return useQuery({
    queryKey: ["platforms"],
    queryFn: async () => unwrap(await api.GET("/api/platforms")),
    staleTime: 5 * 60_000,
  })
}

export function useCategories() {
  return useQuery({
    queryKey: ["categories"],
    queryFn: async () => unwrap(await api.GET("/api/categories")),
    staleTime: 5 * 60_000,
  })
}

/**
 * Convert USD values to the user's display currency using the latest asset
 * price (falls back to USD when the rate is unknown).
 */
export function useDisplayCurrency() {
  const me = useMe()
  const assets = useAssets()
  const code = me.data?.displayCurrency ?? "USD"
  const rate =
    code === "USD"
      ? 1
      : (assets.data?.find((a) => a.code === code)?.usdPrice ?? null)
  const effectiveCode = rate ? code : "USD"
  return {
    code: effectiveCode,
    fromUsd: (usd: number) => (rate ? usd / rate : usd),
    format: (usd: number, options: { compact?: boolean } = {}) =>
      formatMoney(rate ? usd / rate : usd, effectiveCode, options),
  }
}

/** Flat list of every account the user can write to, labelled for pickers. */
export interface AccountOption {
  id: string
  walletId: string
  walletName: string
  walletType: Wallet["type"]
  assetCode: string
  decimals: number
  balance: string
  label: string
  canEdit: boolean
}

export function accountOptions(wallets: Wallet[] | undefined): AccountOption[] {
  if (!wallets) return []
  const out: AccountOption[] = []
  for (const w of wallets) {
    const visible = w.accounts.filter((a) => !a.archived)
    for (const a of visible) {
      out.push({
        id: a.id,
        walletId: w.id,
        walletName: w.name,
        walletType: w.type,
        assetCode: a.assetCode,
        decimals: a.decimals,
        balance: a.balance,
        label: visible.length > 1 ? `${w.name} · ${a.assetCode}` : w.name,
        canEdit: w.role !== "viewer",
      })
    }
  }
  return out
}

export function categoriesFor(
  categories: Category[] | undefined,
  kind: TxKind,
): Category[] {
  if (!categories) return []
  if (kind !== "expense" && kind !== "income") return []
  return categories.filter((c) => c.kind === kind && !c.archived)
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

export interface TxFilter {
  walletId?: string
  /** Comma-separated lists (multi-select filters). */
  walletIds?: string
  categoryIds?: string
  kinds?: string
  accountId?: string
  categoryId?: string
  counterpartyId?: string
  kind?: TxKind
  status?: "confirmed" | "needs_review"
  q?: string
  tag?: string
  deleted?: "true"
  from?: string
  to?: string
}

export function useTransactions(
  filter: TxFilter,
  options: { limit?: number; enabled?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: ["transactions", filter, options.limit ?? 50],
    queryFn: async ({ pageParam }) =>
      unwrap(
        await api.GET("/api/transactions", {
          params: {
            query: {
              ...filter,
              limit: options.limit ?? 50,
              cursor: pageParam ?? undefined,
            },
          },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  })
}

export function useTransaction(id: string | null) {
  return useQuery({
    queryKey: ["transaction", id],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/transactions/{id}", {
          params: { path: { id: id as string } },
        }),
      ),
    enabled: !!id,
  })
}

function invalidateMoney(qc: ReturnType<typeof useQueryClient>) {
  for (const key of [
    "transactions",
    "transaction",
    "wallets",
    "wallet",
    "summary",
    "reports",
    "budgets",
    "receipts",
  ]) {
    void qc.invalidateQueries({ queryKey: [key] })
  }
  void qc.invalidateQueries({ queryKey: ["recurring", "suggestions"] })
}

export function useSaveTransaction() {
  const qc = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: async ({
      id,
      input,
      idempotencyKey,
    }: {
      id?: string
      input: TransactionInput
      idempotencyKey?: string
    }) => {
      if (id) {
        return unwrap(
          await api.PUT("/api/transactions/{id}", {
            params: { path: { id } },
            body: input,
          }),
        )
      }
      return unwrap(
        await api.POST("/api/transactions", {
          body: input,
          headers: idempotencyKey
            ? { "idempotency-key": idempotencyKey }
            : undefined,
        }),
      )
    },
    onSuccess: (saved, { id, input }) => {
      invalidateMoney(qc)
      // A new payment that took over a varying bill's pending estimate.
      if (!id && saved.recurringRuleId) {
        void qc.invalidateQueries({ queryKey: ["recurring"] })
        toast.show("Replaced this bill's estimate with the real amount")
      } else void budgetNudge(qc, toast, input)
    },
  })
}

export function useSaveTransactions() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (items: TransactionInput[]) =>
      unwrap(await api.POST("/api/transactions/batch", { body: { items } })),
    onSuccess: () => invalidateMoney(qc),
  })
}

export function useDeleteTransaction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, restore }: { id: string; restore?: boolean }) =>
      restore
        ? unwrap(
            await api.POST("/api/transactions/{id}/restore", {
              params: { path: { id } },
            }),
          )
        : unwrap(
            await api.DELETE("/api/transactions/{id}", {
              params: { path: { id } },
            }),
          ),
    onSuccess: () => invalidateMoney(qc),
  })
}

/** Confirm a varying bill's estimate with the real amount. */
export function useConfirmAmount() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, amount }: { id: string; amount: string }) =>
      unwrap(
        await api.POST("/api/transactions/{id}/confirm-amount", {
          params: { path: { id } },
          body: { amount },
        }),
      ),
    onSuccess: () => {
      invalidateMoney(qc)
      void qc.invalidateQueries({ queryKey: ["recurring"] })
    },
  })
}

/** A recurring rule's past payments and current estimate. */
export function useRecurringHistory(ruleId: string | null) {
  return useQuery({
    queryKey: ["recurring", "history", ruleId],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/recurring/{id}/history", {
          params: { path: { id: ruleId as string } },
        }),
      ),
    enabled: !!ruleId,
    retry: false,
  })
}

export function useSetStatus() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      id,
      status,
      reviewNote,
    }: {
      id: string
      status: "confirmed" | "needs_review"
      reviewNote?: string | null
    }) =>
      unwrap(
        await api.PATCH("/api/transactions/{id}/status", {
          params: { path: { id } },
          body: { status, reviewNote },
        }),
      ),
    onSuccess: () => invalidateMoney(qc),
  })
}

// ---------------------------------------------------------------------------
// Summary & reports
// ---------------------------------------------------------------------------

export function useSummary(month: Date) {
  const range = monthRange(month)
  return useQuery({
    queryKey: ["summary", range.from],
    queryFn: async () =>
      unwrap(await api.GET("/api/summary", { params: { query: range } })),
    placeholderData: keepPreviousData,
  })
}

export function useCategoryReport(month: Date, walletId?: string) {
  const range = monthRange(month)
  return useQuery({
    queryKey: ["reports", "categories", range.from, walletId],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/reports/categories", {
          params: { query: { ...range, walletId } },
        }),
      ),
    placeholderData: keepPreviousData,
  })
}

export function useTrend(months = 6) {
  return useQuery({
    queryKey: ["reports", "trend", months],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/reports/trend", {
          params: { query: { months, tz: timeZone } },
        }),
      ),
  })
}

export function useNetWorth(range: NetWorthRange) {
  return useQuery({
    queryKey: ["reports", "net-worth", range],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/reports/net-worth", {
          params: { query: { range, tz: timeZone } },
        }),
      ),
    placeholderData: keepPreviousData,
  })
}

function budgetsQuery(month: Date) {
  const range = monthRange(month)
  return {
    queryKey: ["budgets", range.from],
    queryFn: async () =>
      unwrap(await api.GET("/api/budgets", { params: { query: range } })),
  }
}

export function useBudgets(month: Date) {
  return useQuery({ ...budgetsQuery(month), placeholderData: keepPreviousData })
}

/**
 * After an expense this month is saved: say so when its category's budget
 * is now over, or close to / on pace for going over.
 */
async function budgetNudge(
  qc: ReturnType<typeof useQueryClient>,
  toast: ReturnType<typeof useToast>,
  input: TransactionInput,
): Promise<void> {
  if (input.kind !== "expense" || !input.categoryId) return
  const now = new Date()
  const when = input.occurredAt ? new Date(input.occurredAt) : now
  const { from, to } = monthRange(now)
  if (when < new Date(from) || when >= new Date(to)) return
  try {
    const list = await qc.fetchQuery({ ...budgetsQuery(now), staleTime: 0 })
    const b = list.find((x) => x.categoryId === input.categoryId)
    if (!b || b.status === "ok") return
    const name = `${b.categoryIcon ?? ""} ${b.categoryName}`.trim()
    const opts = { compact: true }
    toast.show(
      b.status === "over"
        ? `${name} is over budget by ${formatMoney(b.spent - b.available, b.currency, opts)}`
        : b.projected !== null && b.projected > b.available * 1.05
          ? `${name} is on pace to go over its budget (${formatMoney(b.available - b.spent, b.currency, opts)} left)`
          : `${name}: ${Math.round((b.spent / b.available) * 100)}% of the budget used`,
      { tone: b.status === "over" ? "error" : "default", duration: 6000 },
    )
  } catch {
    // a nudge is optional
  }
}

export function useCounterparties() {
  return useQuery({
    queryKey: ["counterparties"],
    queryFn: async () => unwrap(await api.GET("/api/counterparties")),
  })
}

export function useRecurringSuggestions() {
  return useQuery({
    queryKey: ["recurring", "suggestions"],
    queryFn: async () => unwrap(await api.GET("/api/recurring/suggestions")),
    staleTime: 5 * 60_000,
  })
}

export function useRecurring() {
  return useQuery({
    queryKey: ["recurring"],
    queryFn: async () => unwrap(await api.GET("/api/recurring")),
  })
}

// ---------------------------------------------------------------------------
// Scans
// ---------------------------------------------------------------------------

export function useReceipts(status: "active" | "all" = "active") {
  return useQuery({
    queryKey: ["receipts", status],
    queryFn: async () =>
      unwrap(await api.GET("/api/receipts", { params: { query: { status } } })),
    refetchInterval: (q) =>
      q.state.data?.some(
        (r: Receipt) => r.status === "queued" || r.status === "processing",
      )
        ? 4000
        : false,
  })
}

export function useReceipt(id: string | null) {
  return useQuery({
    queryKey: ["receipt", id],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/receipts/{id}", {
          params: { path: { id: id as string } },
        }),
      ),
    enabled: !!id,
    refetchInterval: (q) => {
      const s = q.state.data?.status
      return s === "queued" || s === "processing" ? 3000 : false
    },
  })
}

export function useInferenceStatus() {
  return useQuery({
    queryKey: ["inference-status"],
    queryFn: async () => unwrap(await api.GET("/api/inference/status")),
    staleTime: 30_000,
  })
}

export async function receiptAction(
  id: string,
  action: "retry" | "discard" | "done",
): Promise<void> {
  if (action === "retry") {
    unwrap(
      await api.POST("/api/receipts/{id}/retry", {
        params: { path: { id } },
        body: { tz: timeZone },
      }),
    )
  } else if (action === "discard") {
    unwrap(
      await api.POST("/api/receipts/{id}/discard", {
        params: { path: { id } },
      }),
    )
  } else {
    unwrap(
      await api.POST("/api/receipts/{id}/done", { params: { path: { id } } }),
    )
  }
  // Lists refresh from the server's "receipts changed" push.
}

export async function saveCorrections(
  id: string,
  corrections: Record<string, { from: unknown; to: unknown }>,
) {
  if (Object.keys(corrections).length === 0) return
  try {
    await authJson(`/api/receipts/${id}/corrections`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ corrections }),
    })
  } catch {
    // best-effort accuracy tracking
  }
}
