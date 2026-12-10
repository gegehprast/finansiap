import { ASSET_KINDS } from "@finansiap/shared"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArchiveRestore,
  ArrowLeft,
  Bot,
  ChevronRight,
  Coins,
  Copy,
  FolderTree,
  KeyRound,
  LogOut,
  Pencil,
  PieChart,
  PiggyBank,
  Repeat,
  ScanLine,
  Store,
  Trash2,
  UserCog,
  Users,
} from "lucide-react"
import { type FormEvent, type ReactNode, useState } from "react"
import { Link } from "wouter"
import { useUi } from "@/components/app-state"
import { BudgetBar } from "@/components/BudgetBar"
import { RecurringSuggestions } from "@/components/RecurringSuggestions"
import { TxList } from "@/components/TxList"
import {
  Button,
  Card,
  Chip,
  cx,
  Empty,
  Field,
  Input,
  Select,
  Sheet,
  Spinner,
  Switch,
  useToast,
} from "@/components/ui"
import {
  type Asset,
  api,
  type Category,
  errorMessage,
  type Recurring,
  type RecurringTemplate,
  setToken,
  unwrap,
} from "@/lib/api"
import { money, relativeTime } from "@/lib/format"
import {
  accountOptions,
  categoriesFor,
  receiptAction,
  useAssets,
  useBudgets,
  useCategories,
  useInferenceStatus,
  useMe,
  useReceipts,
  useRecurring,
  useRecurringSuggestions,
  useTransactions,
  useUpdateMe,
  useWallets,
} from "@/lib/queries"

export function Back({ title }: { title: string }) {
  return (
    <div className="flex items-center gap-1 pt-1">
      <Link
        href="/more"
        className="-ml-2 flex size-10 items-center justify-center rounded-full text-muted hover:bg-surface-2"
      >
        <ArrowLeft className="size-5" />
      </Link>
      <h1 className="text-xl font-semibold">{title}</h1>
    </div>
  )
}

function Row({
  href,
  icon,
  label,
  detail,
}: {
  href: string
  icon: ReactNode
  label: string
  detail?: string
}) {
  return (
    <li>
      <Link
        href={href}
        className="flex items-center gap-3 px-4 py-3 transition hover:bg-surface-2 [&>svg:first-child]:size-5 [&>svg:first-child]:text-muted"
      >
        {icon}
        <span className="flex-1 font-medium">{label}</span>
        {detail ? <span className="text-sm text-muted">{detail}</span> : null}
        <ChevronRight className="size-4 text-faint" />
      </Link>
    </li>
  )
}

