import {
  WALLET_TYPE_LABELS,
  WALLET_TYPES,
  type WalletType,
} from "@finansiap/shared"
import { useQueryClient } from "@tanstack/react-query"
import { ChevronRight, Plus, Users, X } from "lucide-react"
import { type FormEvent, useState } from "react"
import { Link, useLocation } from "wouter"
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
  Textarea,
  useToast,
} from "@/components/ui"
import { api, errorMessage, unwrap, type Wallet } from "@/lib/api"
import { money } from "@/lib/format"
import {
  useAssets,
  useDisplayCurrency,
  useMe,
  useSummary,
  useWallets,
} from "@/lib/queries"

export const WALLET_ICONS: Record<WalletType, string> = {
  cash: "💵",
  bank: "🏦",
  ewallet: "📱",
  crypto: "🪙",
  credit: "💳",
  loan: "🧾",
  other: "👛",
}

export function WalletsPage() {
  const wallets = useWallets()
  const summary = useSummary(new Date())
  const me = useMe()
  const [adding, setAdding] = useState(false)
  const code = summary.data?.currency ?? me.data?.displayCurrency ?? "USD"

  const byType = new Map<WalletType, Wallet[]>()
  for (const w of wallets.data ?? []) {
    byType.set(w.type, [...(byType.get(w.type) ?? []), w])
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between pt-2">
        <div>
          <h1 className="text-2xl font-semibold">Wallets</h1>
          {summary.data ? (
            <p className="num text-sm text-muted">
              {money(summary.data.netWorth, code)} total
            </p>
          ) : null}
        </div>
        <Button variant="primary" size="sm" onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Wallet
        </Button>
      </div>

      {wallets.isSuccess && wallets.data.length === 0 ? (
        <Card>
          <Empty title="No wallets yet">
            Add your cash, bank accounts, e-wallets and crypto addresses.
          </Empty>
          <div className="px-4 pb-4">
            <Button
              variant="primary"
              className="w-full"
              onClick={() => setAdding(true)}
            >
              Add your first wallet
            </Button>
          </div>
        </Card>
      ) : null}

      {WALLET_TYPES.filter((t) => byType.has(t)).map((type) => (
        <section key={type}>
          <h2 className="mb-1 px-1 text-[13px] font-semibold text-muted">
            {WALLET_TYPE_LABELS[type]}
          </h2>
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
            {byType.get(type)?.map((w) => (
              <WalletRow key={w.id} wallet={w} />
            ))}
          </ul>
        </section>
      ))}

      <Link
        href="/wallets/archived"
        className="block text-center text-sm text-muted hover:text-ink"
      >
        Archived wallets
      </Link>

      <AddWalletSheet open={adding} onClose={() => setAdding(false)} />
    </div>
  )
}

function WalletRow({ wallet }: { wallet: Wallet }) {
  const display = useDisplayCurrency()
  const single = wallet.accounts.length === 1 ? wallet.accounts[0] : null
  return (
    <li>
      <Link
        href={`/wallets/${wallet.id}`}
        className="flex items-center gap-3 px-3 py-3 transition hover:bg-surface-2"
      >
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xl"
          aria-hidden
        >
          {wallet.icon ?? WALLET_ICONS[wallet.type]}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium">{wallet.name}</span>
            {wallet.memberCount > 1 ? (
              <Users className="size-3.5 text-faint" aria-label="Shared" />
            ) : null}
          </span>
          <span className="block truncate text-[13px] text-muted">
            {single
              ? (wallet.institution ?? single.assetName)
              : wallet.accounts
                  .map(
                    (a) =>
                      `${money(a.balance, a.assetCode, { compact: true })}`,
                  )
                  .join(" · ")}
          </span>
        </span>
        <span className="num text-right font-medium">
          {single
            ? money(single.balance, single.assetCode)
            : display.format(wallet.totalUsd)}
        </span>
        <ChevronRight className="size-4 text-faint" />
      </Link>
    </li>
  )
}

