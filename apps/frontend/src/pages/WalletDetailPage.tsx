import {
  parseAmount,
  toDecimalString,
  WALLET_TYPE_LABELS,
} from "@finansiap/shared"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Archive,
  ArrowLeft,
  MoreHorizontal,
  Pencil,
  Plus,
  Scale,
  ScanLine,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react"
import { type FormEvent, useState } from "react"
import { Link, useLocation, useParams } from "wouter"
import { useFilePickers, useStartScan } from "@/components/AddSheet"
import { useUi } from "@/components/app-state"
import { TxList } from "@/components/TxList"
import {
  Button,
  Card,
  Empty,
  Field,
  IconButton,
  Input,
  Select,
  Sheet,
  Spinner,
  Textarea,
  useToast,
} from "@/components/ui"
import { type Account, api, errorMessage, unwrap, type Wallet } from "@/lib/api"
import { money } from "@/lib/format"
import {
  useAssets,
  useDisplayCurrency,
  useSaveTransaction,
  useTransactions,
  useWallet,
} from "@/lib/queries"
import { WALLET_ICONS } from "@/pages/WalletsPage"

export function WalletDetailPage() {
  const { id } = useParams<{ id: string }>()
  const wallet = useWallet(id)
  const txs = useTransactions({ walletId: id })
  const display = useDisplayCurrency()
  const ui = useUi()
  const scan = useStartScan()
  const pickers = useFilePickers(
    (files, source) => void scan.start({ files, source, hintWalletId: id }),
  )
  const [sheet, setSheet] = useState<
    null | "menu" | "edit" | "share" | "asset" | { reconcile: Account }
  >(null)
  const w = wallet.data
  const items = txs.data?.pages.flatMap((p) => p.items) ?? []
  const canEdit = w ? w.role !== "viewer" : false

  if (wallet.isError) {
    return (
      <Card className="mt-6">
        <Empty title="Wallet not found" />
      </Card>
    )
  }
  if (!w) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {pickers.inputs}
      <div className="flex items-center gap-1 pt-1">
        <Link
          href="/wallets"
          className="-ml-2 flex size-10 items-center justify-center rounded-full text-muted hover:bg-surface-2"
        >
          <ArrowLeft className="size-5" />
        </Link>
        <div className="flex-1" />
        {canEdit ? (
          <IconButton label="Wallet options" onClick={() => setSheet("menu")}>
            <MoreHorizontal className="size-5" />
          </IconButton>
        ) : null}
      </div>

      <header className="flex items-center gap-3">
        <span
          className="flex size-12 items-center justify-center rounded-2xl bg-surface text-2xl"
          aria-hidden
        >
          {w.icon ?? WALLET_ICONS[w.type]}
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold">{w.name}</h1>
          <p className="truncate text-sm text-muted">
            {[
              WALLET_TYPE_LABELS[w.type],
              w.institution,
              w.network,
              w.cardLast4.length ? `••${w.cardLast4.join(" ••")}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            {w.memberCount > 1 ? ` · shared (${w.role})` : ""}
          </p>
          {w.address ? (
            <p className="truncate font-mono text-[12px] text-faint">
              {w.address}
            </p>
          ) : null}
        </div>
      </header>

      <Card className="divide-y divide-line">
        {w.accounts
          .filter((a) => !a.archived)
          .map((a) => (
            <div key={a.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="num text-lg font-semibold">
                  {money(a.balance, a.assetCode)}
                </p>
                <p className="text-[13px] text-muted">
                  {a.assetName}
                  {a.usdValue !== null && a.assetCode !== display.code
                    ? ` · ≈ ${display.format(a.usdValue)}`
                    : ""}
                  {a.usdPrice === null && Number(a.balance) !== 0
                    ? " · no price"
                    : ""}
                </p>
              </div>
              {canEdit ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSheet({ reconcile: a })}
                  aria-label={`Set ${a.assetCode} balance`}
                >
                  <Scale className="size-4" /> Set
                </Button>
              ) : null}
            </div>
          ))}
        {w.accounts.length > 1 ? (
          <div className="flex justify-between px-4 py-2.5 text-sm">
            <span className="text-muted">Total</span>
            <span className="num font-semibold">
              {display.format(w.totalUsd)}
            </span>
          </div>
        ) : null}
      </Card>

      {canEdit ? (
        <div className="grid grid-cols-3 gap-2">
          <Button
            onClick={() =>
              ui.openEditor({
                mode: "create",
                kind: "expense",
                draft: { accountId: w.accounts[0]?.id },
              })
            }
          >
            Spend
          </Button>
          <Button
            onClick={() =>
              ui.openEditor({
                mode: "create",
                kind: "transfer",
                draft: { kind: "transfer", accountId: w.accounts[0]?.id },
              })
            }
          >
            Transfer
          </Button>
          <Button
            onClick={pickers.openUpload}
            loading={scan.busy}
            title="Scan a balance screenshot or statement for this wallet"
          >
            <ScanLine className="size-4" /> Scan
          </Button>
        </div>
      ) : null}

      <section>
        <h2 className="mb-2 px-1 font-semibold">Transactions</h2>
        {items.length ? (
          <>
            <TxList items={items} />
            {txs.hasNextPage ? (
              <Button
                className="mt-3 w-full"
                loading={txs.isFetchingNextPage}
                onClick={() => void txs.fetchNextPage()}
              >
                Load more
              </Button>
            ) : null}
          </>
        ) : (
          <Card>
            <Empty title="No transactions yet" />
          </Card>
        )}
      </section>

      <Sheet
        open={sheet === "menu"}
        onClose={() => setSheet(null)}
        title={w.name}
      >
        <MenuItem
          icon={<Pencil />}
          label="Edit details"
          onClick={() => setSheet("edit")}
        />
        <MenuItem
          icon={<Plus />}
          label={w.type === "crypto" ? "Add token" : "Add currency"}
          onClick={() => setSheet("asset")}
        />
        <MenuItem
          icon={<ScanLine />}
          label="Scan balance screenshot"
          onClick={() => {
            setSheet(null)
            pickers.openUpload()
          }}
        />
        <MenuItem
          icon={<Users />}
          label="Share"
          onClick={() => setSheet("share")}
        />
        <WalletDangerZone wallet={w} onDone={() => setSheet(null)} />
      </Sheet>
      {sheet === "edit" ? (
        <EditWalletSheet wallet={w} onClose={() => setSheet(null)} />
      ) : null}
      {sheet === "share" ? (
        <ShareSheet wallet={w} onClose={() => setSheet(null)} />
      ) : null}
      {sheet === "asset" ? (
        <AddAssetSheet wallet={w} onClose={() => setSheet(null)} />
      ) : null}
      {sheet && typeof sheet === "object" ? (
        <ReconcileSheet
          account={sheet.reconcile}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </div>
  )
}

function MenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ReactNode
  label: string
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left transition hover:bg-surface-2 [&_svg]:size-5 ${danger ? "text-neg" : ""}`}
    >
      {icon}
      <span className="font-medium">{label}</span>
    </button>
  )
}