export function MorePage() {
  const me = useMe()
  const status = useInferenceStatus()
  const suggestions = useRecurringSuggestions()
  const qc = useQueryClient()
  return (
    <div className="space-y-5">
      <div className="pt-2">
        <h1 className="text-2xl font-semibold">More</h1>
        <p className="text-sm text-muted">{me.data?.email}</p>
      </div>
      <Card>
        <ul className="divide-y divide-line">
          <Row href="/reports" icon={<PieChart />} label="Reports" />
          <Row
            href="/more/profile"
            icon={<UserCog />}
            label="Profile & currency"
            detail={me.data?.displayCurrency}
          />
          <Row href="/more/budgets" icon={<PiggyBank />} label="Budgets" />
          <Row
            href="/more/recurring"
            icon={<Repeat />}
            label="Recurring"
            detail={
              suggestions.data?.length
                ? `${suggestions.data.length} suggested`
                : undefined
            }
          />
          <Row
            href="/more/categories"
            icon={<FolderTree />}
            label="Categories"
          />
          <Row
            href="/more/merchants"
            icon={<Store />}
            label="Merchants"
            detail="what's remembered"
          />
          <Row href="/more/assets" icon={<Coins />} label="Assets & prices" />
          <Row href="/more/scans" icon={<ScanLine />} label="Scan history" />
          <Row
            href="/more/deleted"
            icon={<ArchiveRestore />}
            label="Recently deleted"
          />
          <Row
            href="/more/model"
            icon={<Bot />}
            label="Local model"
            detail={
              status.data
                ? status.data.reachable && status.data.modelAvailable
                  ? "online"
                  : "offline"
                : undefined
            }
          />
          {me.data?.role === "admin" ? (
            <Row href="/more/admin" icon={<Users />} label="Users & invites" />
          ) : null}
        </ul>
      </Card>
      <Button
        variant="ghost"
        className="w-full text-neg"
        onClick={() => {
          setToken(null)
          qc.clear()
        }}
      >
        <LogOut className="size-4" /> Sign out
      </Button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

export function ProfilePage() {
  const me = useMe()
  const assets = useAssets()
  const update = useUpdateMe()
  const toast = useToast()
  const [name, setName] = useState<string | null>(null)
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [busy, setBusy] = useState(false)

  const changePassword = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      unwrap(await api.POST("/auth/password", { body: { current, next } }))
      setCurrent("")
      setNext("")
      toast.show("Password changed")
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    } finally {
      setBusy(false)
    }
  }

  if (!me.data) return <Spinner />
  return (
    <div className="space-y-5">
      <Back title="Profile" />
      <Card className="space-y-4 p-4">
        <Field label="Name">
          <Input
            value={name ?? me.data.name ?? ""}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name !== null && update.mutate({ name })}
          />
        </Field>
        <Field
          label="Show totals in"
          hint="Every amount stays in its own currency; totals convert at the latest rate."
        >
          <Select
            value={me.data.displayCurrency}
            onChange={(e) =>
              update.mutate(
                { displayCurrency: e.target.value },
                { onSuccess: () => toast.show("Currency updated") },
              )
            }
          >
            {(assets.data ?? []).map((a) => (
              <option key={a.id} value={a.code}>
                {a.code} — {a.name}
              </option>
            ))}
          </Select>
        </Field>
      </Card>
      <Card className="p-4">
        <h2 className="mb-3 flex items-center gap-2 font-semibold">
          <KeyRound className="size-4" /> Change password
        </h2>
        <form onSubmit={changePassword} className="space-y-3">
          <Input
            type="password"
            placeholder="Current password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            autoComplete="current-password"
            required
          />
          <Input
            type="password"
            placeholder="New password (8+ characters)"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            autoComplete="new-password"
            minLength={8}
            required
          />
          <Button type="submit" className="w-full" loading={busy}>
            Change password
          </Button>
        </form>
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

export function BudgetsPage() {
  const budgets = useBudgets(new Date())
  const categories = useCategories()
  const me = useMe()
  const qc = useQueryClient()
  const toast = useToast()
  const [categoryId, setCategoryId] = useState("")
  const [amount, setAmount] = useState("")
  const [rollover, setRollover] = useState(false)
  const expense = categoriesFor(categories.data, "expense")
  const byCategory = new Map(budgets.data?.map((b) => [b.categoryId, b]))
  const editing = byCategory.get(categoryId)

  const pick = (id: string) => {
    setCategoryId(id)
    const b = byCategory.get(id)
    if (b) {
      setAmount(String(b.amount))
      setRollover(b.rollover)
    }
  }
  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      unwrap(
        await api.PUT("/api/budgets", {
          body: { categoryId, amount: amount.replace(/,/g, ""), rollover },
        }),
      )
      setAmount("")
      setCategoryId("")
      setRollover(false)
      void qc.invalidateQueries({ queryKey: ["budgets"] })
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    }
  }
  const remove = async (id: string) => {
    unwrap(await api.DELETE("/api/budgets/{id}", { params: { path: { id } } }))
    void qc.invalidateQueries({ queryKey: ["budgets"] })
  }

  return (
    <div className="space-y-5">
      <Back title="Budgets" />
      <Card>
        {budgets.data?.length ? (
          <ul className="divide-y divide-line">
            {budgets.data.map((b) => (
              <li key={b.id} className="flex items-start gap-2 px-4 py-3">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => pick(b.categoryId)}
                  aria-label={`Edit ${b.categoryName} budget`}
                >
                  <BudgetBar budget={b} thick editable />
                </button>
                <button
                  type="button"
                  aria-label="Remove budget"
                  onClick={() => void remove(b.id)}
                  className="mt-0.5 p-1 text-faint hover:text-neg"
                >
                  <Trash2 className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="No budgets">
            Set a monthly limit for any category.
          </Empty>
        )}
      </Card>
      <Card className="p-4">
        <form onSubmit={save} className="space-y-3">
          <h2 className="font-semibold">
            {editing ? `Edit ${editing.categoryName}` : "Set a monthly budget"}
          </h2>
          <Select
            required
            value={categoryId}
            onChange={(e) => pick(e.target.value)}
            aria-label="Category"
          >
            <option value="">Category…</option>
            {expense.map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.name}
                {byCategory.has(c.id) ? " (update)" : ""}
              </option>
            ))}
          </Select>
          <Input
            required
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={`Amount per month (${editing?.currency ?? me.data?.displayCurrency ?? ""})`}
            className="num"
          />
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={rollover}
              onChange={(e) => setRollover(e.target.checked)}
              className="mt-0.5 size-4"
            />
            <span>
              Roll over
              <span className="block text-[12px] text-muted">
                What's left carries into next month; overspending comes off it.
              </span>
            </span>
          </label>
          <Button type="submit" variant="primary" className="w-full">
            Save budget
          </Button>
        </form>
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Recurring
// ---------------------------------------------------------------------------

