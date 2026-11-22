/**
 * Crop step before a scan is uploaded. Upload code (lib/scan.ts) asks for
 * crops with askCrops(); <CropHost /> (mounted once in the app) shows the
 * cropper and answers. Crops are fractions of the upright image, 0..1.
 */

export interface CropRect {
  x: number
  y: number
  w: number
  h: number
  /** Clockwise degrees applied before cropping; x/y/w/h are in the turned image. */
  rotate?: number
}

/** The same region after turning the image `turns` quarter turns clockwise. */
export function rotateRect(r: CropRect, turns: number): CropRect {
  let out = { x: r.x, y: r.y, w: r.w, h: r.h }
  for (let i = 0; i < ((turns % 4) + 4) % 4; i++)
    out = { x: 1 - out.y - out.h, y: out.x, w: out.h, h: out.w }
  return out
}

export const WHOLE: CropRect = { x: 0, y: 0, w: 1, h: 1 }

/** The user closed the cropper: the upload simply doesn't happen. */
export class ScanCancelled extends Error {
  public constructor() {
    super("Cancelled")
    this.name = "ScanCancelled"
  }
}

export interface CropRequest {
  files: File[]
  resolve: (crops: CropRect[] | null) => void
}

let current: CropRequest | null = null
const listeners = new Set<() => void>()

export function subscribeCrop(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function cropRequest(): CropRequest | null {
  return current
}

/**
 * Ask the user to crop each image. Resolves with one crop per file, or
 * throws ScanCancelled. Without a CropHost mounted, the whole images are used.
 */
export async function askCrops(files: File[]): Promise<CropRect[]> {
  if (files.length === 0) return []
  if (listeners.size === 0) return files.map(() => WHOLE)
  current?.resolve(null)
  const crops = await new Promise<CropRect[] | null>((resolve) => {
    current = {
      files,
      resolve: (c) => {
        current = null
        for (const l of listeners) l()
        resolve(c)
      },
    }
    for (const l of listeners) l()
  })
  if (!crops) throw new ScanCancelled()
  return crops
}

/**
 * Suggested crop: a receipt (paper) on a clearly darker background, or null
 * when there's no such paper (screenshots, documents filling the frame).
 * The background is judged from the photo's edges; the paper is the extent
 * of pixels clearly brighter than it, with a margin, so text is never cut.
 * Works on a small grayscale copy, so it's cheap.
 */
export function suggestCrop(
  img: ImageBitmap | HTMLImageElement,
): CropRect | null {
  const W = 160
  const H = Math.max(1, Math.round((img.height / img.width) * W))
  const c = document.createElement("canvas")
  c.width = W
  c.height = H
  const ctx = c.getContext("2d", { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, W, H)
  const px = ctx.getImageData(0, 0, W, H).data
  const lum = new Float32Array(W * H)
  for (let i = 0; i < W * H; i++) {
    lum[i] =
      0.299 * (px[i * 4] ?? 0) +
      0.587 * (px[i * 4 + 1] ?? 0) +
      0.114 * (px[i * 4 + 2] ?? 0)
  }
  // Background: the darker half of the edge ring (paper may touch an edge).
  const ring: number[] = []
  const bw = Math.max(1, Math.round(W * 0.03))
  const bh = Math.max(1, Math.round(H * 0.03))
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (x < bw || x >= W - bw || y < bh || y >= H - bh)
        ring.push(lum[y * W + x] ?? 0)
  ring.sort((a, b) => a - b)
  const background = ring[Math.floor(ring.length * 0.25)] ?? 0
  if (background > 140) return null
  const threshold = background + Math.max(45, (255 - background) * 0.35)
  const paper = (x: number, y: number) => (lum[y * W + x] ?? 0) > threshold

  /** First and last index whose share is at least `min`. */
  const extent = (shares: number[], min: number) => {
    const from = shares.findIndex((v) => v >= min)
    const to =
      shares.length - 1 - [...shares].reverse().findIndex((v) => v >= min)
    return from < 0 ? null : { from, to }
  }
  const cols = Array.from({ length: W }, (_, x) => {
    let n = 0
    for (let y = 0; y < H; y++) if (paper(x, y)) n++
    return n / H
  })
  const cx = extent(cols, 0.12)
  if (!cx) return null
  const rows = Array.from({ length: H }, (_, y) => {
    let n = 0
    for (let x = cx.from; x <= cx.to; x++) if (paper(x, y)) n++
    return n / (cx.to - cx.from + 1)
  })
  const cy = extent(rows, 0.2)
  if (!cy) return null
  const fw = (cx.to - cx.from + 1) / W
  const fh = (cy.to - cy.from + 1) / H
  // Only suggest when the paper is clearly a part of the frame.
  if (fw < 0.15 || fh < 0.15 || (fw > 0.92 && fh > 0.92)) return null
  const mx = 0.03
  const my = 0.03
  const x = Math.max(0, cx.from / W - mx)
  const y = Math.max(0, cy.from / H - my)
  return {
    x,
    y,
    w: Math.min(1 - x, (cx.to + 1) / W + mx - x),
    h: Math.min(1 - y, (cy.to + 1) / H + my - y),
  }
}
