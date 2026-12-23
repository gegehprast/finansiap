/**
 * Receipt file storage. Paths stored in the DB are relative ("<user>/<month>/<name>").
 * The app plugs in the phone's storage (Capacitor Filesystem); tests and
 * the default use memory.
 */

export interface FileStore {
  write(path: string, data: Uint8Array): Promise<void>
  /** null when the file doesn't exist. */
  read(path: string): Promise<Uint8Array | null>
  remove(path: string): Promise<void>
}

export class MemoryFileStore implements FileStore {
  private readonly files = new Map<string, Uint8Array>()
  public async write(path: string, data: Uint8Array): Promise<void> {
    this.files.set(path, data)
  }
  public async read(path: string): Promise<Uint8Array | null> {
    return this.files.get(path) ?? null
  }
  public async remove(path: string): Promise<void> {
    this.files.delete(path)
  }
}

let store: FileStore = new MemoryFileStore()

export function setFileStore(next: FileStore): void {
  store = next
}

export function fileStore(): FileStore {
  return store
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

export const MIME_BY_EXT: Record<string, string> = Object.fromEntries(
  Object.entries(EXT_BY_MIME).map(([mime, ext]) => [ext, mime]),
)

export const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
])

export function extensionFor(mime: string): string {
  return EXT_BY_MIME[mime] ?? "bin"
}

/** A stored relative path, refusing anything that could escape the store. */
export function safePath(relative: string): string | null {
  if (!relative || relative.startsWith("/") || relative.includes("\\"))
    return null
  if (relative.split("/").some((p) => p === ".." || p === "." || p === ""))
    return null
  return relative
}

export async function saveFile(
  userId: string,
  name: string,
  data: Uint8Array,
): Promise<string> {
  const month = new Date().toISOString().slice(0, 7)
  const relative = safePath(`${userId}/${month}/${name}`)
  if (!relative) throw new Error("Invalid storage path")
  await store.write(relative, data)
  return relative
}

export async function readFile(relative: string): Promise<Uint8Array | null> {
  const path = safePath(relative)
  return path ? store.read(path) : null
}

export async function readFileBase64(relative: string): Promise<string | null> {
  const data = await readFile(relative)
  return data ? toBase64(data) : null
}

export async function deleteFiles(relatives: string[]): Promise<void> {
  for (const rel of relatives) {
    const path = safePath(rel)
    if (path) await store.remove(path)
  }
}

export function toBase64(data: Uint8Array): string {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < data.length; i += chunk)
    binary += String.fromCharCode(...data.subarray(i, i + chunk))
  return btoa(binary)
}

export function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export async function sha256(
  parts: Array<Uint8Array | string>,
): Promise<string> {
  const enc = new TextEncoder()
  const chunks = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p))
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.length
  }
  const digest = await crypto.subtle.digest("SHA-256", all)
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}