export function AddWalletSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const me = useMe()
  const assets = useAssets()
  const qc = useQueryClient()
  const toast = useToast()
  const [, navigate] = useLocation()
  const [type, setType] = useState<WalletType>("bank")
  const [name, setName] = useState("")
  const [institution, setInstitution] = useState("")
  const [address, setAddress] = useState("")
  const [network, setNetwork] = useState("")
  const [last4, setLast4] = useState("")
  const [note, setNote] = useState("")
  const [holdings, setHoldings] = useState<
    Array<{ assetCode: string; openingBalance: string }>
  >([])
  const [busy, setBusy] = useState(false)

  const defaultCode = me.data?.displayCurrency ?? "USD"
  const rows = holdings.length
    ? holdings
    : [
        {
          assetCode: type === "crypto" ? "USDC" : defaultCode,
          openingBalance: "",
        },
      ]

  const reset = () => {
    setName("")
    setInstitution("")
    setAddress("")
    setNetwork("")
    setLast4("")
    setNote("")
    setHoldings([])
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const wallet = unwrap(
        await api.POST("/api/wallets", {
          body: {
            name: name.trim(),
            type,
            institution: institution.trim() || null,
            address: address.trim() || null,
            network: network.trim() || null,
            cardLast4: last4
              .split(/[\s,]+/)
              .map((s) => s.trim())
              .filter((s) => /^\d{4}$/.test(s)),
            note: note.trim() || null,
            holdings: rows.map((h) => ({
              assetCode: h.assetCode,
              openingBalance: h.openingBalance.trim() || undefined,
            })),
          },
        }),
      )
      void qc.invalidateQueries({ queryKey: ["wallets"] })
      void qc.invalidateQueries({ queryKey: ["summary"] })
      toast.show(`${wallet.name} added`)
      reset()
      onClose()
      navigate(`/wallets/${wallet.id}`)
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    } finally {
      setBusy(false)
    }
  }

  const assetOptions = (assets.data ?? []).filter((a) =>
    type === "crypto" ? true : a.kind !== "crypto",
  )

  return (
    <Sheet open={open} onClose={onClose} title="New wallet">
      <form onSubmit={submit} className="space-y-4">
        <div className="scrollbar-none -mx-5 flex gap-1.5 overflow-x-auto px-5">
          {WALLET_TYPES.map((t) => (
            <Chip key={t} active={type === t} onClick={() => setType(t)}>
              {WALLET_ICONS[t]} {WALLET_TYPE_LABELS[t]}
            </Chip>
          ))}
        </div>
        <Field label="Name">
          <Input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={PLACEHOLDERS[type]}
            autoFocus
          />
        </Field>
        {type === "crypto" ? (
          <>
            <Field
              label="Address"
              hint="Just a label — nothing is read from or sent to the chain."
            >
              <Input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="0x… / bc1… (optional)"
                className="font-mono text-sm"
              />
            </Field>
            <Field label="Network">
              <Input
                value={network}
                onChange={(e) => setNetwork(e.target.value)}
                placeholder="ethereum, base, solana… (optional)"
              />
            </Field>
          </>
        ) : type !== "cash" ? (
          <>
            <Field label="Bank / provider">
              <Input
                value={institution}
                onChange={(e) => setInstitution(e.target.value)}
                placeholder="BCA, GoPay, Chase… (optional)"
              />
            </Field>
            <Field
              label="Card or account last 4 digits"
              hint="Lets scans match receipts like “VISA ••4421” to this wallet."
            >
              <Input
                value={last4}
                onChange={(e) => setLast4(e.target.value)}
                inputMode="numeric"
                placeholder="4421, 9012"
              />
            </Field>
          </>
        ) : null}

        <div>
          <span className="mb-1 block text-[13px] font-medium text-muted">
            {type === "crypto"
              ? "Tokens & current balances"
              : "Currency & current balance"}
          </span>
          <div className="space-y-2">
            {rows.map((h, i) => (
              <div key={i} className="flex gap-2">
                <Select
                  value={h.assetCode}
                  onChange={(e) =>
                    setHoldings(
                      rows.map((r, j) =>
                        j === i ? { ...r, assetCode: e.target.value } : r,
                      ),
                    )
                  }
                  className="w-32 shrink-0"
                  aria-label="Asset"
                >
                  {assetOptions.map((a) => (
                    <option key={a.id} value={a.code}>
                      {a.code}
                    </option>
                  ))}
                </Select>
                <Input
                  inputMode="decimal"
                  value={h.openingBalance}
                  onChange={(e) =>
                    setHoldings(
                      rows.map((r, j) =>
                        j === i ? { ...r, openingBalance: e.target.value } : r,
                      ),
                    )
                  }
                  placeholder="Balance now (0)"
                  className="num"
                  aria-label="Opening balance"
                />
                {rows.length > 1 ? (
                  <button
                    type="button"
                    aria-label="Remove"
                    onClick={() => setHoldings(rows.filter((_, j) => j !== i))}
                    className="px-1 text-faint hover:text-neg"
                  >
                    <X className="size-4" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() =>
              setHoldings([
                ...rows,
                {
                  assetCode: type === "crypto" ? "ETH" : defaultCode,
                  openingBalance: "",
                },
              ])
            }
            className="mt-2 flex items-center gap-1 text-sm font-medium text-accent"
          >
            <Plus className="size-4" />{" "}
            {type === "crypto" ? "Another token" : "Another currency"}
          </button>
        </div>

        <Field label="Note">
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="Optional"
          />
        </Field>

        <Button
          type="submit"
          variant="primary"
          size="lg"
          className={cx("w-full")}
          loading={busy}
          disabled={!name.trim()}
        >
          Add wallet
        </Button>
      </form>
    </Sheet>
  )
}

const PLACEHOLDERS: Record<WalletType, string> = {
  cash: "Cash",
  bank: "BCA Tahapan",
  ewallet: "GoPay",
  crypto: "Ledger – ETH",
  credit: "Visa Platinum",
  loan: "Car loan",
  other: "Savings jar",
}
