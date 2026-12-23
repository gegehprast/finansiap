import { Capacitor, registerPlugin } from "@capacitor/core"
import { Directory, Filesystem } from "@capacitor/filesystem"
import { Share } from "@capacitor/share"
import { toBase64 } from "@core/services/storage"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Download, History, Share2, ShieldAlert, Upload } from "lucide-react"
import { type FormEvent, useEffect, useRef, useState } from "react"
import {
  Button,
  Card,
  cx,
  Field,
  Input,
  Spinner,
  useToast,
} from "@/components/ui"
import { api, appFetch, appJson, errorMessage, unwrap } from "@/lib/api"
import {
  listAutoBackups,
  readAutoBackup,
  runAutoBackup,
} from "@/lib/auto-backup"
import { useInferenceStatus } from "@/lib/queries"
import { Back } from "@/pages/MorePages"

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

type Status = NonNullable<ReturnType<typeof useInferenceStatus>["data"]>

function statusLine(s: Omit<Status, "queueLength">): string {
  if (!s.configured) return "Not set up: scans wait until you add one"
  if (!s.reachable) return s.error ?? "Can't reach it"
  if (!s.modelAvailable) return `Reachable, but it has no model "${s.model}"`
  return `Ready (${s.provider === "ollama" ? "Ollama" : "OpenAI-compatible"})`
}