export function RecurringPage() {
  const rules = useRecurring()
  const wallets = useWallets()
  const categories = useCategories()
  const qc = useQueryClient()
  const toast = useToast()
  const [editing, setEditing] = useState<Recurring | "new" | null>(null)
  const options = accountOptions(wallets.data).filter((a) => a.canEdit)

  const toggle = async (id: string, active: boolean) => {
    unwrap(
      await api.PATCH("/api/recurring/{id}", {
        params: { path: { id } },
        body: { active },
      }),
    )
    void qc.invalidateQueries({ queryKey: ["recurring"] })
  }
  const remove = async (id: string) => {
    unwrap(
      await api.DELETE("/api/recurring/{id}", { params: { path: { id } } }),
    )
    void qc.invalidateQueries({ queryKey: ["recurring"] })
    toast.show("Removed")
  }

  return (
    <div className="space-y-5">
      <Back title="Recurring" />
      <RecurringSuggestions />
      <Card>
        {rules.data?.length ? (
          <ul className="divide-y divide-line">
            {rules.data.map((r) => {
              const t = r.template as {
                amount?: string
                accountId?: string
                kind?: string
              }
              const acct = options.find((o) => o.id === t.accountId)
              return (
                <li
                  key={r.id}
                  className={cx(
                    "flex items-center gap-3 px-4 py-3",
                    !r.active && "opacity-50",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setEditing(r)}
                    aria-label={`Edit ${r.name}`}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="flex items-center gap-1.5 font-medium">
                      <span className="truncate">{r.name}</span>
                      <Pencil className="size-3.5 shrink-0 text-faint" />
                    </p>
                    <p className="truncate text-[13px] text-muted">
                      {r.requireReview ? "≈ " : ""}
                      {t.kind === "income" ? "+" : "−"}
                      {acct ? money(t.amount ?? "0", acct.assetCode) : t.amount}{" "}
                      · every{" "}
                      {r.every > 1
                        ? `${r.every} ${INTERVAL_UNIT[r.interval]}s`
                        : INTERVAL_UNIT[r.interval]}{" "}
                      · next {new Date(r.nextRunAt).toLocaleDateString()}
                    </p>
                  </button>
                  <Chip
                    active={r.active}
                    onClick={() => void toggle(r.id, !r.active)}
                  >
                    {r.active ? "On" : "Paused"}
                  </Chip>
                  <button
                    type="button"
                    aria-label="Delete"
                    onClick={() => void remove(r.id)}
                    className="text-faint hover:text-neg"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <Empty title="No recurring transactions">
            Subscriptions, rent, salary — added automatically when due.
          </Empty>
        )}
      </Card>
      <Button
        variant="primary"
        className="w-full"
        onClick={() => setEditing("new")}
        disabled={options.length === 0}
      >
        Add recurring
      </Button>
      {editing ? (
        <RecurringSheet
          rule={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          categories={categories.data ?? []}
        />
      ) : null}
    </div>
  )
}

const INTERVAL_UNIT = {
  daily: "day",
  weekly: "week",
  monthly: "month",
  yearly: "year",
} as const

/** YYYY-MM-DD in the device's time zone. */
const localDay = (d: Date) => d.toLocaleDateString("en-CA")

interface RuleTemplate {
  kind?: "expense" | "income"
  amount?: string
  accountId?: string
  categoryId?: string | null
  counterparty?: string | null
}

/** New recurring rule, or edit one (rule given). */
function RecurringSheet({
  rule,
  onClose,
  categories,
}: {
  rule: Recurring | null
  onClose: () => void
  categories: Category[]
}) {
  const wallets = useWallets()
  const qc = useQueryClient()
  const toast = useToast()
  const options = accountOptions(wallets.data).filter((a) => a.canEdit)
  const t = (rule?.template ?? {}) as RuleTemplate
  const initialStart = localDay(rule ? new Date(rule.nextRunAt) : new Date())
  const [name, setName] = useState(rule?.name ?? "")
  const [kind, setKind] = useState<"expense" | "income">(t.kind ?? "expense")
  const [amount, setAmount] = useState(t.amount ?? "")
  const [accountId, setAccountId] = useState(
    t.accountId ?? options[0]?.id ?? "",
  )
  const [categoryId, setCategoryId] = useState(t.categoryId ?? "")
  const [interval, setInterval] = useState<
    "daily" | "weekly" | "monthly" | "yearly"
  >(rule?.interval ?? "monthly")
  const [start, setStart] = useState(initialStart)
  const [review, setReview] = useState(rule?.requireReview ?? false)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    // Keep fields the form doesn't show (merchant link, tags…).
    const template: RecurringTemplate = {
      ...(rule?.template as Partial<RecurringTemplate> | undefined),
      kind,
      accountId,
      amount: amount.replace(/,/g, ""),
      counterparty:
        rule && t.counterparty && t.counterparty !== rule.name
          ? t.counterparty
          : name,
      categoryId: categoryId || null,
    }
    try {
      if (rule) {
        unwrap(
          await api.PATCH("/api/recurring/{id}", {
            params: { path: { id: rule.id } },
            body: {
              name,
              interval,
              requireReview: review,
              template,
              // Only move the schedule when the date was changed.
              ...(start !== initialStart
                ? { startAt: new Date(`${start}T09:00:00`).toISOString() }
                : {}),
            },
          }),
        )
        toast.show("Saved")
      } else {
        unwrap(
          await api.POST("/api/recurring", {
            body: {
              name,
              interval,
              startAt: new Date(`${start}T09:00:00`).toISOString(),
              requireReview: review,
              template,
            },
          }),
        )
      }
      void qc.invalidateQueries({ queryKey: ["recurring"] })
      onClose()
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={rule ? "Edit recurring" : "New recurring"}
    >
      <form onSubmit={submit} className="space-y-3">
        <div className="flex gap-1.5">
          <Chip active={kind === "expense"} onClick={() => setKind("expense")}>
            Expense
          </Chip>
          <Chip active={kind === "income"} onClick={() => setKind("income")}>
            Income
          </Chip>
        </div>
        <Field label="Name">
          <Input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Netflix, rent, salary…"
          />
        </Field>
        <Switch
          checked={review}
          onChange={setReview}
          label="Amount varies"
          detail="Like electricity or IPL. Each one is entered as an estimate for you to confirm."
        />
        <div className="grid grid-cols-2 gap-2">
          <Field label={review ? "Usual amount" : "Amount"}>
            <Input
              required
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="num"
            />
          </Field>
          <Field label="Wallet">
            <Select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {review ? (
          <p className="-mt-1 text-[13px] text-faint">
            The estimate is the average of your last 3 payments to{" "}
            {name || "this payee"}; the usual amount is used until there are
            any. Paying or scanning the real bill within a week replaces the
            estimate.
          </p>
        ) : null}
        <Field label="Category">
          <Select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">None</option>
            {categoriesFor(categories, kind).map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Repeats">
            <Select
              value={interval}
              onChange={(e) => setInterval(e.target.value as typeof interval)}
            >
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </Select>
          </Field>
          <Field label={rule ? "Next on" : "First on"}>
            <Input
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </Field>
        </div>
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          loading={busy}
        >
          Save
        </Button>
      </form>
    </Sheet>
  )
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export function CategoriesPage() {
  const categories = useCategories()
  const qc = useQueryClient()
  const toast = useToast()
  const [kind, setKind] = useState<"expense" | "income">("expense")
  const [editing, setEditing] = useState<Category | "new" | null>(null)
  const list = (categories.data ?? []).filter((c) => c.kind === kind)

  const archive = async (c: Category) => {
    unwrap(
      await api.PATCH("/api/categories/{id}", {
        params: { path: { id: c.id } },
        body: { archived: !c.archived },
      }),
    )
    void qc.invalidateQueries({ queryKey: ["categories"] })
    toast.show(c.archived ? "Restored" : "Hidden")
  }

  return (
    <div className="space-y-5">
      <Back title="Categories" />
      <div className="flex gap-1.5">
        <Chip active={kind === "expense"} onClick={() => setKind("expense")}>
          Expense
        </Chip>
        <Chip active={kind === "income"} onClick={() => setKind("income")}>
          Income
        </Chip>
      </div>
      <Card>
        <ul className="divide-y divide-line">
          {list.map((c) => (
            <li
              key={c.id}
              className={cx(
                "flex items-center gap-3 px-4 py-2.5",
                c.archived && "opacity-45",
              )}
            >
              <button
                type="button"
                onClick={() => setEditing(c)}
                className="flex flex-1 items-center gap-3 text-left"
              >
                <span className="text-xl">{c.icon ?? "•"}</span>
                <span className="font-medium">{c.name}</span>
              </button>
              <Button size="sm" variant="ghost" onClick={() => void archive(c)}>
                {c.archived ? "Show" : "Hide"}
              </Button>
            </li>
          ))}
        </ul>
      </Card>
      <Button
        variant="primary"
        className="w-full"
        onClick={() => setEditing("new")}
      >
        New category
      </Button>
      {editing ? (
        <CategorySheet
          category={editing === "new" ? null : editing}
          kind={kind}
          all={categories.data ?? []}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  )
}

function CategorySheet({
  category,
  kind,
  all,
  onClose,
}: {
  category: Category | null
  kind: "expense" | "income"
  all: Category[]
  onClose: () => void
}) {
  const qc = useQueryClient()
  const toast = useToast()
  const [name, setName] = useState(category?.name ?? "")
  const [icon, setIcon] = useState(category?.icon ?? "")
  const [color, setColor] = useState(category?.color ?? "")
  const [replaceWith, setReplaceWith] = useState("")
  const [confirmDelete, setConfirmDelete] = useState(false)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      if (category) {
        unwrap(
          await api.PATCH("/api/categories/{id}", {
            params: { path: { id: category.id } },
            body: { name, icon: icon || null, color: color || null },
          }),
        )
      } else {
        unwrap(
          await api.POST("/api/categories", {
            body: { name, kind, icon: icon || null, color: color || null },
          }),
        )
      }
      void qc.invalidateQueries({ queryKey: ["categories"] })
      onClose()
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    }
  }
  const remove = async () => {
    if (!category) return
    try {
      unwrap(
        await api.DELETE("/api/categories/{id}", {
          params: {
            path: { id: category.id },
            query: { replaceWith: replaceWith || undefined },
          },
        }),
      )
      void qc.invalidateQueries({ queryKey: ["categories"] })
      void qc.invalidateQueries({ queryKey: ["transactions"] })
      onClose()
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={category ? "Edit category" : "New category"}
    >
      <form onSubmit={save} className="space-y-3">
        <div className="flex gap-2">
          <Field label="Icon" className="w-20">
            <Input
              value={icon}
              onChange={(e) => setIcon(e.target.value)}
              maxLength={4}
              className="text-center"
              placeholder="🙂"
            />
          </Field>
          <Field label="Name" className="flex-1">
            <Input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
        </div>
        <Field label="Color" hint="Used in reports">
          <div className="flex gap-2">
            {[
              "",
              "#1f7a5a",
              "#2f6fb5",
              "#8a4fb8",
              "#c2412d",
              "#b7791f",
              "#5f6b2a",
              "#2c8a8a",
            ].map((c) => (
              <button
                key={c || "none"}
                type="button"
                aria-label={c || "Default"}
                onClick={() => setColor(c)}
                className={cx(
                  "size-8 rounded-full border-2",
                  color === c ? "border-ink" : "border-transparent",
                )}
                style={{ background: c || "var(--color-surface-2)" }}
              />
            ))}
          </div>
        </Field>
        <Button type="submit" variant="primary" className="w-full">
          Save
        </Button>
      </form>
      {category ? (
        confirmDelete ? (
          <div className="mt-4 space-y-2 rounded-xl bg-neg/10 p-3">
            <p className="text-sm text-neg">Move its transactions to:</p>
            <Select
              value={replaceWith}
              onChange={(e) => setReplaceWith(e.target.value)}
            >
              <option value="">Leave uncategorised</option>
              {all
                .filter((c) => c.kind === category.kind && c.id !== category.id)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.icon} {c.name}
                  </option>
                ))}
            </Select>
            <Button
              variant="danger"
              className="w-full bg-neg/15"
              onClick={() => void remove()}
            >
              Delete category
            </Button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="mx-auto mt-4 block text-sm text-muted hover:text-neg"
          >
            Delete category
          </button>
        )
      ) : null}
    </Sheet>
  )
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export function AssetsPage() {
  const assets = useAssets()
  const qc = useQueryClient()
  const toast = useToast()
  const [filter, setFilter] = useState<"fiat" | "crypto" | "other">("crypto")
  const [adding, setAdding] = useState(false)
  const [pricing, setPricing] = useState<Asset | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const refresh = async () => {
    setRefreshing(true)
    try {
      const res = unwrap(await api.POST("/api/assets/refresh-prices"))
      void qc.invalidateQueries()
      toast.show(
        res.updated ? `Updated ${res.updated} prices` : "Prices are fresh",
      )
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="space-y-5">
      <Back title="Assets & prices" />
      <div className="flex items-center gap-1.5">
        {ASSET_KINDS.map((k) => (
          <Chip key={k} active={filter === k} onClick={() => setFilter(k)}>
            {k === "fiat" ? "Currencies" : k === "crypto" ? "Crypto" : "Other"}
          </Chip>
        ))}
        <div className="flex-1" />
        <Button size="sm" loading={refreshing} onClick={() => void refresh()}>
          Refresh
        </Button>
      </div>
      <Card>
        <ul className="divide-y divide-line">
          {(assets.data ?? [])
            .filter((a) => a.kind === filter)
            .map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => setPricing(a)}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2"
                >
                  <span className="w-16 font-semibold">{a.code}</span>
                  <span className="min-w-0 flex-1 truncate text-sm text-muted">
                    {a.name}
                  </span>
                  <span className="num text-sm">
                    {a.usdPrice !== null
                      ? `$${a.usdPrice < 0.01 ? a.usdPrice.toPrecision(3) : a.usdPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
                      : "—"}
                    {a.manualPrice ? (
                      <span className="ml-1 text-[11px] text-warn">manual</span>
                    ) : null}
                  </span>
                </button>
              </li>
            ))}
        </ul>
      </Card>
      <Button
        variant="primary"
        className="w-full"
        onClick={() => setAdding(true)}
      >
        Add token or currency
      </Button>
      {adding ? <AddAssetSheet onClose={() => setAdding(false)} /> : null}
      {pricing ? (
        <PriceSheet asset={pricing} onClose={() => setPricing(null)} />
      ) : null}
    </div>
  )
}

function AddAssetSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [code, setCode] = useState("")
  const [name, setName] = useState("")
  const [kind, setKind] = useState<"fiat" | "crypto" | "other">("crypto")
  const [decimals, setDecimals] = useState("18")
  const [priceId, setPriceId] = useState("")
  const [usdPrice, setUsdPrice] = useState("")
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    try {
      unwrap(
        await api.POST("/api/assets", {
          body: {
            code,
            name,
            kind,
            decimals: Number(decimals),
            priceId: priceId || null,
            usdPrice: usdPrice ? Number(usdPrice) : null,
          },
        }),
      )
      void qc.invalidateQueries({ queryKey: ["assets"] })
      onClose()
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    }
  }
  return (
    <Sheet open onClose={onClose} title="Add asset">
      <form onSubmit={submit} className="space-y-3">
        <div className="flex gap-1.5">
          {ASSET_KINDS.map((k) => (
            <Chip key={k} active={kind === k} onClick={() => setKind(k)}>
              {k}
            </Chip>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Ticker">
            <Input
              required
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="PEPE"
            />
          </Field>
          <Field label="Decimals">
            <Input
              required
              inputMode="numeric"
              value={decimals}
              onChange={(e) => setDecimals(e.target.value)}
            />
          </Field>
        </div>
        <Field label="Name">
          <Input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Pepe"
          />
        </Field>
        <Field
          label="CoinGecko id"
          hint="For automatic prices, e.g. “pepe”. Leave empty to set prices yourself."
        >
          <Input value={priceId} onChange={(e) => setPriceId(e.target.value)} />
        </Field>
        <Field label="Manual USD price">
          <Input
            inputMode="decimal"
            value={usdPrice}
            onChange={(e) => setUsdPrice(e.target.value)}
            placeholder="optional"
          />
        </Field>
        <Button type="submit" variant="primary" className="w-full">
          Add
        </Button>
      </form>
    </Sheet>
  )
}

function PriceSheet({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [value, setValue] = useState(
    asset.manualPrice && asset.usdPrice ? String(asset.usdPrice) : "",
  )
  const save = async (usdPrice: number | null) => {
    try {
      unwrap(
        await api.PUT("/api/assets/{id}/price", {
          params: { path: { id: asset.id } },
          body: { usdPrice },
        }),
      )
      void qc.invalidateQueries()
      onClose()
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    }
  }
  return (
    <Sheet open onClose={onClose} title={`${asset.code} price`}>
      <p className="mb-3 text-sm text-muted">
        {asset.usdPrice !== null
          ? `Current: $${asset.usdPrice}`
          : "No price yet."}{" "}
        A manual price overrides the automatic one.
      </p>
      <Input
        inputMode="decimal"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="USD per 1 unit"
        className="num"
      />
      <div className="mt-3 flex gap-2">
        {asset.manualPrice ? (
          <Button className="flex-1" onClick={() => void save(null)}>
            Use automatic
          </Button>
        ) : null}
        <Button
          variant="primary"
          className="flex-1"
          disabled={!Number(value)}
          onClick={() => void save(Number(value))}
        >
          Set manual price
        </Button>
      </div>
    </Sheet>
  )
}

// ---------------------------------------------------------------------------
// Scans
// ---------------------------------------------------------------------------

export function ScansPage() {
  const receipts = useReceipts("all")
  const ui = useUi()
  const qc = useQueryClient()
  return (
    <div className="space-y-5">
      <Back title="Scan history" />
      <Card>
        {receipts.data?.length ? (
          <ul className="divide-y divide-line">
            {receipts.data.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                <button
                  type="button"
                  onClick={() => ui.openScan(r.id)}
                  className="min-w-0 flex-1 text-left"
                >
                  <p className="truncate font-medium">
                    {r.draft?.transactions[0]?.counterparty ??
                      r.fileName ??
                      r.docType ??
                      "Scan"}
                  </p>
                  <p className="text-[13px] text-muted">
                    {r.status} · {r.source} · {relativeTime(r.createdAt)}
                    {r.durationMs
                      ? ` · ${(r.durationMs / 1000).toFixed(1)}s`
                      : ""}
                  </p>
                </button>
                {r.status === "failed" || r.status === "ready" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void receiptAction(r.id, "discard").then(() =>
                        qc.invalidateQueries({ queryKey: ["receipts"] }),
                      )
                    }
                  >
                    Discard
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="No scans yet" />
        )}
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Local model
// ---------------------------------------------------------------------------

export function ModelPage() {
  const status = useInferenceStatus()
  const s = status.data
  return (
    <div className="space-y-5">
      <Back title="Local model" />
      <Card className="space-y-2 p-4 text-sm">
        {!s ? (
          <Spinner />
        ) : (
          <>
            <p className="flex items-center gap-2">
              <span
                className={cx(
                  "size-2.5 rounded-full",
                  s.reachable && s.modelAvailable ? "bg-pos" : "bg-neg",
                )}
              />
              {s.reachable
                ? s.modelAvailable
                  ? "Ready"
                  : `Ollama is up, but ${s.model} isn't pulled`
                : "Can't reach Ollama"}
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted">Model</dt>
              <dd className="font-mono text-[13px]">{s.model}</dd>
              <dt className="text-muted">Ollama</dt>
              <dd className="font-mono text-[13px] break-all">{s.url}</dd>
              <dt className="text-muted">Queue</dt>
              <dd>{s.queueLength} waiting</dd>
            </dl>
            {s.error ? <p className="text-neg">{s.error}</p> : null}
            {s.reachable && !s.modelAvailable ? (
              <p className="text-muted">
                Run{" "}
                <code className="rounded bg-surface-2 px-1">
                  ollama pull {s.model}
                </code>{" "}
                on the host. Installed: {s.models.join(", ") || "none"}.
              </p>
            ) : null}
          </>
        )}
        <Button
          size="sm"
          className="mt-2"
          onClick={() => void status.refetch()}
          loading={status.isFetching}
        >
          Check again
        </Button>
      </Card>
      <p className="px-1 text-[13px] text-faint">
        Scans are read by a model running on your own machine. Images and text
        never leave your network.
      </p>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export function AdminPage() {
  const qc = useQueryClient()
  const toast = useToast()
  const users = useQuery({
    queryKey: ["admin-users"],
    queryFn: async () => unwrap(await api.GET("/api/admin/users")),
  })
  const invites = useQuery({
    queryKey: ["admin-invites"],
    queryFn: async () => unwrap(await api.GET("/api/admin/invites")),
  })
  const [note, setNote] = useState("")

  const create = async () => {
    try {
      const invite = unwrap(
        await api.POST("/api/admin/invites", {
          body: { note: note || undefined },
        }),
      )
      setNote("")
      void qc.invalidateQueries({ queryKey: ["admin-invites"] })
      await copyLink(invite.code)
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    }
  }
  const copyLink = async (code: string) => {
    const link = `${location.origin}/?invite=${encodeURIComponent(code)}`
    try {
      await navigator.clipboard.writeText(link)
      toast.show("Invite link copied")
    } catch {
      toast.show(link, { duration: 15000 })
    }
  }
  const remove = async (id: string) => {
    unwrap(
      await api.DELETE("/api/admin/invites/{id}", { params: { path: { id } } }),
    )
    void qc.invalidateQueries({ queryKey: ["admin-invites"] })
  }

  return (
    <div className="space-y-5">
      <Back title="Users & invites" />
      <Card>
        <ul className="divide-y divide-line">
          {users.data?.map((u) => (
            <li key={u.id} className="px-4 py-2.5">
              <p className="font-medium">{u.name ?? u.email}</p>
              <p className="text-[13px] text-muted">
                {u.email} · {u.role}
              </p>
            </li>
          ))}
        </ul>
      </Card>
      <Card className="p-4">
        <h2 className="mb-2 font-semibold">Invite someone</h2>
        <div className="flex gap-2">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Who is it for? (optional)"
          />
          <Button variant="primary" onClick={() => void create()}>
            Create
          </Button>
        </div>
        <p className="mt-2 text-[13px] text-faint">
          Links expire after 7 days and work once.
        </p>
      </Card>
      {invites.data?.length ? (
        <Card>
          <ul className="divide-y divide-line">
            {invites.data.map((i) => {
              const expired = new Date(i.expiresAt) < new Date()
              return (
                <li key={i.id} className="flex items-center gap-2 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{i.note ?? "Invite"}</p>
                    <p className="text-[13px] text-muted">
                      {i.usedAt
                        ? `used by ${i.usedByEmail ?? "someone"}`
                        : expired
                          ? "expired"
                          : `expires ${new Date(i.expiresAt).toLocaleDateString()}`}
                    </p>
                  </div>
                  {!i.usedAt && !expired ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void copyLink(i.code)}
                      aria-label="Copy link"
                    >
                      <Copy className="size-4" />
                    </Button>
                  ) : null}
                  <button
                    type="button"
                    aria-label="Delete invite"
                    onClick={() => void remove(i.id)}
                    className="p-1 text-faint hover:text-neg"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </li>
              )
            })}
          </ul>
        </Card>
      ) : null}
    </div>
  )
}

/** Deleted transactions: hidden from balances and reports, restorable. */
export function DeletedPage() {
  const list = useTransactions({ deleted: "true" })
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <div className="space-y-5">
      <Back title="Recently deleted" />
      {list.isPending ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : items.length ? (
        <>
          <p className="px-1 text-[13px] text-muted">
            Not counted anywhere. Tap one to see it and restore it.
          </p>
          <TxList items={items} showDayTotals={false} />
          {list.hasNextPage ? (
            <Button
              variant="ghost"
              className="w-full"
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Show more
            </Button>
          ) : null}
        </>
      ) : (
        <Card>
          <Empty title="Nothing deleted">
            Transactions you delete show up here, so you can restore them.
          </Empty>
        </Card>
      )}
    </div>
  )
}
