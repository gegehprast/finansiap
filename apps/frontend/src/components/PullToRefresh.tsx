import { RefreshCw } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { cx } from "@/components/ui"

/** How far (px) to pull before letting go refreshes. */
const THRESHOLD = 72
const MAX = 120

/**
 * Pull down at the top of the page to refresh. Only when the page is
 * scrolled to the top and no sheet or dialog is open.
 */
export function PullToRefresh({
  enabled,
  onRefresh,
}: {
  enabled: boolean
  onRefresh: () => Promise<unknown>
}) {
  const [pull, setPull] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const state = useRef({ startY: 0, startX: 0, active: false, pull: 0 })
  const busy = useRef(false)

  useEffect(() => {
    if (!enabled) return
    const s = state.current
    const onStart = (e: TouchEvent) => {
      s.active = false
      s.pull = 0
      if (busy.current || e.touches.length !== 1) return
      if (window.scrollY > 0) return
      if (document.querySelector('[role="dialog"]')) return
      const t = e.touches[0]
      if (!t) return
      s.startY = t.clientY
      s.startX = t.clientX
      s.active = true
    }
    const onMove = (e: TouchEvent) => {
      if (!s.active) return
      const t = e.touches[0]
      if (!t) return
      const dy = t.clientY - s.startY
      const dx = Math.abs(t.clientX - s.startX)
      if (dy <= 0 || window.scrollY > 0 || dx > dy) {
        if (s.pull) {
          s.pull = 0
          setPull(0)
        }
        if (dy < 0 || dx > dy) s.active = false
        return
      }
      // Resistance: the indicator moves at half the finger's speed.
      s.pull = Math.min(MAX, dy * 0.5)
      setPull(s.pull)
      if (e.cancelable) e.preventDefault()
    }
    const onEnd = () => {
      if (!s.active) return
      s.active = false
      const pulled = s.pull
      s.pull = 0
      if (pulled < THRESHOLD) {
        setPull(0)
        return
      }
      busy.current = true
      setRefreshing(true)
      setPull(THRESHOLD)
      const started = Date.now()
      void onRefresh()
        .catch(() => undefined)
        .then(async () => {
          // Long enough to see that something happened.
          const left = 500 - (Date.now() - started)
          if (left > 0) await new Promise((r) => setTimeout(r, left))
          busy.current = false
          setRefreshing(false)
          setPull(0)
        })
    }
    window.addEventListener("touchstart", onStart, { passive: true })
    window.addEventListener("touchmove", onMove, { passive: false })
    window.addEventListener("touchend", onEnd)
    window.addEventListener("touchcancel", onEnd)
    return () => {
      window.removeEventListener("touchstart", onStart)
      window.removeEventListener("touchmove", onMove)
      window.removeEventListener("touchend", onEnd)
      window.removeEventListener("touchcancel", onEnd)
    }
  }, [enabled, onRefresh])

  if (!pull && !refreshing) return null
  const ready = pull >= THRESHOLD
  return (
    <div
      aria-live="polite"
      className={cx(
        "pt-safe pointer-events-none fixed inset-x-0 top-0 z-40 flex justify-center",
        !state.current.active && "transition-transform duration-200",
      )}
      style={{ transform: `translateY(${pull - 8}px)` }}
    >
      <div
        className={cx(
          "flex size-10 items-center justify-center rounded-full bg-surface shadow-md ring-1 ring-line",
          ready || refreshing ? "text-accent" : "text-muted",
        )}
      >
        <RefreshCw
          className={cx("size-5", refreshing && "animate-spin")}
          style={
            refreshing ? undefined : { transform: `rotate(${pull * 3}deg)` }
          }
        />
        <span className="sr-only">
          {refreshing ? "Refreshing" : ready ? "Release to refresh" : ""}
        </span>
      </div>
    </div>
  )
}