export function ScannerPage() {
  const qc = useQueryClient()
  const toast = useToast()
  const status = useInferenceStatus()
  const saved = useQuery({
    queryKey: ["scanner"],
    queryFn: async () => unwrap(await api.GET("/api/settings/scanner")),
  })
  const [url, setUrl] = useState("")
  const [model, setModel] = useState("")
  const [apiKey, setApiKey] = useState("")
  const [tested, setTested] = useState<Status | null>(null)
  const [busy, setBusy] = useState<"test" | "save" | "remove" | null>(null)
  const filled = useRef(false)

  useEffect(() => {
    if (filled.current || saved.data === undefined) return
    filled.current = true
    setUrl(saved.data?.url ?? "")
    setModel(saved.data?.model ?? "")
    setApiKey(saved.data?.apiKey ?? "")
  }, [saved.data])

  const body = () => ({
    url: url.trim(),
    model: model.trim(),
    apiKey: apiKey.trim() || null,
  })

  const test = async () => {
    setBusy("test")
    try {
      const s = unwrap(
        await api.POST("/api/settings/scanner/test", { body: body() }),
      )
      setTested({ ...s, queueLength: 0 })
      if (!model.trim() && s.models.length === 1) setModel(s.models[0] ?? "")
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    } finally {
      setBusy(null)
    }
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy("save")
    try {
      unwrap(
        await api.PUT("/api/settings/scanner", { body: { scanner: body() } }),
      )
      toast.show("Saved. Waiting scans are being read.")
      setTested(null)
      void qc.invalidateQueries({ queryKey: ["scanner"] })
      void qc.invalidateQueries({ queryKey: ["inference-status"] })
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    } finally {
      setBusy(null)
    }
  }

  const remove = async () => {
    setBusy("remove")
    try {
      unwrap(
        await api.PUT("/api/settings/scanner", { body: { scanner: null } }),
      )
      setUrl("")
      setModel("")
      setApiKey("")
      setTested(null)
      void qc.invalidateQueries({ queryKey: ["scanner"] })
      void qc.invalidateQueries({ queryKey: ["inference-status"] })
    } finally {
      setBusy(null)
    }
  }

  const shown = tested ?? status.data
  const ok = shown?.configured && shown.reachable && shown.modelAvailable
  const models = tested?.models ?? status.data?.models ?? []

  return (
    <div className="space-y-5">
      <Back title="Scanner" />
      <Card className="p-4 text-sm">
        {!shown ? (
          <Spinner />
        ) : (
          <p className="flex items-center gap-2">
            <span
              className={cx(
                "size-2.5 shrink-0 rounded-full",
                ok ? "bg-pos" : shown.configured ? "bg-neg" : "bg-faint",
              )}
            />
            <span>
              {tested ? "Test: " : ""}
              {statusLine(shown)}
            </span>
          </p>
        )}
        {!tested && status.data?.queueLength ? (
          <p className="mt-1 text-muted">
            {status.data.queueLength} scan(s) waiting
          </p>
        ) : null}
      </Card>

      <form onSubmit={save} className="space-y-3">
        <Card className="space-y-3 p-4">
          <Field
            label="Server address"
            hint="Ollama on your computer: http://<its address>:11434. Any OpenAI-compatible server: its URL ending in /v1."
          >
            <Input
              required
              type="url"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              placeholder="http://192.168.1.10:11434"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>
          <Field label="Model" hint="A vision model, e.g. qwen3.5:4b">
            <Input
              required
              list="scanner-models"
              autoCapitalize="off"
              autoCorrect="off"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
            <datalist id="scanner-models">
              {models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </Field>
          <Field
            label="API key (optional)"
            hint="Only for servers that need one. Not included in backups."
          >
            <Input
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="secondary"
              loading={busy === "test"}
              disabled={!url.trim() || !!busy}
              onClick={() => void test()}
            >
              Test
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={busy === "save"}
              disabled={!!busy}
            >
              Save
            </Button>
          </div>
        </Card>
      </form>

      <p className="flex gap-2 px-1 text-[13px] text-muted">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" />
        <span>
          Receipt photos are sent to this server to be read. A server on your
          own network keeps them private; a cloud service gets a copy of each
          one. Everything else stays on this phone.
        </span>
      </p>

      {saved.data ? (
        <Button
          variant="ghost"
          className="w-full text-neg"
          loading={busy === "remove"}
          onClick={() => void remove()}
        >
          Remove scanner
        </Button>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Backup & move
// ---------------------------------------------------------------------------

interface ImportResult {
  exportedAt: string
  tables: Record<string, number>
  files: number
}

type ExportMode = "save" | "share"

// Implemented in android/app/src/main/java/app/finansiap/FileSaverPlugin.java.
const FileSaver = registerPlugin<{
  save(options: {
    source: string
    name: string
    mimeType?: string
  }): Promise<{ saved: boolean; name?: string | null }>
}>("FileSaver")

/**
 * Hands a backup to the user. In the app it's written to the cache first, then
 * either saved where the user picks (Android's Save-as dialog) or shared
 * (Drive, email, another app…). In a browser it's a download.
 * Returns the saved file's name, or null if nothing was saved.
 */
async function exportFile(
  blob: Blob,
  name: string,
  mode: ExportMode,
): Promise<string | null> {
  if (Capacitor.isNativePlatform()) {
    const data = toBase64(new Uint8Array(await blob.arrayBuffer()))
    const file = await Filesystem.writeFile({
      path: name,
      data,
      directory: Directory.Cache,
    })
    if (mode === "save") {
      const result = await FileSaver.save({
        source: file.uri,
        name,
        mimeType: blob.type || "application/zip",
      })
      await Filesystem.deleteFile({ path: name, directory: Directory.Cache })
      return result.saved ? (result.name ?? name) : null
    }
    await Share.share({ title: name, files: [file.uri] })
    return null
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return name
}

export function BackupPage() {
  const qc = useQueryClient()
  const toast = useToast()
  const [busy, setBusy] = useState<ExportMode | "import" | "auto" | null>(null)
  const [done, setDone] = useState<ImportResult | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const native = Capacitor.isNativePlatform()
  const autos = useQuery({
    queryKey: ["auto-backups"],
    queryFn: listAutoBackups,
  })
  const backUpNow = async () => {
    setBusy("auto")
    await runAutoBackup(true)
    await autos.refetch()
    setBusy(null)
    toast.show("Backed up")
  }

  const exportBackup = async (mode: ExportMode) => {
    setBusy(mode)
    try {
      const res = await appFetch("/api/backup")
      if (!res.ok) throw new Error("Couldn't make the backup")
      const name =
        /filename="([^"]+)"/.exec(
          res.headers.get("content-disposition") ?? "",
        )?.[1] ?? "finansiap-backup.zip"
      const saved = await exportFile(await res.blob(), name, mode)
      if (saved && native) toast.show(`Saved ${saved}`)
    } catch (e) {
      // Closing the share sheet isn't an error.
      if (!/cancel/i.test(String(e)))
        toast.show(errorMessage(e), { tone: "error" })
    } finally {
      setBusy(null)
    }
  }

  const importBackup = async (file: File) => {
    const sure = window.confirm(
      `Replace everything on this phone with "${file.name}"?\n\nWallets, transactions, scans and settings here are overwritten. Make a backup first if you might want them.`,
    )
    if (!sure) return
    setBusy("import")
    try {
      // A way back if the import wasn't what you wanted.
      await runAutoBackup(true)
      void autos.refetch()
      const fd = new FormData()
      fd.set("file", file)
      const result = await appJson<ImportResult>("/api/backup/import", {
        method: "POST",
        body: fd,
      })
      setDone(result)
      // Everything changed: refetch it all (the engine also says so).
      void qc.invalidateQueries()
      toast.show("Backup imported")
    } catch (e) {
      toast.show(errorMessage(e), { tone: "error" })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-5">
      <Back title="Backup & move" />
      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Back up</h2>
        <p className="text-sm text-muted">
          One file with everything on this phone: wallets, transactions,
          budgets, recurring rules, merchants and receipt photos. Keep it
          somewhere safe (Drive, a computer), since the app has no other copy.
        </p>
        <div className="flex gap-2">
          <Button
            variant="primary"
            className="flex-1"
            loading={busy === "save"}
            disabled={!!busy}
            onClick={() => void exportBackup("save")}
          >
            <Download className="size-4" />{" "}
            {native ? "Save to phone" : "Export backup"}
          </Button>
          {native ? (
            <Button
              variant="secondary"
              className="flex-1"
              loading={busy === "share"}
              disabled={!!busy}
              onClick={() => void exportBackup("share")}
            >
              <Share2 className="size-4" /> Share
            </Button>
          ) : null}
        </div>
      </Card>

      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Restore or move here</h2>
        <p className="text-sm text-muted">
          Import a backup from this or another phone. It{" "}
          <strong className="text-ink">replaces</strong> everything here.
        </p>
        <input
          ref={picker}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ""
            if (file) void importBackup(file)
          }}
        />
        <Button
          variant="secondary"
          className="w-full"
          loading={busy === "import"}
          disabled={!!busy}
          onClick={() => picker.current?.click()}
        >
          <Upload className="size-4" /> Import backup
        </Button>
        {done ? (
          <p className="text-sm text-pos">
            Imported the backup from{" "}
            {new Date(done.exportedAt).toLocaleString()}:{" "}
            {done.tables.transactions ?? 0} transactions,{" "}
            {done.tables.wallets ?? 0} wallets, {done.files} photos.
          </p>
        ) : null}
      </Card>
      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Automatic backups</h2>
        <p className="text-sm text-muted">
          The app keeps its last 3 backups, made at most every 12 hours and
          before every import. If your data ever won't open, you can restore one
          from there. They're deleted with the app, so save a copy elsewhere now
          and then too.
        </p>
        {autos.data?.length ? (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {autos.data.map((b) => (
              <li key={b.path} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{b.at.toLocaleString()}</p>
                  <p className="text-xs text-faint">
                    {b.bytes < 1e6
                      ? `${Math.max(1, Math.round(b.bytes / 1e3))} KB`
                      : `${(b.bytes / 1e6).toFixed(1)} MB`}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() =>
                    void readAutoBackup(b.path).then((file) =>
                      importBackup(file),
                    )
                  }
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        ) : autos.isSuccess ? (
          <p className="text-sm text-faint">None yet.</p>
        ) : null}
        <Button
          variant="secondary"
          className="w-full"
          loading={busy === "auto"}
          disabled={!!busy}
          onClick={() => void backUpNow()}
        >
          <History className="size-4" /> Back up now
        </Button>
      </Card>
      <p className="px-1 text-[13px] text-faint">
        The scanner's API key isn't included; enter it again after moving.
      </p>
    </div>
  )
}
