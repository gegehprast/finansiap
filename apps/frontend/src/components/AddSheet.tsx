import {
  ArrowLeftRight,
  Camera,
  ClipboardPaste,
  FileUp,
  Minus,
  Plus,
  Sparkles,
} from "lucide-react"
import { type FormEvent, type RefObject, useRef, useState } from "react"
import { useUi } from "@/components/app-state"
import { cx, Sheet, Spinner, useToast } from "@/components/ui"
import { api, errorMessage, unwrap } from "@/lib/api"
import { ScanCancelled } from "@/lib/crop"
import { timeZone } from "@/lib/format"
import {
  DuplicateScanError,
  extractTransfer,
  looksLikeReceiptText,
  type ScanSource,
  uploadScan,
} from "@/lib/scan"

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
      if (e instanceof ScanCancelled) return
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
  const field = useRef<HTMLDivElement>(null)
  const clear = () => {
    if (field.current) field.current.textContent = ""
    setText("")
  }

  // One-tap paste needs the async clipboard, which browsers only expose over
  // HTTPS. Over plain HTTP the field's own long-press Paste is the way in.
  const canReadClipboard =
    window.isSecureContext && typeof navigator.clipboard?.read === "function"
  const pasteFromClipboard = async () => {
    try {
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
      if (files.length) return void scan.start({ files, source: "paste" })
      if (looksLikeReceiptText(clipText))
        return void scan.start({ text: clipText, source: "paste" })
      const flat = clipText.replace(/\s+/g, " ").trim()
      if (!flat) return toast.show("The clipboard is empty")
      if (field.current) field.current.textContent = flat
      setText(flat)
    } catch {
      toast.show(
        "Couldn't read the clipboard. Allow it, or long-press the field and Paste.",
        {
          tone: "error",
        },
      )
    }
  }

  const quick = async (e?: FormEvent) => {
    e?.preventDefault()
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
        clear()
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

  return (
    <Sheet open={ui.addOpen} onClose={ui.closeAdd} title="Add">
      {pickers.inputs}
      <form onSubmit={quick} className="relative">
        <QuickField
          fieldRef={field}
          onChange={setText}
          onSubmit={() => void quick()}
          onFiles={(files) => void scan.start({ files, source: "paste" })}
          onReceiptText={(t) => void scan.start({ text: t, source: "paste" })}
          twoButtons={canReadClipboard}
        />
        {canReadClipboard ? (
          <button
            type="button"
            aria-label="Paste from clipboard"
            onClick={() => void pasteFromClipboard()}
            disabled={scan.busy}
            className="absolute top-2 right-12 flex size-9 items-center justify-center rounded-xl text-muted transition hover:bg-surface-2 hover:text-ink disabled:opacity-50"
          >
            <ClipboardPaste className="size-4" />
          </button>
        ) : null}
        <button
          type="submit"
          aria-label="Parse"
          className="absolute top-2 right-2 flex size-9 items-center justify-center rounded-xl bg-accent text-white dark:text-[#0b1a13]"
        >
          {parsing ? (
            <Spinner className="size-4" />
          ) : (
            <Sparkles className="size-4" />
          )}
        </button>
      </form>
      <p className="mt-1.5 px-1 text-[13px] text-faint">
        Amount, wallet, and what it was: "500rb bca to gopay", "+10jt salary".
        Or paste a receipt (image or text) here to read it.
      </p>

      <div className="mt-5 grid grid-cols-2 gap-2">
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
      </div>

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

/**
 * The quick-add field. It is a contenteditable rather than an <input>: phone
 * browsers only offer "Paste" in a text input when the clipboard holds text,
 * while an editable area also takes images. Typing works as in a one-line
 * input (Enter submits). A pasted image, or pasted text that looks like a
 * receipt, is handed off to be read; anything else is pasted as plain text.
 */
function QuickField({
  fieldRef,
  onChange,
  onSubmit,
  onFiles,
  onReceiptText,
  twoButtons,
}: {
  twoButtons?: boolean
  fieldRef: RefObject<HTMLDivElement | null>
  onChange: (text: string) => void
  onSubmit: () => void
  onFiles: (files: File[]) => void
  onReceiptText: (text: string) => void
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <input> can't receive pasted images on phones
    <div
      ref={fieldRef}
      role="textbox"
      tabIndex={0}
      aria-label="Quick add, or paste a receipt"
      aria-multiline="false"
      contentEditable
      suppressContentEditableWarning
      enterKeyHint="go"
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      data-placeholder="coffee 35k gopay"
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          onSubmit()
        }
      }}
      onInput={(e) => {
        const el = e.currentTarget
        // Leftover <br> / images (e.g. from a drop) would hide the placeholder.
        if (!el.innerText.trim() || el.querySelector("img")) {
          const text = el.innerText.trim() ? el.innerText : ""
          el.textContent = text
        }
        onChange(el.innerText.replace(/\s+/g, " "))
      }}
      onPaste={(e) => {
        e.preventDefault()
        const data = extractTransfer(e.clipboardData)
        if (!data) return
        if (data.files.length) return onFiles(data.files)
        const text = data.text ?? ""
        if (looksLikeReceiptText(text)) return onReceiptText(text)
        const flat = text.replace(/\s+/g, " ")
        // insertText keeps the caret and undo history.
        if (!document.execCommand("insertText", false, flat)) {
          e.currentTarget.textContent += flat
        }
        onChange(e.currentTarget.innerText.replace(/\s+/g, " "))
      }}
      className={cx(
        "min-h-13 w-full rounded-2xl border border-line bg-surface py-3 pl-4 text-[17px] leading-7 break-words outline-none empty:before:pointer-events-none empty:before:text-faint empty:before:content-[attr(data-placeholder)] focus:border-accent focus:ring-2 focus:ring-accent/20",
        twoButtons ? "pr-23" : "pr-13",
      )}
    />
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
