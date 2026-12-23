import { App as CapacitorApp } from "@capacitor/app"
import { Capacitor, CapacitorHttp } from "@capacitor/core"
import { Directory, Filesystem } from "@capacitor/filesystem"
import {
  localFetch,
  type OutboundFetch,
  onPause,
  onResume,
  setOutboundFetch,
  startCore,
} from "@core/app"
import { type FileStore, fromBase64, toBase64 } from "@core/services/storage"

/**
 * Starts the on-device engine once and hands it requests. The database is
 * PGlite in the app's IndexedDB; receipt images go to the app's private
 * files (Capacitor Filesystem; IndexedDB in a desktop browser).
 */

const DIR = Directory.Data
const at = (path: string) => `receipts/${path}`

const deviceFiles: FileStore = {
  async write(path, data) {
    await Filesystem.writeFile({
      path: at(path),
      data: toBase64(data),
      directory: DIR,
      recursive: true,
    })
  },
  async read(path) {
    try {
      const file = await Filesystem.readFile({ path: at(path), directory: DIR })
      return typeof file.data === "string"
        ? fromBase64(file.data)
        : new Uint8Array(await file.data.arrayBuffer())
    } catch {
      return null
    }
  },
  async remove(path) {
    try {
      await Filesystem.deleteFile({ path: at(path), directory: DIR })
    } catch {
      // already gone
    }
  },
}

/**
 * Native HTTP for calls leaving the phone (scanner, price feeds): no CORS,
 * and plain-http servers on your network are allowed.
 */
const nativeFetch: OutboundFetch = async (url, init = {}) => {
  const headers: Record<string, string> = {}
  new Headers(init.headers).forEach((v, k) => {
    headers[k] = v
  })
  let data: unknown
  if (typeof init.body === "string") {
    try {
      data = JSON.parse(init.body)
    } catch {
      data = init.body
    }
  }
  const res = await CapacitorHttp.request({
    url,
    method: init.method ?? "GET",
    headers,
    data,
    responseType: "text",
    connectTimeout: 10_000,
    readTimeout: 180_000,
  })
  const body =
    typeof res.data === "string" ? res.data : JSON.stringify(res.data ?? "")
  return new Response(body, { status: res.status, headers: res.headers })
}

let ready: Promise<void> | null = null

export function startEngine(): Promise<void> {
  ready ??= (async () => {
    // Ask the browser not to evict the database under storage pressure.
    await navigator.storage?.persist?.().catch(() => false)
    if (Capacitor.isNativePlatform()) setOutboundFetch(nativeFetch)
    const started = await startCore({
      dataDir: "idb://finansiap",
      files: deviceFiles,
    })
    if (started.isErr()) {
      ready = null
      throw started.error
    }
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener("resume", onResume)
      void CapacitorApp.addListener("pause", () => void onPause())
    } else {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") onResume()
        else void onPause()
      })
    }
  })()
  return ready
}

/** fetch() for the app's API: answered on the device. */
export async function engineFetch(request: Request): Promise<Response> {
  await startEngine()
  return localFetch(request)
}

export const ENGINE_ORIGIN = "http://app"
