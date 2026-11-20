import {
  ArrowLeftRight,
  Camera,
  ClipboardPaste,
  FileUp,
  Minus,
  Plus,
  Sparkles,
} from "lucide-react"
import { type FormEvent, useRef, useState } from "react"
import { useUi } from "@/components/app-state"
import { Button, Sheet, Spinner, Textarea, useToast } from "@/components/ui"
import { api, errorMessage, unwrap } from "@/lib/api"
import { timeZone } from "@/lib/format"
import { DuplicateScanError, type ScanSource, uploadScan } from "@/lib/scan"

/** Hook for starting a scan from anywhere; handles duplicates with a confirm. */
export function useStartScan() {
  const ui = useUi()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const start = async (input: {
    files?: File[]
    text?: string
    source: ScanSource
    hintWalletId?: string | null
  }) => {
    setBusy(true)
    try {
      const receipt = await uploadScan(input)
      ui.openScan(receipt.id)
    } catch (e) {
      if (e instanceof DuplicateScanError) {
        toast.show("You already scanned this", {
          action: { label: "Open it", run: () => ui.openScan(e.receiptId) },
          duration: 8000,
        })
      } else {
        toast.show(errorMessage(e), { tone: "error" })
      }
    } finally {
      setBusy(false)
    }
  }
  return { start, busy }
}

/** Hidden file inputs for camera / upload, reusable by any button. */
export function useFilePickers(
  onFiles: (files: File[], source: ScanSource) => void,
) {
  const camera = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const inputs = (
    <>
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ""
          if (files.length) onFiles(files, "camera")
        }}
      />
      <input
        ref={upload}
        type="file"
        accept="image/*,application/pdf,.pdf,text/plain,.txt,.html,.eml"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ""
          if (files.length) onFiles(files, "upload")
        }}
      />
    </>
  )
  return {
    inputs,
    openCamera: () => camera.current?.click(),
    openUpload: () => upload.current?.click(),
  }
}

export function AddSheet() {
  const ui = useUi()
  const toast = useToast()
  const scan = useStartScan()
  const pickers = useFilePickers(
    (files, source) => void scan.start({ files, source }),
  )
  const [text, setText] = useState("")
  const [parsing, setParsing] = useState(false)
  const [pasteBox, setPasteBox] = useState(false)
  const [pasteText, setPasteText] = useState("")

  const quick = async (e: FormEvent) => {
    e.preventDefault()
    const value = text.trim()
    if (!value) return
    setParsing(true)
    try {
      const { draft } = unwrap(
        await api.POST("/api/quick-parse", {
          body: { text: value, tz: timeZone },
        }),
      )
      if (draft) {
        setText("")
        ui.openEditor({ mode: "create", draft, origin: "quick" })
      } else {
        toast.show("Couldn't find an amount — ask the model instead?", {
          action: {
            label: "Ask AI",
            run: () => void scan.start({ text: value, source: "text" }),
          },
        })
      }
    } catch (err) {
      toast.show(errorMessage(err), { tone: "error" })
    } finally {
      setParsing(false)
    }
  }

  const paste = async () => {
    // Try the async clipboard (images + text); fall back to a paste box.
    try {
      if (navigator.clipboard && "read" in navigator.clipboard) {
        const items = await navigator.clipboard.read()
        const files: File[] = []
        let clipText = ""
        for (const item of items) {
          const imageType = item.types.find((t) => t.startsWith("image/"))
          if (imageType) {
            const blob = await item.getType(imageType)
            files.push(new File([blob], "pasted.png", { type: imageType }))
          } else if (item.types.includes("text/plain")) {
            clipText += await (await item.getType("text/plain")).text()
          }
        }
        if (files.length || clipText.trim()) {
          await scan.start({ files, text: clipText, source: "paste" })
          return
        }
      }
    } catch {
      // permission denied / unsupported
    }
    setPasteBox(true)
  }

  return (
    <Sheet open={ui.addOpen} onClose={ui.closeAdd} title="Add">
      {pickers.inputs}
      <form onSubmit={quick} className="relative">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="coffee 35k gopay"
          aria-label="Quick add"
          autoComplete="off"
          enterKeyHint="go"
          className="h-13 w-full rounded-2xl border border-line bg-surface px-4 pr-12 text-[17px] outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
        />
        <button
          type="submit"
          aria-label="Parse"
          className="absolute top-1/2 right-2 flex size-9 -translate-y-1/2 items-center justify-center rounded-xl bg-accent text-white dark:text-[#0b1a13]"
        >
          {parsing ? (
            <Spinner className="size-4" />
          ) : (
            <Sparkles className="size-4" />
          )}
        </button>
      </form>
      <p className="mt-1.5 px-1 text-[13px] text-faint">
        Amount, wallet, and what it was. "500rb bca to gopay", "+10jt salary".
      </p>

      <div className="mt-5 grid grid-cols-3 gap-2">
        <BigAction
          icon={<Camera />}
          label="Camera"
          onClick={pickers.openCamera}
          busy={scan.busy}
        />
        <BigAction
          icon={<FileUp />}
          label="Photo / PDF"
          onClick={pickers.openUpload}
          busy={scan.busy}
        />
        <BigAction
          icon={<ClipboardPaste />}
          label="Paste"
          onClick={() => void paste()}
          busy={scan.busy}
        />
      </div>

      {pasteBox ? (
        <div className="mt-4 space-y-2">
          <Textarea
            autoFocus
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files)
              if (files.length) {
                e.preventDefault()
                void scan.start({ files, source: "paste" })
              }
            }}
            placeholder="Paste the receipt, email or transfer confirmation here"
            rows={5}
          />
          <Button
            variant="primary"
            className="w-full"
            disabled={!pasteText.trim()}
            loading={scan.busy}
            onClick={() =>
              void scan
                .start({ text: pasteText, source: "paste" })
                .then(() => setPasteText(""))
            }
          >
            Read it
          </Button>
        </div>
      ) : null}

      <div className="mt-5 grid grid-cols-3 gap-2">
        <BigAction
          icon={<Minus />}
          label="Expense"
          onClick={() => ui.openEditor({ mode: "create", kind: "expense" })}
        />
        <BigAction
          icon={<Plus />}
          label="Income"
          onClick={() => ui.openEditor({ mode: "create", kind: "income" })}
        />
        <BigAction
          icon={<ArrowLeftRight />}
          label="Transfer"
          onClick={() => ui.openEditor({ mode: "create", kind: "transfer" })}
        />
      </div>
      <p className="mt-4 mb-1 text-center text-[13px] text-faint">
        Tip: paste or drop a receipt anywhere in the app.
      </p>
    </Sheet>
  )
}

function BigAction({
  icon,
  label,
  onClick,
  busy,
}: {
  icon: React.ReactNode
  label: string
  onClick: () => void
  busy?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="flex h-20 flex-col items-center justify-center gap-1.5 rounded-2xl border border-line bg-surface text-sm font-medium transition hover:bg-surface-2 disabled:opacity-50 [&_svg]:size-5 [&_svg]:text-accent"
    >
      {busy ? <Spinner className="size-5 text-accent" /> : icon}
      {label}
    </button>
  )
}
