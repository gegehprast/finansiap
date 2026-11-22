import { ApiError, authFetch, type Receipt } from "@/lib/api"
import { timeZone } from "@/lib/format"

/**
 * Turn whatever the user gave us (photo, screenshot, PDF, pasted text) into
 * a multipart upload. Images are downscaled on the device so uploads are fast
 * over the tailnet and the model sees a sensible resolution. PDFs are
 * rendered to images here, because the local model can't read PDFs.
 */

export type ScanSource = "camera" | "upload" | "paste" | "share" | "text"

const MAX_EDGE = 1600
const MAX_TALL_EDGE = 2400 // long receipts keep more height
const MAX_PIXELS = 1_600_000
const MAX_PDF_PAGES = 4
/** Pages per scan (the server's limit). */
export const MAX_SCAN_PAGES = 6
/**
 * Strips only help when shrinking the whole image to the size limits would
 * make it too narrow to read. A normal phone screenshot (20:9, ~850 px wide
 * once shrunk) stays one image; a long scrolling screenshot or a receipt
 * photographed small gets strips.
 */
const STRIP_MIN_ASPECT = 2.2
const MIN_READABLE_WIDTH = 800
/** Strip width: enough for receipt text, small enough to fit 1.6 MP strips. */
const STRIP_WIDTH = 1200
const MAX_STRIPS = 4

async function loadImage(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if ("createImageBitmap" in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" })
    } catch {
      // fall through (e.g. HEIC on some browsers)
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return img
  } finally {
    URL.revokeObjectURL(url)
  }
}

function canvasToJpeg(
  canvas: HTMLCanvasElement,
  quality = 0.85,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Could not encode image"))),
      "image/jpeg",
      quality,
    )
  })
}

/**
 * Find a receipt (bright paper) in a photo and return its bounds, or null
 * when there's no clear paper on a darker background (screenshots, documents
 * that fill the frame). Works on a small grayscale copy, so it's cheap.
 */
function paperBounds(
  img: ImageBitmap | HTMLImageElement,
): { x: number; y: number; w: number; h: number } | null {
  const W = 160
  const H = Math.max(1, Math.round((img.height / img.width) * W))
  const c = document.createElement("canvas")
  c.width = W
  c.height = H
  const ctx = c.getContext("2d", { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, W, H)
  const px = ctx.getImageData(0, 0, W, H).data
  const bright = (x: number, y: number) => {
    const o = (y * W + x) * 4
    return (
      0.299 * (px[o] ?? 0) +
        0.587 * (px[o + 1] ?? 0) +
        0.114 * (px[o + 2] ?? 0) >
      165
    )
  }
  /** Longest run of indices whose bright share is above `min`. */
  const run = (shares: number[], min: number) => {
    let best = { from: 0, to: -1 }
    let start = -1
    shares.forEach((v, i) => {
      if (v >= min) {
        if (start < 0) start = i
        if (i - start > best.to - best.from) best = { from: start, to: i }
      } else start = -1
    })
    return best
  }
  const cols = Array.from({ length: W }, (_, x) => {
    let n = 0
    for (let y = 0; y < H; y++) if (bright(x, y)) n++
    return n / H
  })
  const cx = run(cols, 0.45)
  const rows = Array.from({ length: H }, (_, y) => {
    let n = 0
    for (let x = cx.from; x <= cx.to; x++) if (bright(x, y)) n++
    return n / Math.max(1, cx.to - cx.from + 1)
  })
  const cy = run(rows, 0.5)
  const fw = (cx.to - cx.from + 1) / W
  const fh = (cy.to - cy.from + 1) / H
  // Only crop when the paper is clearly a part of the frame.
  if (fw < 0.2 || fh < 0.3 || (fw > 0.85 && fh > 0.85)) return null
  const sx = img.width / W
  const sy = img.height / H
  const mx = 0.03 * img.width
  const my = 0.02 * img.height
  const x = Math.max(0, cx.from * sx - mx)
  const y = Math.max(0, cy.from * sy - my)
  return {
    x,
    y,
    w: Math.min(img.width - x, (cx.to + 1) * sx + mx - x),
    h: Math.min(img.height - y, (cy.to + 1) * sy + my - y),
  }
}

/**
 * Prepare a photo for reading. A receipt photographed on a table is cropped
 * to the paper; anything much taller than wide (long receipts, long
 * screenshots) is cut into overlapping strips so the text stays sharp
 * instead of shrinking the whole image to ~1.6 MP. Returns 1..maxStrips files.
 */
export async function prepareImage(
  file: Blob,
  maxStrips = MAX_STRIPS,
): Promise<File[]> {
  const img = await loadImage(file)
  try {
    const crop = paperBounds(img) ?? {
      x: 0,
      y: 0,
      w: img.width,
      h: img.height,
    }
    const fitScale = Math.min(
      1,
      MAX_TALL_EDGE / crop.h,
      Math.sqrt(MAX_PIXELS / (crop.w * crop.h)),
    )
    const fittedWidth = crop.w * fitScale
    if (
      crop.h / crop.w <= STRIP_MIN_ASPECT ||
      fittedWidth >= Math.min(MIN_READABLE_WIDTH, crop.w) ||
      maxStrips < 2
    )
      return [await drawRegion(img, crop)]

    let width = Math.min(crop.w, STRIP_WIDTH)
    for (;;) {
      const scale = width / crop.w
      const stripH = Math.floor(MAX_PIXELS / width)
      const overlap = Math.round(stripH * 0.08)
      const total = crop.h * scale
      const n = Math.max(1, Math.ceil((total - overlap) / (stripH - overlap)))
      if (n <= maxStrips || width < 500) {
        const out: File[] = []
        for (let i = 0; i < n; i++) {
          const top = Math.min(
            i * (stripH - overlap),
            Math.max(0, total - stripH),
          )
          const h = Math.min(stripH, total - top)
          out.push(
            await drawRegion(img, {
              x: crop.x,
              y: crop.y + top / scale,
              w: crop.w,
              h: h / scale,
            }),
          )
        }
        return out
      }
      width = Math.round(width * 0.85)
    }
  } finally {
    if ("close" in img) img.close()
  }
}

/** Draw a region of the image, scaled to fit the size limits, as a JPEG. */
async function drawRegion(
  img: ImageBitmap | HTMLImageElement,
  r: { x: number; y: number; w: number; h: number },
): Promise<File> {
  const tall = r.h > r.w * 1.6
  const limit = tall ? MAX_TALL_EDGE : MAX_EDGE
  const scale = Math.min(
    1,
    limit / Math.max(r.w, r.h),
    Math.sqrt(MAX_PIXELS / (r.w * r.h)),
  )
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(r.w * scale))
  canvas.height = Math.max(1, Math.round(r.h * scale))
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Canvas not available")
  ctx.fillStyle = "#fff"
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height)
  const blob = await canvasToJpeg(canvas)
  return new File([blob], "scan.jpg", { type: "image/jpeg" })
}

