import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Wallet } from "lucide-react"
import { type FormEvent, useState } from "react"
import { Button, Field, Input, Select } from "@/components/ui"
import { api, errorMessage, setToken, unwrap } from "@/lib/api"

const CURRENCIES = [
  "USD",
  "IDR",
  "EUR",
  "GBP",
  "SGD",
  "MYR",
  "JPY",
  "AUD",
  "CAD",
  "INR",
  "THB",
  "PHP",
  "VND",
  "KRW",
  "CNY",
]

function guessCurrency(): string {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region
    const map: Record<string, string> = {
      ID: "IDR",
      US: "USD",
      GB: "GBP",
      SG: "SGD",
      MY: "MYR",
      JP: "JPY",
      AU: "AUD",
      CA: "CAD",
      IN: "INR",
      TH: "THB",
      PH: "PHP",
      VN: "VND",
      KR: "KRW",
      CN: "CNY",
      DE: "EUR",
      FR: "EUR",
      NL: "EUR",
      ES: "EUR",
      IT: "EUR",
    }
    return (region && map[region]) || "USD"
  } catch {
    return "USD"
  }
}

export function AuthPage() {
  const qc = useQueryClient()
  const status = useQuery({
    queryKey: ["auth-status"],
    queryFn: async () => unwrap(await api.GET("/auth/status")),
  })
  const inviteFromUrl = new URLSearchParams(location.search).get("invite") ?? ""
  const firstRun = status.data && !status.data.hasUsers
  const [mode, setMode] = useState<"login" | "register">(
    inviteFromUrl ? "register" : "login",
  )
  const register = firstRun || mode === "register"

  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [name, setName] = useState("")
  const [invite, setInvite] = useState(inviteFromUrl)
  const [currency, setCurrency] = useState(guessCurrency)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const res = register
        ? unwrap(
            await api.POST("/auth/register", {
              body: {
                email,
                password,
                name: name || undefined,
                inviteCode: invite || undefined,
                displayCurrency: currency,
              },
            }),
          )
        : unwrap(await api.POST("/auth/login", { body: { email, password } }))
      setToken(res.token)
      qc.setQueryData(["me"], res.user)
      history.replaceState(null, "", "/")
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pt-safe mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6 py-10">
      <div className="mb-8 flex items-center gap-3">
        <span className="flex size-11 items-center justify-center rounded-2xl bg-accent text-white dark:text-[#0b1a13]">
          <Wallet className="size-6" />
        </span>
        <div>
          <h1 className="text-xl font-semibold">Finansiap</h1>
          <p className="text-sm text-muted">
            {firstRun
              ? "Create the admin account to get started."
              : register
                ? "Create your account."
                : "Welcome back."}
          </p>
        </div>
      </div>
      <form onSubmit={submit} className="space-y-3">
        {register ? (
          <Field label="Name">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
            />
          </Field>
        ) : null}
        <Field label="Email">
          <Input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
          />
        </Field>
        <Field
          label="Password"
          hint={register ? "At least 8 characters" : undefined}
        >
          <Input
            type="password"
            required
            minLength={register ? 8 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={register ? "new-password" : "current-password"}
          />
        </Field>
        {register ? (
          <>
            <Field label="Main currency" hint="You can change it any time.">
              <Select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {CURRENCIES.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </Field>
            {!firstRun && !status.data?.signupOpen ? (
              <Field label="Invite code">
                <Input
                  required
                  value={invite}
                  onChange={(e) => setInvite(e.target.value)}
                  autoComplete="off"
                />
              </Field>
            ) : null}
          </>
        ) : null}
        {error ? (
          <p className="rounded-xl bg-neg/10 px-3 py-2 text-sm text-neg">
            {error}
          </p>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full"
          loading={busy}
        >
          {register ? "Create account" : "Sign in"}
        </Button>
      </form>
      {!firstRun ? (
        <button
          type="button"
          onClick={() => setMode(register ? "login" : "register")}
          className="mt-4 text-sm text-muted hover:text-ink"
        >
          {register
            ? "Have an account? Sign in"
            : "New here? Create an account"}
        </button>
      ) : null}
    </div>
  )
}
