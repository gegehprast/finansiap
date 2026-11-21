import { X } from "lucide-react"
import {
  type PointerEvent,
  useEffect,
  useRef,
  useState,
  type WheelEvent,
} from "react"
import { createPortal } from "react-dom"
import { lockPageScroll, useBackToClose } from "@/components/ui"

const MIN = 1
const MAX = 6
const DOUBLE_TAP_SCALE = 2.5

interface View {
  s: number
  x: number
  y: number
}

/**
 * Full-screen image viewer: pinch to zoom, drag to pan, double-tap (or
 * double-click) to toggle zoom, mouse wheel on desktop. Back / Esc / × close.
 */
export function ImageViewer({
  src,
  alt,
  open,
  onClose,
}: {
  src: string
  alt: string
  open: boolean
  onClose: () => void
}) {
  useBackToClose(open, onClose)
  const box = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 })
  const viewRef = useRef(view)
  viewRef.current = view
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{
    view: View
    mid: { x: number; y: number }
    dist: number
  } | null>(null)
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null)
  const moved = useRef(false)

  useEffect(() => {
    if (!open) return
    setView({ s: 1, x: 0, y: 0 })
    const unlock = lockPageScroll()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    document.addEventListener("keydown", onKey)
    return () => {
      unlock()
      document.removeEventListener("keydown", onKey)
    }
  }, [open, onClose])

  /** Keep the zoomed image from drifting off-screen. */
  const clamp = (v: View): View => {
    const el = box.current
    const s = Math.min(MAX, Math.max(MIN, v.s))
    if (!el || s === 1) return { s, x: 0, y: 0 }
    const maxX = ((s - 1) * el.clientWidth) / 2
    const maxY = ((s - 1) * el.clientHeight) / 2
    return {
      s,
      x: Math.min(maxX, Math.max(-maxX, v.x)),
      y: Math.min(maxY, Math.max(-maxY, v.y)),
    }
  }

  /** Scale to `s`, keeping the image point under (px, py) where it is. */
  const zoomAt = (from: View, s: number, px: number, py: number): View => {
    const el = box.current
    if (!el) return from
    const rect = el.getBoundingClientRect()
    const qx = px - (rect.left + rect.width / 2)
    const qy = py - (rect.top + rect.height / 2)
    const next = Math.min(MAX, Math.max(MIN, s))
    const k = next / from.s
    return clamp({
      s: next,
      x: qx - (qx - from.x) * k,
      y: qy - (qy - from.y) * k,
    })
  }

  const startGesture = () => {
    const pts = [...pointers.current.values()]
    const [a, b] = pts
    if (!a) {
      gesture.current = null
      return
    }
    gesture.current = {
      view: viewRef.current,
      mid: b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a,
      dist: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0,
    }
  }

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // synthetic or already-released pointer
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    moved.current = false
    startGesture()
  }

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    if (!g) return
    const pts = [...pointers.current.values()]
    const [a, b] = pts
    if (!a) return
    if (b && g.dist > 0) {
      // Pinch: scale by the finger spread, around the starting midpoint,
      // and follow the midpoint as it moves.
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const scaled = zoomAt(
        g.view,
        g.view.s * (Math.hypot(a.x - b.x, a.y - b.y) / g.dist),
        g.mid.x,
        g.mid.y,
      )
      setView(
        clamp({
          ...scaled,
          x: scaled.x + mid.x - g.mid.x,
          y: scaled.y + mid.y - g.mid.y,
        }),
      )
      moved.current = true
    } else if (!b) {
      const dx = a.x - g.mid.x
      const dy = a.y - g.mid.y
      if (Math.abs(dx) + Math.abs(dy) > 6) moved.current = true
      if (g.view.s > 1)
        setView(clamp({ ...g.view, x: g.view.x + dx, y: g.view.y + dy }))
    }
  }

  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    const wasTap = pointers.current.size === 1 && !moved.current
    pointers.current.delete(e.pointerId)
    startGesture()
    if (!wasTap) return
    const now = Date.now()
    const prev = lastTap.current
    if (
      prev &&
      now - prev.t < 320 &&
      Math.hypot(prev.x - e.clientX, prev.y - e.clientY) < 30
    ) {
      lastTap.current = null
      const v = viewRef.current
      setView(
        v.s > 1
          ? { s: 1, x: 0, y: 0 }
          : zoomAt(v, DOUBLE_TAP_SCALE, e.clientX, e.clientY),
      )
    } else {
      lastTap.current = { t: now, x: e.clientX, y: e.clientY }
    }
  }

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    const v = viewRef.current
    setView(zoomAt(v, v.s * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY))
  }

  if (!open) return null
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      className="animate-fade fixed inset-0 z-60 bg-black"
    >
      <div
        ref={box}
        className="absolute inset-0 flex touch-none items-center justify-center overflow-hidden select-none"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onWheel={onWheel}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          className="max-h-full max-w-full object-contain"
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`,
            transition: pointers.current.size
              ? "none"
              : "transform 150ms ease-out",
          }}
        />
      </div>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="pt-safe absolute top-3 right-3 flex size-11 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur"
      >
        <X className="size-5" />
      </button>
      {view.s === 1 ? (
        <p className="pointer-events-none absolute inset-x-0 bottom-6 text-center text-[13px] text-white/60">
          Pinch or double-tap to zoom
        </p>
      ) : null}
    </div>,
    document.body,
  )
}
