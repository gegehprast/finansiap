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
import {
  dropDatabaseIfRecovering,
  finishRecovery,
  runAutoBackup,
} from "@/lib/auto-backup"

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

/**
 * Make IndexedDB write the database's saves to disk before reporting success.
 * By default Chromium leaves that to the OS, which can hold the data in memory
 * for many seconds: a crash, forced restart or flat battery in that window can
 * leave IndexedDB pointing at value files that never reached the disk, and the
 * whole database then fails to open ("Failed to read large IndexedDB value").
 * PGlite's IndexedDB storage (Emscripten's IDBFS) doesn't expose the option,
 * so it's added here for this database's read-write transactions only. The
 * engine batches its saves (packages/core/src/db/client.ts), which keeps the
 * cost down.
 */
function forceDurableWrites(dbName: string): void {
  if (typeof IDBDatabase === "undefined") return
  const proto = IDBDatabase.prototype as IDBDatabase & {
    __finansiapDurable?: Set<string>
  }
  if (proto.__finansiapDurable) {
    proto.__finansiapDurable.add(dbName)
    return
  }
  const names = new Set([dbName])
  proto.__finansiapDurable = names
  const original = proto.transaction
  proto.transaction = function (
    this: IDBDatabase,
    stores: string | string[],
    mode?: IDBTransactionMode,
    options?: IDBTransactionOptions,
  ): IDBTransaction {
    if (mode === "readwrite" && names.has(this.name)) {
      return original.call(this, stores, mode, {
        ...options,
        durability: "strict",
      })
    }
    return original.call(this, stores, mode, options)
  }
}

const DATA_DIR = "idb://finansiap"

let ready: Promise<void> | null = null

export function startEngine(): Promise<void> {
  ready ??= (async () => {
    // Ask the browser not to evict the database under storage pressure.
    await navigator.storage?.persist?.().catch(() => false)
    if (Capacitor.isNativePlatform()) setOutboundFetch(nativeFetch)
    const dbName = `/pglite/${DATA_DIR.slice("idb://".length)}`
    forceDurableWrites(dbName)
    await dropDatabaseIfRecovering(dbName)
    const started = await startCore({
      dataDir: DATA_DIR,
      files: deviceFiles,
    })
    if (started.isErr()) {
      ready = null
      throw started.error
    }
    await finishRecovery().catch((error: unknown) => {
      ready = null
      throw error
    })

    const resumed = () => {
      onResume()
      void runAutoBackup()
    }
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener("resume", resumed)
      void CapacitorApp.addListener("pause", () => void onPause())
    } else {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") resumed()
        else void onPause()
      })
    }
    // Not during start-up, which is busy enough on a slow phone.
    setTimeout(() => void runAutoBackup(), 15_000)
  })()
  return ready
}

/** fetch() for the app's API: answered on the device. */
export async function engineFetch(request: Request): Promise<Response> {
  await startEngine()
  return localFetch(request)
}

export const ENGINE_ORIGIN = "http://app"

/**
 * Pull-to-refresh: add recurring bills that have come due and fetch new
 * prices. Prices need the network, so the wait is capped; the fetch carries
 * on in the background if it's slow.
 */
export async function refreshData(): Promise<void> {
  await startEngine()
  onResume()
  const prices = localFetch(
    new Request(`${ENGINE_ORIGIN}/api/assets/refresh-prices`, {
      method: "POST",
    }),
  ).catch(() => undefined)
  await Promise.race([prices, new Promise((r) => setTimeout(r, 8000))])
}
