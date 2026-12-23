import { X } from "lucide-react"
import {
  type ButtonHTMLAttributes,
  createContext,
  type InputHTMLAttributes,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SelectHTMLAttributes,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ")
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

type Variant = "primary" | "secondary" | "ghost" | "danger" | "warn"

const VARIANTS: Record<Variant, string> = {
  primary:
    "bg-accent text-white dark:text-[#0b1a13] hover:brightness-105 active:brightness-95",
  secondary:
    "bg-surface-2 text-ink hover:brightness-[0.98] active:brightness-95",
  ghost: "text-ink hover:bg-surface-2",
  danger: "text-neg hover:bg-surface-2",
  warn: "bg-warn-soft text-warn hover:brightness-[0.98]",
}

export function Button({
  variant = "secondary",
  size = "md",
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant
  size?: "sm" | "md" | "lg"
  loading?: boolean
}) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || loading}
      className={cx(
        "inline-flex select-none items-center justify-center gap-2 rounded-xl font-medium transition disabled:opacity-50",
        size === "sm" && "h-8 px-3 text-sm",
        size === "md" && "h-11 px-4",
        size === "lg" && "h-13 px-5 text-[17px]",
        VARIANTS[variant],
        className,
      )}
    >
      {loading ? <Spinner className="size-4" /> : null}
      {children}
    </button>
  )
}

export function IconButton({
  label,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cx(
        "inline-flex size-10 items-center justify-center rounded-full text-muted transition hover:bg-surface-2 hover:text-ink",
        className,
      )}
    >
      {children}
    </button>
  )
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cx("animate-spin", className ?? "size-5")}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeOpacity="0.2"
        strokeWidth="3"
      />
      <path
        d="M21 12a9 9 0 0 0-9-9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  )
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export function Field({
  label,
  hint,
  flagged,
  error,
  children,
  className,
}: {
  label?: string
  hint?: ReactNode
  flagged?: boolean
  error?: string | null
  children: ReactNode
  className?: string
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed as children
    <label className={cx("block", className)}>
      {label ? (
        <span className="mb-1 flex items-center gap-1.5 text-[13px] font-medium text-muted">
          {label}
          {flagged ? (
            <span className="rounded bg-warn-soft px-1.5 py-px text-[11px] font-semibold text-warn">
              check
            </span>
          ) : null}
        </span>
      ) : null}
      {children}
      {error ? (
        <span className="mt-1 block text-[13px] text-neg">{error}</span>
      ) : null}
      {hint && !error ? (
        <span className="mt-1 block text-[13px] text-faint">{hint}</span>
      ) : null}
    </label>
  )
}

const inputBase =
  "rounded-xl border bg-surface px-3 text-ink outline-none transition placeholder:text-faint focus:border-accent focus:ring-2 focus:ring-accent/20"

/**
 * Full width by default, unless the caller sizes the control itself
 * (w-32, flex-1…). Both classes together would leave the winner to CSS
 * order, which squashed side-by-side fields.
 */
function sizing(className: string | undefined): string {
  return className && /(^|\s)(w-|flex-|basis-)/.test(className)
    ? "min-w-0"
    : "w-full"
}

export function Input({
  flagged,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { flagged?: boolean }) {
  return (
    <input
      {...rest}
      className={cx(
        inputBase,
        sizing(className),
        "h-11",
        flagged ? "border-warn bg-warn-soft/40" : "border-line",
        className,
      )}
    />
  )
}

export function Select({
  flagged,
  className,
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { flagged?: boolean }) {
  return (
    <select
      {...rest}
      className={cx(
        inputBase,
        sizing(className),
        "h-11 appearance-none bg-size-[16px] bg-position-[right_0.75rem_center] bg-no-repeat pr-9",
        "bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%239a9e9a' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")]",
        flagged ? "border-warn bg-warn-soft/40" : "border-line",
        className,
      )}
    >
      {children}
    </select>
  )
}

export function Textarea({
  className,
  ...rest
}: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...rest}
      className={cx(
        inputBase,
        sizing(className),
        "min-h-20 border-line py-2",
        className,
      )}
    />
  )
}

/** Segmented control. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
}: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (v: T) => void
  className?: string
}) {
  return (
    <div
      className={cx("flex rounded-xl bg-surface-2 p-1", className)}
      role="tablist"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
          className={cx(
            "h-9 flex-1 rounded-lg text-sm font-medium transition",
            o.value === value
              ? "bg-surface text-ink shadow-sm"
              : "text-muted hover:text-ink",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Chip({
  active,
  children,
  onClick,
  className,
}: {
  active?: boolean
  children: ReactNode
  onClick?: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm transition",
        active
          ? "border-accent bg-accent-soft font-medium text-accent"
          : "border-line bg-surface text-ink hover:bg-surface-2",
        className,
      )}
    >
      {children}
    </button>
  )
}

/** On/off row: a label (and a line of detail) with a switch on the right. */
export function Switch({
  checked,
  onChange,
  label,
  detail,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: ReactNode
  detail?: ReactNode
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-left"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        {detail ? (
          <span className="block text-[13px] text-muted">{detail}</span>
        ) : null}
      </span>
      <span
        aria-hidden
        className={cx(
          "relative h-6 w-10 shrink-0 rounded-full transition",
          checked ? "bg-accent" : "bg-surface-2 ring-1 ring-line",
        )}
      >
        <span
          className={cx(
            "absolute top-0.5 size-5 rounded-full bg-white shadow transition-all",
            checked ? "left-4.5" : "left-0.5",
          )}
        />
      </span>
    </button>
  )
}

