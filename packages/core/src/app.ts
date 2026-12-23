import "@core/types"
import "@core/routes"
import { err, ok, type Result } from "@bunkit/result"
import { handleRequest } from "@bunkit/server"
import type { AppError } from "@core/core/errors"
import { closeDatabase, flushDatabase, initDatabase } from "@core/db/client"
import { seedAssets } from "@core/db/seed"
import { startPriceRefresher, stopPriceRefresher } from "@core/services/prices"
import {
  runDueRules,
  startScheduler,
  stopScheduler,
} from "@core/services/recurring"
import { type FileStore, setFileStore } from "@core/services/storage"
import { ensureLocalUser } from "@core/services/users"
import {
  startInferenceWorker,
  stopInferenceWorker,
} from "@core/workers/inference-worker"

/**
 * The on-device engine. What used to be the server runs inside the app:
 * the same routes and services, PGlite instead of Postgres, the phone's
 * storage for receipt images. The UI talks to it through localFetch(),
 * a fetch() that never leaves the device.
 */

export interface StartOptions {
  /** PGlite data dir: "idb://finansiap" in the app; omit for in-memory. */
  dataDir?: string
  /** Where receipt images live; memory when omitted. */
  files?: FileStore
  /** Background jobs (scanner queue, prices, recurring). Tests turn them off. */
  background?: boolean
}

let started = false

export async function startCore(
  options: StartOptions = {},
): Promise<Result<void, AppError>> {
  if (started) return ok(undefined)
  if (options.files) setFileStore(options.files)
  const db = await initDatabase(options.dataDir)
  if (db.isErr()) return err(db.error)
  const seeded = await seedAssets()
  if (seeded.isErr()) return err(seeded.error)
  const user = await ensureLocalUser()
  if (user.isErr()) return err(user.error)
  if (options.background !== false) {
    startInferenceWorker()
    startPriceRefresher()
    startScheduler()
  }
  started = true
  return ok(undefined)
}

export async function stopCore(): Promise<void> {
  stopScheduler()
  stopPriceRefresher()
  await stopInferenceWorker()
  await closeDatabase()
  started = false
}

const OPTIONS = { maxRequestBodySize: 512 * 1024 * 1024 }

/** Answer an API request in-process. */
export function localFetch(request: Request): Promise<Response> {
  return handleRequest(request, [], OPTIONS, undefined as never)
}

/** The app came back to the foreground: enter anything that came due. */
export function onResume(): void {
  void runDueRules()
}

/** The app is going to the background: save pending writes now. */
export function onPause(): Promise<void> {
  return flushDatabase()
}

export { type OutboundFetch, setOutboundFetch } from "@core/core/net"
export { onEvent, type ServerEvent } from "@core/services/events"
