import { err, ok, type Result } from "@bunkit/result"
import { DatabaseError } from "@core/core/errors"
import { logger } from "@core/core/logger"
import { MIGRATIONS } from "@core/db/migrations.generated"
import { PGlite } from "@electric-sql/pglite"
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

/**
 * Open (or create) the database and bring it up to date.
 * `dataDir`: "idb://name" in the app, undefined for a throwaway in-memory one.
 */
export async function initDatabase(
  dataDir?: string,
): Promise<Result<Database, DatabaseError>> {
  if (db) return ok(db)
  try {
    pg = new PGlite(dataDir)
    await pg.waitReady
    db = drizzle({ client: pg, casing: "snake_case", schema })
    await migrate(pg)
    return ok(db)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error("Database initialization failed", { error: message })
    pg = null
    db = null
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

export async function closeDatabase(): Promise<void> {
  const client = pg
  pg = null
  db = null
  await client?.close()
}

export { schema }