function WalletDangerZone({
  wallet,
  onDone,
}: {
  wallet: Wallet
  onDone: () => void
}) {
  const qc = useQueryClient()
  const toast = useToast()
  const [, navigate] = useLocation()
  const [confirm, setConfirm] = useState(false)
  const archive = async () => {
    try {
      unwrap(
        await api.PATCH("/api/wallets/{id}", {
          params: { path: { id: wallet.id } },
          body: { archived: !wallet.archived },
        }),
      )
      void qc.invalidateQueries({ queryKey: ["wallets"] })
      void qc.invalidateQueries({ queryKey: ["wallet", wallet.id] })
      toast.show(wallet.archived ? "Wallet restored" : "Wallet archived")
      onDone()
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    }
  }
  const remove = async () => {
    try {
      unwrap(
        await api.DELETE("/api/wallets/{id}", {
          params: { path: { id: wallet.id } },
        }),
      )
      void qc.invalidateQueries()
      toast.show("Wallet deleted")
      onDone()
      navigate("/wallets")
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    }
  }
  if (wallet.role !== "owner") return null
  return (
    <>
      <MenuItem
        icon={<Archive />}
        label={wallet.archived ? "Unarchive" : "Archive (hide, keep history)"}
        onClick={() => void archive()}
      />
      {confirm ? (
        <div className="mt-2 rounded-xl bg-neg/10 p-3 text-sm">
          <p className="mb-2 text-neg">
            Delete {wallet.name} and every transaction that touches it
            (including transfers to other wallets)? This can't be undone.
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              className="bg-neg/15"
              onClick={() => void remove()}
            >
              Delete forever
            </Button>
          </div>
        </div>
      ) : (
        <MenuItem
          icon={<Trash2 />}
          label="Delete"
          onClick={() => setConfirm(true)}
          danger
        />
      )}
    </>
  )
}

