import { Maximize2, RotateCw, Sparkles, X } from "lucide-react"
import {
  type PointerEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { createPortal } from "react-dom"
import {
  Button,
  cx,
  lockPageScroll,
  Spinner,
  useBackToClose,
} from "@/components/ui"
import {
  type CropRect,
  cropRequest,
  rotateRect,
  subscribeCrop,
  suggestCrop,
  WHOLE,
} from "@/lib/crop"
import { loadImage } from "@/lib/scan"

/** Smallest crop, as a share of the image side. */
const MIN = 0.05
const PREVIEW_EDGE = 1600

type Mode = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw"

interface Loaded {
  url: string
  width: number
  height: number
  suggested: CropRect | null
}

/** Decode once (upright, as the upload will be) into a preview + suggestion. */
async function loadPreview(file: File): Promise<Loaded> {
  const img = await loadImage(file)
  try {
    const scale = Math.min(1, PREVIEW_EDGE / Math.max(img.width, img.height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(img.width * scale))
    canvas.height = Math.max(1, Math.round(img.height * scale))
    canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((r) =>
      canvas.toBlob(r, "image/jpeg", 0.85),
    )
    if (!blob) throw new Error("Could not show this image")
    return {
      url: URL.createObjectURL(blob),
      width: img.width,
      height: img.height,
      suggested: suggestCrop(img),
    }
  } finally {
    if ("close" in img) img.close()
  }
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v))

function resize(start: CropRect, mode: Mode, dx: number, dy: number) {
  if (mode === "move") {
    return {
      ...start,
      x: clamp(start.x + dx, 0, 1 - start.w),
      y: clamp(start.y + dy, 0, 1 - start.h),
    }
  }
  let left = start.x
  let top = start.y
  let right = start.x + start.w
  let bottom = start.y + start.h
  if (mode.includes("w")) left = clamp(left + dx, 0, right - MIN)
  if (mode.includes("e")) right = clamp(right + dx, left + MIN, 1)
  if (mode.includes("n")) top = clamp(top + dy, 0, bottom - MIN)
  if (mode.includes("s")) bottom = clamp(bottom + dy, top + MIN, 1)
  return { x: left, y: top, w: right - left, h: bottom - top }
}

const isWhole = (c: CropRect) =>
  c.x < 0.005 && c.y < 0.005 && c.w > 0.99 && c.h > 0.99

/**
 * Full-screen crop step for every photo before it's uploaded (camera, file,
 * paste, share, added parts). Starts on the detected receipt paper, or the
 * whole photo; drag the box, its edges or corners. One photo at a time.
 */
export function CropHost() {
  const request = useSyncExternalStore(subscribeCrop, cropRequest)
  if (!request) return null
  return (
    <Cropper
      key={request.files.map((f) => `${f.name}:${f.size}`).join("|")}
      files={request.files}
      onDone={request.resolve}
    />
  )
}

function Cropper({
  files,
  onDone,
}: {
  files: File[]
  onDone: (crops: CropRect[] | null) => void
}) {
  const [index, setIndex] = useState(0)
  const [crops, setCrops] = useState<CropRect[]>([])
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [crop, setCrop] = useState<CropRect>(WHOLE)
  /** Quarter turns clockwise; the crop is in the turned frame. */
  const [turns, setTurns] = useState(0)
  const area = useRef<HTMLDivElement>(null)
  const [areaSize, setAreaSize] = useState({ w: 0, h: 0 })
  const drag = useRef<{
    mode: Mode
    start: CropRect
    x: number
    y: number
  } | null>(null)
  const [dragging, setDragging] = useState(false)

  const cancel = () => onDone(null)
  useBackToClose(true, cancel)

  useEffect(() => {
    const unlock = lockPageScroll()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDone(null)
    }
    document.addEventListener("keydown", onKey)
    return () => {
      unlock()
      document.removeEventListener("keydown", onKey)
    }
  }, [onDone])

  useEffect(() => {
    const file = files[index]
    if (!file) return
    let url: string | null = null
    let stale = false
    setLoaded(null)
    setError(null)
    setTurns(0)
    loadPreview(file).then(
      (l) => {
        url = l.url
        if (stale) return URL.revokeObjectURL(l.url)
        setLoaded(l)
        setCrop(l.suggested ?? WHOLE)
      },
      () => {
        if (!stale) setError("Can't show this image here; it's used whole.")
      },
    )
    return () => {
      stale = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [files, index])

  useEffect(() => {
    const el = area.current
    if (!el) return
    const ro = new ResizeObserver(() =>
      setAreaSize({ w: el.clientWidth, h: el.clientHeight }),
    )
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Image box: the (turned) photo fitted into the free area.
  const sideways = turns % 2 === 1
  const turnedW = loaded ? (sideways ? loaded.height : loaded.width) : 0
  const turnedH = loaded ? (sideways ? loaded.width : loaded.height) : 0
  const fit = loaded ? Math.min(areaSize.w / turnedW, areaSize.h / turnedH) : 0
  const boxW = turnedW * fit
  const boxH = turnedH * fit

  const begin = (mode: Mode) => (e: PointerEvent<HTMLElement>) => {
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { mode, start: crop, x: e.clientX, y: e.clientY }
    setDragging(true)
  }
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || !boxW || !boxH) return
    setCrop(
      resize(
        d.start,
        d.mode,
        (e.clientX - d.x) / boxW,
        (e.clientY - d.y) / boxH,
      ),
    )
  }
  const end = () => {
    drag.current = null
    setDragging(false)
  }
  const handlers = (mode: Mode) => ({
    onPointerDown: begin(mode),
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: end,
  })

  const next = () => {
    const all = [...crops]
    all[index] = error ? WHOLE : { ...crop, rotate: turns * 90 }
    if (index + 1 < files.length) {
      setCrops(all)
      setIndex(index + 1)
    } else {
      onDone(all)
    }
  }

  const last = index + 1 >= files.length
  const pct = (v: number) => `${v * 100}%`
  const suggested = loaded?.suggested
    ? rotateRect(loaded.suggested, turns)
    : null
  const rotate = () => {
    setTurns((t) => (t + 1) % 4)
    setCrop((c) => rotateRect(c, 1))
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Crop photo"
      className="animate-fade fixed inset-0 z-70 flex flex-col bg-black text-white"
    >
      <div className="pt-safe flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">Crop to the receipt</p>
          <p className="text-[12px] text-white/60">
            {files.length > 1 ? `Photo ${index + 1} of ${files.length} · ` : ""}
            Drag the corners or edges
          </p>
        </div>
        <button
          type="button"
          aria-label="Rotate 90°"
          disabled={!loaded}
          onClick={rotate}
          className="flex size-11 items-center justify-center rounded-full bg-white/10 disabled:opacity-40"
        >
          <RotateCw className="size-5" />
        </button>
        <button
          type="button"
          aria-label="Cancel"
          onClick={cancel}
          className="flex size-11 items-center justify-center rounded-full bg-white/10"
        >
          <X className="size-5" />
        </button>
      </div>

      <div
        ref={area}
        className="relative mx-6 my-4 flex min-h-0 flex-1 items-center justify-center"
      >
        {error ? (
          <p className="px-6 text-center text-sm text-white/70">{error}</p>
        ) : !loaded ? (
          <Spinner className="size-8 text-white/70" />
        ) : (
          <div
            className="relative touch-none select-none"
            style={{ width: boxW, height: boxH }}
          >
            <img
              src={loaded.url}
              alt="Scan to crop"
              draggable={false}
              className="absolute top-1/2 left-1/2 block max-w-none"
              style={{
                width: loaded.width * fit,
                height: loaded.height * fit,
                transform: `translate(-50%, -50%) rotate(${turns * 90}deg)`,
              }}
            />
            {/* Dim everything outside the crop. */}
            <div className="pointer-events-none absolute inset-0">
              <div
                className="absolute inset-x-0 top-0 bg-black/60"
                style={{ height: pct(crop.y) }}
              />
              <div
                className="absolute inset-x-0 bottom-0 bg-black/60"
                style={{ height: pct(1 - crop.y - crop.h) }}
              />
              <div
                className="absolute left-0 bg-black/60"
                style={{
                  top: pct(crop.y),
                  height: pct(crop.h),
                  width: pct(crop.x),
                }}
              />
              <div
                className="absolute right-0 bg-black/60"
                style={{
                  top: pct(crop.y),
                  height: pct(crop.h),
                  width: pct(1 - crop.x - crop.w),
                }}
              />
            </div>
            <div
              className="absolute cursor-move border-2 border-white"
              style={{
                left: pct(crop.x),
                top: pct(crop.y),
                width: pct(crop.w),
                height: pct(crop.h),
              }}
              {...handlers("move")}
            >
              {dragging ? (
                <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                  {Array.from({ length: 9 }, (_, i) => (
                    <div key={i} className="border border-white/25" />
                  ))}
                </div>
              ) : null}
              {(["n", "s", "e", "w"] as const).map((m) => (
                <span
                  key={m}
                  aria-hidden
                  className={cx(
                    "absolute flex items-center justify-center",
                    m === "n" && "inset-x-6 -top-5 h-10 cursor-ns-resize",
                    m === "s" && "inset-x-6 -bottom-5 h-10 cursor-ns-resize",
                    m === "e" && "inset-y-6 -right-5 w-10 cursor-ew-resize",
                    m === "w" && "inset-y-6 -left-5 w-10 cursor-ew-resize",
                  )}
                  {...handlers(m)}
                >
                  <span
                    className={cx(
                      "rounded-full bg-white shadow",
                      m === "n" || m === "s" ? "h-1.5 w-8" : "h-8 w-1.5",
                    )}
                  />
                </span>
              ))}
              {(["nw", "ne", "sw", "se"] as const).map((m) => (
                <span
                  key={m}
                  aria-hidden
                  className={cx(
                    "absolute flex size-11 items-center justify-center",
                    m[0] === "n" ? "-top-5.5" : "-bottom-5.5",
                    m[1] === "w" ? "-left-5.5" : "-right-5.5",
                    m === "nw" || m === "se"
                      ? "cursor-nwse-resize"
                      : "cursor-nesw-resize",
                  )}
                  {...handlers(m)}
                >
                  <span className="size-4 rounded-full border-2 border-black/40 bg-white shadow" />
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="pb-safe flex flex-wrap items-center gap-2 px-4 pt-1 pb-4">
        <Button
          size="sm"
          variant="ghost"
          className="w-auto text-white"
          disabled={!loaded || isWhole(crop)}
          onClick={() => setCrop(WHOLE)}
        >
          <Maximize2 className="size-4" /> Whole
        </Button>

        {suggested ? (
          <Button
            size="sm"
            variant="ghost"
            className="w-auto text-white"
            onClick={() => setCrop(suggested)}
          >
            <Sparkles className="size-4" /> Suggested
          </Button>
        ) : null}
        <Button
          variant="primary"
          className="ml-auto w-auto px-5"
          disabled={!loaded && !error}
          onClick={next}
        >
          {last ? (files.length > 1 ? "Use photos" : "Use photo") : "Next"}
        </Button>
      </div>
    </div>,
    document.body,
  )
}