export function Card({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cx("rounded-2xl border border-line bg-surface", className)}>
      {children}
    </div>
  )
}

export function Empty({
  icon,
  title,
  children,
}: {
  icon?: ReactNode
  title: string
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      {icon ? <div className="mb-3 text-faint">{icon}</div> : null}
      <p className="font-medium">{title}</p>
      {children ? (
        <div className="mt-1 text-sm text-muted">{children}</div>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Sheet (bottom sheet on mobile, centered panel on desktop)
// ---------------------------------------------------------------------------

/**
 * Page scroll lock shared by every open sheet. Counted, so sheets opened on
 * top of each other can close in any order: the page unlocks only when the
 * last one closes. (Saving and restoring the previous overflow value could
 * "restore" a locked page and leave it unscrollable.)
 */
let scrollLocks = 0

export function lockPageScroll(): () => void {
  scrollLocks++
  document.body.style.overflow = "hidden"
  let released = false
  return () => {
    if (released) return
    released = true
    scrollLocks = Math.max(0, scrollLocks - 1)
    if (scrollLocks === 0) document.body.style.overflow = ""
  }
}

// ---------------------------------------------------------------------------
// Back button closes the top sheet
// ---------------------------------------------------------------------------
//
// Each open sheet adds a history entry (same URL, `sheetLevel` in its state).
// Back pops it, and the popstate handler closes every sheet above the new
// level. Closing a sheet any other way (X, backdrop, Save) removes its entry
// with history.back(); that pop is ignored, and a sheet opening meanwhile
// waits for it so the two don't race.

interface SheetEntry {
  level: number
  close: () => void
  popped: boolean
}
const sheetStack: SheetEntry[] = []
let ignoredPops = 0
let backDone: Promise<void> | null = null
let resolveBack: (() => void) | null = null

const sheetLevel = (): number => {
  const state: unknown = window.history.state
  return state && typeof state === "object" && "sheetLevel" in state
    ? Number((state as { sheetLevel: unknown }).sheetLevel) || 0
    : 0
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    if (ignoredPops > 0) {
      ignoredPops--
      if (ignoredPops === 0) {
        resolveBack?.()
        backDone = null
        resolveBack = null
      }
      return
    }
    const level = sheetLevel()
    for (let top = sheetStack.at(-1); top && top.level > level; ) {
      sheetStack.pop()
      top.popped = true
      top.close()
      top = sheetStack.at(-1)
    }
  })
}

export function useBackToClose(open: boolean, onClose: () => void): void {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    if (!open) return
    let cancelled = false
    let entry: SheetEntry | null = null
    const push = () => {
      if (cancelled) return
      entry = {
        level: (sheetStack.at(-1)?.level ?? sheetLevel()) + 1,
        close: () => onCloseRef.current(),
        popped: false,
      }
      const state: unknown = window.history.state
      window.history.pushState(
        {
          ...(state && typeof state === "object" ? state : {}),
          sheetLevel: entry.level,
        },
        "",
      )
      sheetStack.push(entry)
    }
    if (backDone) void backDone.then(push)
    else push()
    return () => {
      cancelled = true
      const e = entry
      if (!e || e.popped) return
      const i = sheetStack.indexOf(e)
      if (i >= 0) sheetStack.splice(i, 1)
      // Only step back if our entry is still the current one (a link inside
      // the sheet may have navigated away; going back would undo that).
      if (sheetLevel() !== e.level) return
      ignoredPops++
      if (!backDone)
        backDone = new Promise((r) => {
          resolveBack = r
        })
      window.history.back()
    }
  }, [open])
}

/**
 * Drag a sheet down by its handle/title row to close it. Past a quarter of
 * its height (at most 120 px), or flicked down, it closes; otherwise it
 * springs back. Presses on buttons in the row (Close) aren't drags.
 */