function EditWalletSheet({
  wallet,
  onClose,
}: {
  wallet: Wallet
  onClose: () => void
}) {
  const qc = useQueryClient()
  const toast = useToast()
  const [name, setName] = useState(wallet.name)
  const [institution, setInstitution] = useState(wallet.institution ?? "")
  const [address, setAddress] = useState(wallet.address ?? "")
  const [network, setNetwork] = useState(wallet.network ?? "")
  const [last4, setLast4] = useState(wallet.cardLast4.join(", "))
  const [icon, setIcon] = useState(wallet.icon ?? "")
  const [note, setNote] = useState(wallet.note ?? "")
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      unwrap(
        await api.PATCH("/api/wallets/{id}", {
          params: { path: { id: wallet.id } },
          body: {
            name: name.trim(),
            institution: institution.trim() || null,
            address: address.trim() || null,
            network: network.trim() || null,
            icon: icon.trim() || null,
            note: note.trim() || null,
            cardLast4: last4.split(/[\s,]+/).filter((s) => /^\d{4}$/.test(s)),
          },
        }),
      )
      void qc.invalidateQueries({ queryKey: ["wallets"] })
      void qc.invalidateQueries({ queryKey: ["wallet", wallet.id] })
      onClose()
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet open onClose={onClose} title="Edit wallet">
      <form onSubmit={submit} className="space-y-3">
        <div className="flex gap-2">
          <Field label="Icon" className="w-20">
            <Input
              value={icon}
              onChange={(e) => setIcon(e.target.value)}
              placeholder={WALLET_ICONS[wallet.type]}
              className="text-center"
              maxLength={4}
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
        {wallet.type === "crypto" ? (
          <>
            <Field label="Address">
              <Input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="font-mono text-sm"
              />
            </Field>
            <Field label="Network">
              <Input
                value={network}
                onChange={(e) => setNetwork(e.target.value)}
              />
            </Field>
          </>
        ) : (
          <>
            <Field label="Bank / provider">
              <Input
                value={institution}
                onChange={(e) => setInstitution(e.target.value)}
              />
            </Field>
            <Field label="Card / account last 4 digits">
              <Input
                value={last4}
                onChange={(e) => setLast4(e.target.value)}
                inputMode="numeric"
              />
            </Field>
          </>
        )}
        <Field label="Note">
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
          />
        </Field>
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

function ShareSheet({
  wallet,
  onClose,
}: {
  wallet: Wallet
  onClose: () => void
}) {
  const qc = useQueryClient()
  const toast = useToast()
  const members = useQuery({
    queryKey: ["wallet-members", wallet.id],
    queryFn: async () =>
      unwrap(
        await api.GET("/api/wallets/{id}/members", {
          params: { path: { id: wallet.id } },
        }),
      ),
  })
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<"viewer" | "editor" | "owner">("editor")
  const [busy, setBusy] = useState(false)
  const isOwner = wallet.role === "owner"

  const share = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      unwrap(
        await api.POST("/api/wallets/{id}/members", {
          params: { path: { id: wallet.id } },
          body: { email, role },
        }),
      )
      setEmail("")
      void members.refetch()
      void qc.invalidateQueries({ queryKey: ["wallet", wallet.id] })
      toast.show("Shared")
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    } finally {
      setBusy(false)
    }
  }
  const remove = async (userId: string) => {
    try {
      unwrap(
        await api.DELETE("/api/wallets/{id}/members/{userId}", {
          params: { path: { id: wallet.id, userId } },
        }),
      )
      void members.refetch()
      void qc.invalidateQueries({ queryKey: ["wallets"] })
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    }
  }

  return (
    <Sheet open onClose={onClose} title={`Share ${wallet.name}`}>
      <ul className="mb-4 divide-y divide-line rounded-2xl border border-line bg-surface">
        {members.data?.map((m) => (
          <li key={m.userId} className="flex items-center gap-3 px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{m.name ?? m.email}</p>
              <p className="truncate text-[13px] text-muted">
                {m.email} · {m.role}
              </p>
            </div>
            {isOwner && m.role !== "owner" ? (
              <Button
                size="sm"
                variant="danger"
                onClick={() => void remove(m.userId)}
              >
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {isOwner ? (
        <form onSubmit={share} className="space-y-3">
          <Field label="Share with (their Finansiap email)">
            <Input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Select
            value={role}
            onChange={(e) => setRole(e.target.value as typeof role)}
            aria-label="Role"
          >
            <option value="viewer">Viewer — can see</option>
            <option value="editor">Editor — can add & edit</option>
            <option value="owner">Owner — full control</option>
          </Select>
          <Button
            type="submit"
            variant="primary"
            className="w-full"
            loading={busy}
          >
            <UserPlus className="size-4" /> Share
          </Button>
        </form>
      ) : null}
    </Sheet>
  )
}

function AddAssetSheet({
  wallet,
  onClose,
}: {
  wallet: Wallet
  onClose: () => void
}) {
  const assets = useAssets()
  const qc = useQueryClient()
  const toast = useToast()
  const held = new Set(
    wallet.accounts.filter((a) => !a.archived).map((a) => a.assetCode),
  )
  const options = (assets.data ?? []).filter(
    (a) =>
      !held.has(a.code) && (wallet.type === "crypto" || a.kind !== "crypto"),
  )
  const [code, setCode] = useState("")
  const [balance, setBalance] = useState("")
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      unwrap(
        await api.POST("/api/wallets/{id}/accounts", {
          params: { path: { id: wallet.id } },
          body: {
            assetCode: code || (options[0]?.code ?? ""),
            openingBalance: balance || undefined,
          },
        }),
      )
      void qc.invalidateQueries({ queryKey: ["wallet", wallet.id] })
      void qc.invalidateQueries({ queryKey: ["wallets"] })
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
      title={wallet.type === "crypto" ? "Add token" : "Add currency"}
    >
      <form onSubmit={submit} className="space-y-3">
        <Select
          value={code}
          onChange={(e) => setCode(e.target.value)}
          aria-label="Asset"
        >
          {options.map((a) => (
            <option key={a.id} value={a.code}>
              {a.code} — {a.name}
            </option>
          ))}
        </Select>
        <Field label="Current balance">
          <Input
            inputMode="decimal"
            value={balance}
            onChange={(e) => setBalance(e.target.value)}
            placeholder="0"
            className="num"
          />
        </Field>
        <p className="text-[13px] text-faint">
          Missing a token? Add it under More → Assets.
        </p>
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          loading={busy}
        >
          Add
        </Button>
      </form>
    </Sheet>
  )
}

/** Set the real balance; the difference becomes an adjustment. */
function ReconcileSheet({
  account,
  onClose,
}: {
  account: Account
  onClose: () => void
}) {
  const save = useSaveTransaction()
  const toast = useToast()
  const [value, setValue] = useState(account.balance)
  const delta = Number(value) - Number(account.balance)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!Number.isFinite(delta) || delta === 0) return onClose()
    // Compute the delta exactly from decimal strings to avoid float drift.
    const exact = subtractDecimal(
      value.trim(),
      account.balance,
      account.decimals,
    )
    try {
      await save.mutateAsync({
        input: {
          kind: "adjustment",
          accountId: account.id,
          amount: exact,
          description: "Balance correction",
        },
      })
      toast.show(`${account.assetCode} balance updated`)
      onClose()
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    }
  }
  return (
    <Sheet open onClose={onClose} title={`Set ${account.assetCode} balance`}>
      <form onSubmit={submit} className="space-y-3">
        <Field label="Actual balance right now">
          <Input
            autoFocus
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="num text-lg"
          />
        </Field>
        <p className="num text-sm text-muted">
          {Number.isFinite(delta) && delta !== 0
            ? `Adds an adjustment of ${delta > 0 ? "+" : ""}${money(delta, account.assetCode)}`
            : "Matches the current balance"}
        </p>
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          loading={save.isPending}
        >
          Update balance
        </Button>
      </form>
    </Sheet>
  )
}

/** a - b on decimal strings, exact (bigint atomic units). */
function subtractDecimal(a: string, b: string, decimals: number): string {
  const x = parseAmount(a, decimals, { round: true }) ?? 0n
  const y = parseAmount(b, decimals, { round: true }) ?? 0n
  return toDecimalString(x - y, decimals)
}
