import { useQueryClient } from "@tanstack/react-query"
import { Home, List, Plus, Settings, Wallet } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Link, Redirect, Route, Switch, useLocation } from "wouter"
import { AddSheet, useFilePickers, useStartScan } from "@/components/AddSheet"
import { UiProvider, useUi } from "@/components/app-state"
import { CropHost } from "@/components/CropHost"
import { EditorSheet } from "@/components/EditorSheet"
import { ScanSheet } from "@/components/ScanSheet"
import { TxDetailSheet } from "@/components/TxDetailSheet"
import { cx, Spinner, ToastProvider, useToast } from "@/components/ui"
import { getToken, onTokenChange } from "@/lib/api"
import { useMe, useWallets } from "@/lib/queries"
import { onReceiptEvent, startRealtime } from "@/lib/realtime"
import { extractTransfer, looksLikeReceiptText } from "@/lib/scan"
import { ActivityPage } from "@/pages/ActivityPage"
import { AuthPage } from "@/pages/AuthPage"
import { HomePage } from "@/pages/HomePage"
import { MerchantsPage } from "@/pages/MerchantsPage"
import {
  AdminPage,
  AssetsPage,
  BudgetsPage,
  CategoriesPage,
  DeletedPage,
  ModelPage,
  MorePage,
  ProfilePage,
  RecurringPage,
  ScansPage,
} from "@/pages/MorePages"
import { ReportsPage } from "@/pages/ReportsPage"
import { WalletDetailPage } from "@/pages/WalletDetailPage"
import { WalletsPage } from "@/pages/WalletsPage"

export default function App() {
  const [token, setTokenState] = useState(getToken())
  useEffect(() => onTokenChange(setTokenState), [])
  return (
    <ToastProvider>
      {token ? (
        <UiProvider>
          <Shell />
        </UiProvider>
      ) : (
        <AuthPage />
      )}
    </ToastProvider>
  )
}

function Shell() {
  const me = useMe()
  const qc = useQueryClient()
  useEffect(() => startRealtime(qc), [qc])
  useScanNotifications()
  useGlobalPasteAndDrop()
  useSharedFiles()
  useShortcuts()

  if (me.isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner className="size-6 text-accent" />
      </div>
    )
  }

  return (
    <div className="mx-auto min-h-dvh max-w-xl">
      <main className="pt-safe px-4 pb-28">
        <Switch>
          <Route path="/" component={HomePage} />
          <Route path="/activity" component={ActivityPage} />
          <Route path="/wallets" component={WalletsPage} />
          <Route path="/wallets/archived" component={ArchivedWallets} />
          <Route path="/wallets/:id" component={WalletDetailPage} />
          <Route path="/reports" component={ReportsPage} />
          <Route path="/more" component={MorePage} />
          <Route path="/more/profile" component={ProfilePage} />
          <Route path="/more/budgets" component={BudgetsPage} />
          <Route path="/more/recurring" component={RecurringPage} />
          <Route path="/more/categories" component={CategoriesPage} />
          <Route path="/more/merchants" component={MerchantsPage} />
          <Route path="/more/assets" component={AssetsPage} />
          <Route path="/more/scans" component={ScansPage} />
          <Route path="/more/deleted" component={DeletedPage} />
          <Route path="/more/model" component={ModelPage} />
          <Route path="/more/admin" component={AdminPage} />
          <Route>
            <Redirect to="/" />
          </Route>
        </Switch>
      </main>
      <BottomNav />
      <DropOverlay />
      <AddSheet />
      <EditorSheet />
      <ScanSheet />
      <CropHost />
      <TxDetailSheet />
    </div>
  )
}

