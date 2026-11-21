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

export async function compressImage(file: Blob): Promise<File> {
  const img = await loadImage(file)
  const w = img.width
  const h = img.height
  const tall = h > w * 1.6
  const limit = tall ? MAX_TALL_EDGE : MAX_EDGE
  // Also cap total pixels: the model's image encoder needs GPU memory (and
  // tokens) in proportion to pixel count. ~1.6 MP keeps receipt text legible.
  const scale = Math.min(
    1,
    limit / Math.max(w, h),
    Math.sqrt(MAX_PIXELS / (w * h)),
  )
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("Canvas not available")
  ctx.fillStyle = "#fff"
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  if ("close" in img) img.close()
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
      images.push(await compressImage(file))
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

  for (const img of images.slice(0, 6)) form.append("files", img)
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
