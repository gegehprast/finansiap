import { useQueryClient } from "@tanstack/react-query"
import { Search, Store, X } from "lucide-react"
import { type FormEvent, useMemo, useState } from "react"
import {
  Button,
  Card,
  cx,
  Empty,
  Field,
  Input,
  Select,
  Sheet,
  Spinner,
  useToast,
} from "@/components/ui"
import {
  api,
  type Category,
  type Counterparty,
  errorMessage,
  unwrap,
} from "@/lib/api"
import { relativeTime } from "@/lib/format"
import {
  accountOptions,
  useCategories,
  useCounterparties,
  useWallets,
} from "@/lib/queries"
import { Back } from "@/pages/MorePages"

/**
 * What the app remembers per merchant or person: the category and wallet it
 * suggests, and the other spellings that count as the same one.
 */
export function MerchantsPage() {
  const list = useCounterparties()
  const categories = useCategories()
  const [q, setQ] = useState("")
  const [open, setOpen] = useState<Counterparty | null>(null)

  const catById = useMemo(
    () => new Map((categories.data ?? []).map((c) => [c.id, c])),
    [categories.data],
  )
  const needle = q.trim().toLowerCase()
  const shown = (list.data ?? []).filter(
    (c) =>
      !needle ||
      c.name.toLowerCase().includes(needle) ||
      c.aliases.some((a) => a.includes(needle)),
  )

  return (
    <div className="space-y-5">
      <Back title="Merchants" />
      <p className="text-sm text-muted">
        What the app remembers about each place or person. A category becomes
        the default once two saves agree on it, or right away when you pick it
        here.
      </p>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search names and spellings"
          className="pl-9"
        />
      </div>
      {list.isPending ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : shown.length === 0 ? (
        <Empty icon={<Store className="size-8" />} title="No merchants yet">
          They appear as you save transactions with a "Where / who".
        </Empty>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {shown.map((c) => {
              const cat = c.categoryId ? catById.get(c.categoryId) : null
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(c)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-surface-2"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {c.name}
                      </span>
                      <span className="block truncate text-[13px] text-muted">
                        {cat ? (
                          <>
                            {cat.icon} {cat.name}
                            {c.categoryTrusted ? "" : " · learning"}
                          </>
                        ) : (
                          "No category"
                        )}
                        {c.aliases.length
                          ? ` · +${c.aliases.length} spelling${c.aliases.length > 1 ? "s" : ""}`
                          : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-[12px] text-faint">
                      {c.transactionCount} tx
                      {c.lastUsedAt ? (
                        <span className="block">
                          {relativeTime(c.lastUsedAt)}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
      {open ? (
        <MerchantSheet
          // Re-mount when the row changes underneath (after save / merge).
          key={open.id}
          merchant={open}
          all={list.data ?? []}
          categories={categories.data ?? []}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  )
}

function MerchantSheet({
  merchant,
  all,
  categories,
  onClose,
}: {
  merchant: Counterparty
  all: Counterparty[]
  categories: Category[]
  onClose: () => void
}) {
  const qc = useQueryClient()
  const toast = useToast()
  const wallets = useWallets()
  const accounts = accountOptions(wallets.data).filter((a) => a.canEdit)
  const [name, setName] = useState(merchant.name)
  const [categoryId, setCategoryId] = useState(merchant.categoryId ?? "")
  const [accountId, setAccountId] = useState(merchant.accountId ?? "")
  const [aliases, setAliases] = useState(merchant.aliases)
  const [newAlias, setNewAlias] = useState("")
  const [mergeInto, setMergeInto] = useState("")
  const [busy, setBusy] = useState<"save" | "merge" | "delete" | null>(null)

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["counterparties"] })
    void qc.invalidateQueries({ queryKey: ["transactions"] })
    void qc.invalidateQueries({ queryKey: ["transaction"] })
  }
  const run = async (
    what: "save" | "merge" | "delete",
    fn: () => Promise<void>,
  ) => {
    setBusy(what)
    try {
      await fn()
      refresh()
      onClose()
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    } finally {
      setBusy(null)
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    const pending = newAlias.trim()
    void run("save", async () => {
      unwrap(
        await api.PATCH("/api/counterparties/{id}", {
          params: { path: { id: merchant.id } },
          body: {
            name: name.trim(),
            aliases: pending ? [...aliases, pending] : aliases,
            // Only send what changed: picking a category here trusts it.
            ...(categoryId !== (merchant.categoryId ?? "")
              ? { categoryId: categoryId || null }
              : {}),
            ...(accountId !== (merchant.accountId ?? "")
              ? { accountId: accountId || null }
              : {}),
          },
        }),
      )
      toast.show("Saved")
    })
  }

  const merge = () =>
    void run("merge", async () => {
      const target = all.find((c) => c.id === mergeInto)
      unwrap(
        await api.POST("/api/counterparties/{id}/merge", {
          params: { path: { id: merchant.id } },
          body: { into: mergeInto },
        }),
      )
      toast.show(`Merged into ${target?.name ?? "merchant"}`)
    })

  const remove = () =>
    void run("delete", async () => {
      unwrap(
        await api.DELETE("/api/counterparties/{id}", {
          params: { path: { id: merchant.id } },
        }),
      )
      toast.show("Deleted")
    })

  const cat = categories.find((c) => c.id === categoryId)
  const renamed = name.trim() && name.trim() !== merchant.name

  return (
    <Sheet open onClose={onClose} title={merchant.name}>
      <form onSubmit={save} className="space-y-4">
        <Field
          label="Name"
          hint={
            renamed
              ? `"${merchant.name}" stays as a spelling, and saved transactions keep their names.`
              : `${merchant.transactionCount} transaction${merchant.transactionCount === 1 ? "" : "s"}, used ${merchant.useCount}×`
          }
        >
          <Input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>

        <Field
          label="Category"
          hint={
            !cat
              ? "Suggested by the model each time."
              : categoryId !== (merchant.categoryId ?? "") ||
                  merchant.categoryTrusted
                ? "Used over the model's guess."
                : "Learning: used only when the model has no guess. One more save with it, or pick it here, makes it the default."
          }
        >
          <Select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">None</option>
            {(["expense", "income"] as const).map((kind) => (
              <optgroup
                key={kind}
                label={kind === "expense" ? "Expense" : "Income"}
              >
                {categories
                  .filter((c) => c.kind === kind && !c.archived)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.icon} {c.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </Select>
        </Field>

        <Field
          label="Wallet"
          hint="Suggested when a receipt doesn't say how you paid."
        >
          <Select
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
          >
            <option value="">None</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          label="Also recognised as"
          hint="Names on receipts or typed in that count as this merchant."
        >
          <div className="space-y-2">
            {aliases.length ? (
              <div className="flex flex-wrap gap-1.5">
                {aliases.map((a) => (
                  <span
                    key={a}
                    className="inline-flex h-8 max-w-full items-center gap-1 rounded-full border border-line bg-surface pr-1 pl-3 text-sm"
                  >
                    <span className="truncate">{a}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${a}`}
                      onClick={() => setAliases(aliases.filter((x) => x !== a))}
                      className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-neg"
                    >
                      <X className="size-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <Input
              value={newAlias}
              onChange={(e) => setNewAlias(e.target.value)}
              placeholder="Add a spelling"
              autoComplete="off"
            />
          </div>
        </Field>

        <Button
          type="submit"
          variant="primary"
          className="w-full"
          loading={busy === "save"}
        >
          Save
        </Button>
      </form>

      <div className="mt-6 space-y-2 border-t border-line pt-4">
        <span className="block text-[13px] font-medium text-muted">
          Merge into another merchant
        </span>
        <p className="text-[13px] text-faint">
          Its transactions and spellings move over, and this one is removed.
        </p>
        <div className="flex gap-2">
          <Select
            value={mergeInto}
            onChange={(e) => setMergeInto(e.target.value)}
            className="flex-1"
          >
            <option value="">Pick a merchant…</option>
            {all
              .filter((c) => c.id !== merchant.id)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </Select>
          <Button
            variant="secondary"
            className="w-auto"
            disabled={!mergeInto}
            loading={busy === "merge"}
            onClick={merge}
          >
            Merge
          </Button>
        </div>
      </div>

      {merchant.transactionCount === 0 ? (
        <button
          type="button"
          onClick={remove}
          className={cx(
            "mx-auto mt-5 block text-sm text-muted hover:text-neg",
            busy === "delete" && "opacity-50",
          )}
        >
          Delete merchant
        </button>
      ) : null}
    </Sheet>
  )
}
