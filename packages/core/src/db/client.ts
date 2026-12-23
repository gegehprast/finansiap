import { err, ok, type Result } from "@bunkit/result"
import { DatabaseError } from "@core/core/errors"
import { logger } from "@core/core/logger"
import { MIGRATIONS } from "@core/db/migrations.generated"
import { IdbFs, PGlite } from "@electric-sql/pglite"
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite"
import * as schema from "./schemas"

/**
 * The on-device database: PGlite, Postgres compiled to WebAssembly. Same
 * SQL, same numeric(78,0) money columns as the old server, stored in the
 * app's IndexedDB on the phone (`idb://…`) or in memory for tests.
 */

export type Database = PgliteDatabase<typeof schema>

let pg: PGlite | null = null
let db: Database | null = null
let storage: BatchedIdbFs | null = null

/** How long writes may sit in memory before they're saved to IndexedDB. */
const SAVE_DELAY_MS = 500

/**
 * IndexedDB storage that saves in batches. PGlite's own IdbFs saves after
 * every query, and each save compares all of the database's files (about a
 * thousand) with IndexedDB: around 200 ms on a slow phone, with every query
 * queued behind it. Here a query only marks the data as changed, and one save
 * runs at most every SAVE_DELAY_MS. flush() saves right away; the app calls it
 * when it goes to the background, so only a hard kill within that window can
 * lose a write.
 */
class BatchedIdbFs extends IdbFs {
  private timer: ReturnType<typeof setTimeout> | null = null
  private dirty = false
  private saving: Promise<void> = Promise.resolve()

  public override syncToFs(): Promise<void> {
    this.dirty = true
    this.timer ??= setTimeout(() => void this.flush(), SAVE_DELAY_MS)
    return Promise.resolve()
  }

  public flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.dirty) {
      this.dirty = false
      this.saving = this.saving
        .then(() => super.syncToFs())
        .catch((error: unknown) => {
          this.dirty = true
          logger.error("Saving the database failed", {
            error: error instanceof Error ? error.message : String(error),
          })
        })
    }
    return this.saving
  }

  public override async closeFs(): Promise<void> {
    await this.flush()
    return super.closeFs()
  }
}

/**
 * Open (or create) the database and bring it up to date.
 * `dataDir`: "idb://name" in the app, undefined for a throwaway in-memory one.
 */
export async function initDatabase(
  dataDir?: string,
): Promise<Result<Database, DatabaseError>> {
  if (db) return ok(db)
  try {
    if (dataDir?.startsWith("idb://")) {
      storage = new BatchedIdbFs(dataDir.slice("idb://".length))
      pg = new PGlite({ fs: storage })
    } else {
      pg = new PGlite(dataDir)
    }
    await pg.waitReady
    db = drizzle({ client: pg, casing: "snake_case", schema })
    await migrate(pg)
    return ok(db)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error("Database initialization failed", { error: message })
    pg = null
    db = null
    storage = null
    return err(new DatabaseError("Couldn't open the database", { message }))
  }
}

/** Apply bundled migrations not applied yet, each in its own transaction. */
async function migrate(client: PGlite): Promise<void> {
  await client.exec(
    `CREATE TABLE IF NOT EXISTS "__migrations" (
      "tag" text PRIMARY KEY,
      "applied_at" timestamptz NOT NULL DEFAULT now()
    )`,
  )
  const done = new Set(
    (
      await client.query<{ tag: string }>(`SELECT tag FROM "__migrations"`)
    ).rows.map((r) => r.tag),
  )
  for (const m of MIGRATIONS) {
    if (done.has(m.tag)) continue
    await client.transaction(async (tx) => {
      for (const statement of m.statements) await tx.exec(statement)
      await tx.query(`INSERT INTO "__migrations" (tag) VALUES ($1)`, [m.tag])
    })
    logger.info(`Applied migration ${m.tag}`)
  }
}

/** The last migration applied: a backup records it to check compatibility. */
export function schemaVersion(): string {
  return MIGRATIONS[MIGRATIONS.length - 1]?.tag ?? "none"
}

export function getDatabase(): Result<Database, DatabaseError> {
  if (!db) return err(new DatabaseError("Database not initialized"))
  return ok(db)
}

/** The raw PGlite handle (backup, tests). */
export function getPglite(): PGlite {
  if (!pg) throw new Error("Database not initialized")
  return pg
}

/** Save pending writes to IndexedDB now (no-op for an in-memory database). */
export async function flushDatabase(): Promise<void> {
  await storage?.flush()
}

export async function closeDatabase(): Promise<void> {
  const client = pg
  pg = null
  db = null
  storage = null
  await client?.close()
}

export { schema }
