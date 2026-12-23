import { Directory, Filesystem } from "@capacitor/filesystem"
import { localFetch } from "@core/app"
import { fromBase64, toBase64 } from "@core/services/storage"

/**
 * Automatic backups: the same .zip as "Save to phone", written to the app's
 * own files (not IndexedDB, where the database lives), so a damaged database
 * can't take them with it. The newest KEEP are kept. If the database ever
 * fails to open, the error screen offers to restore one.
 */

const DIR = "auto-backups"
const PREFIX = "finansiap-auto-"
const KEEP = 3
const EVERY_MS = 12 * 60 * 60 * 1000
const API = "http://app"

export interface AutoBackup {
  path: string
  /** When it was made. */
  at: Date
  bytes: number
}

const two = (n: number) => String(n).padStart(2, "0")
/** finansiap-auto-20261223-200412.zip: sorts by time, read back by parseName. */
const nameFor = (d: Date) =>
  `${PREFIX}${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.zip`

function parseName(name: string): Date | null {
  const m =
    /^finansiap-auto-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.zip$/.exec(
      name,
    )
  if (!m) return null
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  return new Date(y, mo - 1, d, h, mi, s)
}

/** The automatic backups, newest first. */
export async function listAutoBackups(): Promise<AutoBackup[]> {
  try {
    const { files } = await Filesystem.readdir({
      path: DIR,
      directory: Directory.Data,
    })
    return files
      .flatMap((f) => {
        const at = parseName(f.name)
        return at ? [{ path: `${DIR}/${f.name}`, at, bytes: f.size }] : []
      })
      .sort((a, b) => b.at.getTime() - a.at.getTime())
  } catch {
    return [] // no backups yet
  }
}

export async function readAutoBackup(path: string): Promise<File> {
  const file = await Filesystem.readFile({ path, directory: Directory.Data })
  const bytes =
    typeof file.data === "string"
      ? fromBase64(file.data)
      : new Uint8Array(await file.data.arrayBuffer())
  return new File(
    [bytes as Uint8Array<ArrayBuffer>],
    path.split("/").pop() ?? "backup.zip",
    {
      type: "application/zip",
    },
  )
}

let running: Promise<void> | null = null

/**
 * Makes an automatic backup if the newest is older than EVERY_MS (or always,
 * with force), then drops all but the newest KEEP. Never throws: a failed
 * automatic backup mustn't get in the way of anything else.
 */
export async function runAutoBackup(force = false): Promise<void> {
  // One at a time. A forced request waits for the one in progress, which may
  // have decided there was nothing to do, then makes its own.
  while (running) {
    await running
    if (!force) return
  }
  running = makeBackup(force).finally(() => {
    running = null
  })
  return running
}

async function makeBackup(force: boolean): Promise<void> {
  try {
    const existing = await listAutoBackups()
    const newest = existing[0]?.at.getTime() ?? 0
    if (!force && Date.now() - newest < EVERY_MS) return

    const res = await localFetch(new Request(`${API}/api/backup`))
    if (!res.ok) throw new Error(`backup failed (${res.status})`)
    const data = toBase64(new Uint8Array(await res.arrayBuffer()))
    const path = `${DIR}/${nameFor(new Date())}`
    // Write under a temporary name, then rename: a crash mid-write never
    // leaves a half-written file that looks like a backup.
    const tmp = `${path}.tmp`
    await Filesystem.writeFile({
      path: tmp,
      data,
      directory: Directory.Data,
      recursive: true,
    })
    await Filesystem.rename({
      from: tmp,
      to: path,
      directory: Directory.Data,
    })

    const all = await listAutoBackups()
    for (const old of all.slice(KEEP)) {
      await Filesystem.deleteFile({
        path: old.path,
        directory: Directory.Data,
      }).catch(() => undefined)
    }
  } catch (error) {
    console.warn("Automatic backup failed", error)
  }
}

// ---------------------------------------------------------------------------
// Recovery when the database won't open
// ---------------------------------------------------------------------------

const RECOVER_KEY = "finansiap.recover"
/** Where a backup file the user picked is kept across the reload. */
const PICKED = "recover.zip"

/**
 * Restore `source` (an automatic backup's path, or a file the user picked)
 * in place of a database that won't open. The damaged database can only be
 * deleted while nothing holds it open, so this records what to restore and
 * reloads; startEngine() finishes the job (see finishRecovery).
 */
export async function requestRecovery(source: string | File): Promise<void> {
  let path: string
  if (typeof source === "string") {
    path = source
  } else {
    await Filesystem.writeFile({
      path: PICKED,
      data: toBase64(new Uint8Array(await source.arrayBuffer())),
      directory: Directory.Data,
    })
    path = PICKED
  }
  localStorage.setItem(RECOVER_KEY, path)
  location.reload()
}

/** Called by startEngine() before the database opens. */
export async function dropDatabaseIfRecovering(dbName: string): Promise<void> {
  if (!localStorage.getItem(RECOVER_KEY)) return
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(dbName)
    req.onsuccess = () => resolve()
    req.onerror = () =>
      reject(req.error ?? new Error("Couldn't delete the damaged data"))
  })
}

/** Called by startEngine() once the (now empty) database is open. */
export async function finishRecovery(): Promise<void> {
  const path = localStorage.getItem(RECOVER_KEY)
  if (!path) return
  // Clear first: if this restore fails, the next start shows the error
  // screen again instead of looping.
  localStorage.removeItem(RECOVER_KEY)
  const file = await readAutoBackup(path)
  const form = new FormData()
  form.set("file", file)
  const res = await localFetch(
    new Request(`${API}/api/backup/import`, { method: "POST", body: form }),
  )
  if (path === PICKED) {
    await Filesystem.deleteFile({ path, directory: Directory.Data }).catch(
      () => undefined,
    )
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      message?: string
    } | null
    throw new Error(body?.message ?? "Couldn't restore the backup")
  }
}
