import { mkdir, rm } from "node:fs/promises"
import { dirname, join, resolve, sep } from "node:path"
import { config } from "@/config"

/**
 * Receipt file storage on local disk (a Docker volume in production).
 * Paths stored in the DB are relative to UPLOAD_DIR.
 */
function root(): string {
  return resolve(config.UPLOAD_DIR)
}

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/pdf": "pdf",
}

export const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
])

export function extensionFor(mime: string): string {
  return EXT_BY_MIME[mime] ?? "bin"
}

/** Resolve a stored relative path, refusing anything outside UPLOAD_DIR. */
export function absolutePath(relative: string): string | null {
  const base = root()
  const full = resolve(base, relative)
  if (full !== base && !full.startsWith(base + sep)) return null
  return full
}

export async function saveFile(
  userId: string,
  name: string,
  data: Uint8Array,
): Promise<string> {
  const month = new Date().toISOString().slice(0, 7)
  const relative = join(userId, month, name)
  const full = absolutePath(relative)
  if (!full) throw new Error("Invalid storage path")
  await mkdir(dirname(full), { recursive: true })
  await Bun.write(full, data)
  return relative
}

export async function readFileBase64(relative: string): Promise<string | null> {
  const full = absolutePath(relative)
  if (!full) return null
  const file = Bun.file(full)
  if (!(await file.exists())) return null
  return Buffer.from(await file.arrayBuffer()).toString("base64")
}

export async function deleteFiles(relatives: string[]): Promise<void> {
  for (const rel of relatives) {
    const full = absolutePath(rel)
    if (full) await rm(full, { force: true })
  }
}

export function sha256(parts: Array<Uint8Array | string>): string {
  const hasher = new Bun.CryptoHasher("sha256")
  for (const p of parts) hasher.update(p)
  return hasher.digest("hex")
}