async function pdfToImages(
  file: File,
): Promise<{ images: File[]; text: string }> {
  const pdfjs = await import("pdfjs-dist")
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url")
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() })
  const doc = await task.promise
  const images: File[] = []
  const texts: string[] = []
  const pages = Math.min(doc.numPages, MAX_PDF_PAGES)
  for (let i = 1; i <= pages; i++) {
    const page = await doc.getPage(i)
    const content = await page.getTextContent()
    texts.push(
      content.items
        .map((it) => ("str" in it ? it.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(2, MAX_EDGE / Math.max(base.width, base.height))
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement("canvas")
    canvas.width = Math.round(viewport.width)
    canvas.height = Math.round(viewport.height)
    await page.render({ canvas, viewport }).promise
    images.push(
      new File([await canvasToJpeg(canvas, 0.85)], `page-${i}.jpg`, {
        type: "image/jpeg",
      }),
    )
  }
  await task.destroy()
  return { images, text: texts.join("\n\n").slice(0, 20000) }
}

export interface ScanInput {
  files?: File[]
  text?: string
  source: ScanSource
  hintWalletId?: string | null
  force?: boolean
}

export class DuplicateScanError extends ApiError {
  public readonly receiptId: string
  public readonly scannedAt: string
  public constructor(message: string, receiptId: string, scannedAt: string) {
    super(409, message, "CONFLICT")
    this.receiptId = receiptId
    this.scannedAt = scannedAt
  }
}

/** Prepare files/text and upload as one scan. */
export async function uploadScan(input: ScanInput): Promise<Receipt> {
  const form = new FormData()
  const images: File[] = []
  const texts: string[] = []
  let originalName: string | null = null
  let originalMime: string | null = null

  const fileCount = (input.files ?? []).length
  const stripsEach = Math.max(
    1,
    Math.floor(MAX_SCAN_PAGES / Math.max(1, fileCount)),
  )
  for (const file of input.files ?? []) {
    originalName ??= file.name
    originalMime ??= file.type
    if (
      file.type === "application/pdf" ||
      file.name.toLowerCase().endsWith(".pdf")
    ) {
      const pdf = await pdfToImages(file)
      images.push(...pdf.images)
      if (pdf.text) texts.push(pdf.text)
    } else if (
      file.type.startsWith("image/") ||
      /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(file.name)
    ) {
      images.push(
        ...(await prepareImage(file, Math.min(MAX_STRIPS, stripsEach))),
      )
    } else if (
      file.type.startsWith("text/") ||
      /\.(txt|eml|html?)$/i.test(file.name)
    ) {
      const raw = await file.text()
      texts.push(
        file.type.includes("html") || /\.html?$/i.test(file.name)
          ? htmlToText(raw)
          : raw,
      )
    } else {
      throw new Error(
        `Can't read ${file.name || "this file"} — use a photo, screenshot, PDF or text`,
      )
    }
  }
  if (input.text?.trim()) texts.push(input.text.trim())

  for (const img of images.slice(0, MAX_SCAN_PAGES)) form.append("files", img)
  if (texts.length) form.set("text", texts.join("\n\n"))
  form.set("source", input.source)
  form.set("tz", timeZone)
  if (input.hintWalletId) form.set("hintWalletId", input.hintWalletId)
  if (input.force) form.set("force", "true")
  if (originalName) form.set("originalName", originalName)
  if (originalMime) form.set("originalMime", originalMime)

  const res = await authFetch("/api/receipts", { method: "POST", body: form })
  const body = (await res.json().catch(() => ({}))) as Receipt & {
    message?: string
    code?: string
    details?: { receiptId?: string; scannedAt?: string }
  }
  if (res.status === 409 && body.details?.receiptId) {
    throw new DuplicateScanError(
      body.message ?? "Already scanned",
      body.details.receiptId,
      body.details.scannedAt ?? "",
    )
  }
  if (!res.ok)
    throw new ApiError(res.status, body.message ?? "Upload failed", body.code)
  return body
}

/**
 * Add part(s) of a long receipt to an existing scan, below the others or
 * ("start") above them. The server reads it again with all parts.
 */
export async function addScanPages(
  receipt: Pick<Receipt, "id" | "pageCount">,
  files: File[],
  position: "start" | "end" = "end",
): Promise<Receipt> {
  const room = MAX_SCAN_PAGES - receipt.pageCount
  if (room <= 0)
    throw new Error(`A scan can have at most ${MAX_SCAN_PAGES} parts`)
  const images: File[] = []
  for (const file of files) {
    if (images.length >= room) break
    images.push(
      ...(await prepareImage(file, Math.min(MAX_STRIPS, room - images.length))),
    )
  }
  const form = new FormData()
  for (const img of images.slice(0, room)) form.append("files", img)
  form.set("tz", timeZone)
  form.set("position", position)
  const res = await authFetch(`/api/receipts/${receipt.id}/pages`, {
    method: "POST",
    body: form,
  })
  const body = (await res.json().catch(() => ({}))) as Receipt & {
    message?: string
    code?: string
  }
  if (!res.ok)
    throw new ApiError(res.status, body.message ?? "Upload failed", body.code)
  return body
}

/** Basic HTML → text for pasted e-receipts / saved emails. */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html")
  for (const el of Array.from(doc.querySelectorAll("script,style,head")))
    el.remove()
  for (const el of Array.from(
    doc.querySelectorAll("br,p,div,tr,li,h1,h2,h3,td"),
  )) {
    el.append(doc.createTextNode(el.tagName === "TD" ? "  " : "\n"))
  }
  return (doc.body.textContent ?? "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
}

/** Files and text from a paste or drop event. Returns null if nothing usable. */
export function extractTransfer(
  data: DataTransfer | null,
): { files: File[]; text: string | null } | null {
  if (!data) return null
  const files = Array.from(data.files ?? []).filter(
    (f) =>
      f.type.startsWith("image/") ||
      f.type === "application/pdf" ||
      f.type.startsWith("text/"),
  )
  const html = data.getData("text/html")
  const plain = data.getData("text/plain")
  const text = plain?.trim() || (html ? htmlToText(html) : "")
  if (files.length === 0 && !text) return null
  return { files, text: text || null }
}

/** Heuristic: does pasted text look like a receipt / transfer rather than a stray word? */
export function looksLikeReceiptText(text: string): boolean {
  const lines = text.split("\n").filter((l) => l.trim()).length
  const numbers = (text.match(/\d[\d.,]{2,}/g) ?? []).length
  return text.length > 40 && (lines >= 3 || numbers >= 2)
}