function useSheetDrag(
  panel: RefObject<HTMLDivElement | null>,
  backdrop: RefObject<HTMLButtonElement | null>,
  onClose: () => void,
) {
  const start = useRef<{ y: number; t: number; id: number } | null>(null)
  const move = (dy: number, animate: boolean) => {
    const el = panel.current
    if (!el) return
    const ease = animate ? "0.2s cubic-bezier(0.2, 0.8, 0.2, 1)" : "none"
    el.style.transition = animate ? `transform ${ease}` : "none"
    el.style.transform = dy ? `translateY(${dy}px)` : ""
    if (backdrop.current) {
      backdrop.current.style.transition = animate ? `opacity ${ease}` : "none"
      backdrop.current.style.opacity = String(
        Math.max(0, 1 - dy / el.offsetHeight),
      )
    }
  }
  return {
    onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
      if ((e.target as Element).closest("button")) return
      start.current = { y: e.clientY, t: e.timeStamp, id: e.pointerId }
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
      if (start.current?.id !== e.pointerId) return
      move(Math.max(0, e.clientY - start.current.y), false)
    },
    onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
      const from = start.current
      start.current = null
      if (!from || from.id !== e.pointerId || !panel.current) return
      const dy = Math.max(0, e.clientY - from.y)
      const speed = dy / Math.max(1, e.timeStamp - from.t) // px per ms
      const height = panel.current.offsetHeight
      if (dy > Math.min(120, height / 4) || (dy > 20 && speed > 0.5)) {
        move(height, true)
        setTimeout(() => {
          onClose()
          // Still here (the owner kept it open)? Put it back.
          requestAnimationFrame(() => move(0, false))
        }, 180)
      } else {
        move(0, true)
      }
    },
    onPointerCancel() {
      start.current = null
      move(0, true)
    },
  }
}

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean
  onClose: () => void
  title?: ReactNode
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  const panel = useRef<HTMLDivElement>(null)
  const backdrop = useRef<HTMLButtonElement>(null)
  const drag = useSheetDrag(panel, backdrop, onClose)
  useBackToClose(open, onClose)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    document.addEventListener("keydown", onKey)
    const unlock = lockPageScroll()
    return () => {
      document.removeEventListener("keydown", onKey)
      unlock()
    }
  }, [open, onClose])

  if (!open) return null
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <button
        ref={backdrop}
        type="button"
        aria-label="Close"
        className="animate-fade absolute inset-0 bg-black/40 backdrop-blur-[1px]"
        onClick={onClose}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        className={cx(
          "animate-sheet relative flex max-h-[92dvh] w-full flex-col rounded-t-3xl bg-bg shadow-2xl sm:rounded-3xl",
          wide ? "sm:max-w-2xl" : "sm:max-w-lg",
        )}
      >
        <div
          className="flex touch-none items-center gap-2 px-5 pt-3 pb-2 select-none"
          {...drag}
        >
          <div className="absolute top-2 left-1/2 h-1 w-10 -translate-x-1/2 rounded-full bg-line sm:hidden" />
          <div className="min-w-0 flex-1 pt-2 text-[17px] font-semibold">
            {title}
          </div>
          <IconButton label="Close" onClick={onClose} className="-mr-2">
            <X className="size-5" />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">
          {children}
        </div>
        {footer ? (
          <div className="pb-safe border-t border-line px-5 pt-3">{footer}</div>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}

// ---------------------------------------------------------------------------
// Toasts (with optional action, e.g. Undo)
// ---------------------------------------------------------------------------

interface Toast {
  id: number
  message: string
  tone: "default" | "error"
  action?: { label: string; run: () => void }
}

interface ToastApi {
  show: (
    message: string,
    options?: {
      tone?: Toast["tone"]
      action?: Toast["action"]
      duration?: number
    },
  ) => void
}

const ToastContext = createContext<ToastApi>({ show: () => undefined })

export function useToast(): ToastApi {
  return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(1)

  const dismiss = useCallback(
    (id: number) => setToasts((t) => t.filter((x) => x.id !== id)),
    [],
  )

  const show = useCallback<ToastApi["show"]>(
    (message, options = {}) => {
      const id = nextId.current++
      setToasts((t) => [
        ...t.slice(-2),
        {
          id,
          message,
          tone: options.tone ?? "default",
          action: options.action,
        },
      ])
      setTimeout(
        () => dismiss(id),
        options.duration ?? (options.action ? 6000 : 3500),
      )
    },
    [dismiss],
  )

  return (
    <ToastContext.Provider value={{ show }}>
      {children}
      {createPortal(
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-60 flex flex-col items-center gap-2 px-4 sm:bottom-6">
          {toasts.map((t) => (
            <output
              key={t.id}
              className={cx(
                "animate-fade pointer-events-auto flex max-w-md items-center gap-3 rounded-2xl px-4 py-3 text-sm shadow-lg",
                t.tone === "error" ? "bg-neg text-white" : "bg-ink text-bg",
              )}
            >
              <span className="flex-1">{t.message}</span>
              {t.action ? (
                <button
                  type="button"
                  className="font-semibold underline-offset-2 hover:underline"
                  onClick={() => {
                    t.action?.run()
                    dismiss(t.id)
                  }}
                >
                  {t.action.label}
                </button>
              ) : null}
            </output>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  )
}