function ArchivedWallets() {
  const wallets = useWallets({ archived: true })
  const archived = (wallets.data ?? []).filter((w) => w.archived)
  return (
    <div className="space-y-4 pt-2">
      <h1 className="text-2xl font-semibold">Archived</h1>
      {archived.length === 0 ? (
        <p className="text-muted">Nothing archived.</p>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
          {archived.map((w) => (
            <li key={w.id}>
              <Link
                href={`/wallets/${w.id}`}
                className="block px-4 py-3 font-medium hover:bg-surface-2"
              >
                {w.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

function BottomNav() {
  const ui = useUi()
  const [location] = useLocation()
  const scan = useStartScan()
  const pickers = useFilePickers(
    (files, source) => void scan.start({ files, source }),
  )
  const longPress = useRef(false)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelHold = () => {
    if (holdTimer.current) clearTimeout(holdTimer.current)
    holdTimer.current = null
  }

  const item = (href: string, label: string, icon: React.ReactNode) => {
    const active = href === "/" ? location === "/" : location.startsWith(href)
    return (
      <Link
        href={href}
        className={cx(
          "flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[11px] font-medium transition [&_svg]:size-[22px]",
          active ? "text-accent" : "text-muted hover:text-ink",
        )}
        aria-current={active ? "page" : undefined}
      >
        {icon}
        {label}
      </Link>
    )
  }

  return (
    <nav className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg/90 backdrop-blur">
      {pickers.inputs}
      <div className="mx-auto flex max-w-xl items-center px-2 pt-1">
        {item("/", "Home", <Home />)}
        {item("/activity", "Activity", <List />)}
        <div className="flex flex-1 justify-center">
          <button
            type="button"
            aria-label="Add (hold for camera)"
            title="Add — hold to open the camera"
            // Open on click (not pointerup): on touchscreens a click follows
            // pointerup and would land on the just-opened sheet's backdrop,
            // closing it again. Holding marks a long-press; the click that
            // ends it opens the camera (a click may open a file picker).
            onPointerDown={() => {
              longPress.current = false
              if (holdTimer.current) clearTimeout(holdTimer.current)
              holdTimer.current = setTimeout(() => {
                longPress.current = true
                navigator.vibrate?.(15)
              }, 450)
            }}
            onPointerUp={cancelHold}
            onPointerLeave={cancelHold}
            onPointerCancel={cancelHold}
            onClick={() => {
              if (longPress.current) {
                longPress.current = false
                pickers.openCamera()
              } else {
                ui.openAdd()
              }
            }}
            onContextMenu={(e) => e.preventDefault()}
            style={{ WebkitTouchCallout: "none" }}
            className="-mt-5 flex size-14 select-none items-center justify-center rounded-2xl bg-accent text-white shadow-lg shadow-accent/30 transition active:scale-95 dark:text-[#0b1a13]"
          >
            {scan.busy ? (
              <Spinner className="size-6" />
            ) : (
              <Plus className="size-7" />
            )}
          </button>
        </div>
        {item("/wallets", "Wallets", <Wallet />)}
        {item("/more", "More", <Settings />)}
      </div>
    </nav>
  )
}

// ---------------------------------------------------------------------------
// Global behaviours
// ---------------------------------------------------------------------------

/** Toast when a scan finishes while its sheet isn't open. */
function useScanNotifications() {
  const ui = useUi()
  const toast = useToast()
  const openRef = useRef(ui.scanId)
  openRef.current = ui.scanId
  useEffect(
    () =>
      onReceiptEvent((e) => {
        if (openRef.current === e.receiptId) return
        if (e.status === "ready") {
          toast.show(e.docType === "balance" ? "Balances read" : "Scan ready", {
            action: { label: "Review", run: () => ui.openScan(e.receiptId) },
            duration: 10000,
          })
        } else if (e.status === "failed") {
          toast.show("Couldn't read a scan", {
            tone: "error",
            action: { label: "Open", run: () => ui.openScan(e.receiptId) },
          })
        }
      }),
    [toast, ui],
  )
}

function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return (
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.isContentEditable)
  )
}

/** Paste a receipt anywhere (outside text fields) to scan it. */
function useGlobalPasteAndDrop() {
  const scan = useStartScan()
  const startRef = useRef(scan.start)
  startRef.current = scan.start
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isEditable(e.target)) return
      const data = extractTransfer(e.clipboardData)
      if (!data) return
      if (
        data.files.length === 0 &&
        !(data.text && looksLikeReceiptText(data.text))
      )
        return
      e.preventDefault()
      void startRef.current({
        files: data.files,
        text: data.text ?? undefined,
        source: "paste",
      })
    }
    document.addEventListener("paste", onPaste)
    return () => document.removeEventListener("paste", onPaste)
  }, [])
}

function DropOverlay() {
  const scan = useStartScan()
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)
  useEffect(() => {
    const hasFiles = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types ?? []).includes("Files")
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth.current++
      setDragging(true)
    }
    const leave = () => {
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setDragging(false)
    }
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault()
    }
    const drop = (e: DragEvent) => {
      depth.current = 0
      setDragging(false)
      const data = extractTransfer(e.dataTransfer)
      if (!data || data.files.length === 0) return
      e.preventDefault()
      void scan.start({ files: data.files, source: "upload" })
    }
    window.addEventListener("dragenter", enter)
    window.addEventListener("dragleave", leave)
    window.addEventListener("dragover", over)
    window.addEventListener("drop", drop)
    return () => {
      window.removeEventListener("dragenter", enter)
      window.removeEventListener("dragleave", leave)
      window.removeEventListener("dragover", over)
      window.removeEventListener("drop", drop)
    }
  }, [scan])
  if (!dragging) return null
  return (
    <div className="pointer-events-none fixed inset-4 z-[70] flex items-center justify-center rounded-3xl border-4 border-dashed border-accent bg-accent-soft/80 text-lg font-semibold text-accent">
      Drop to scan
    </div>
  )
}

/** Files shared into the PWA (Web Share Target) are parked by the service worker. */
function useSharedFiles() {
  const scan = useStartScan()
  const [, navigate] = useLocation()
  const done = useRef(false)
  useEffect(() => {
    if (done.current || !new URLSearchParams(location.search).has("shared"))
      return
    done.current = true
    navigate("/", { replace: true })
    void (async () => {
      try {
        const cache = await caches.open("fa-share-target")
        const keys = await cache.keys()
        const files: File[] = []
        let text = ""
        for (const req of keys) {
          const res = await cache.match(req)
          if (!res) continue
          const name = decodeURIComponent(
            new URL(req.url).pathname.split("/").pop() ?? "shared",
          )
          if (name === "text") text = await res.text()
          else
            files.push(
              new File([await res.blob()], name, {
                type: res.headers.get("content-type") ?? "",
              }),
            )
          await cache.delete(req)
        }
        if (files.length || text.trim())
          await scan.start({ files, text, source: "share" })
      } catch {
        // nothing shared / caches unavailable
      }
    })()
  }, [scan, navigate])
}

function useShortcuts() {
  const ui = useUi()
  const [, navigate] = useLocation()
  // Home-screen shortcut: /?add=1
  useEffect(() => {
    if (new URLSearchParams(location.search).has("add")) {
      navigate("/", { replace: true })
      ui.openAdd()
    }
  }, [ui, navigate])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditable(e.target) || e.altKey || e.metaKey || e.ctrlKey) return
      if (e.key === "n" || e.key === "+") {
        e.preventDefault()
        ui.openAdd()
      }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [ui])
}
