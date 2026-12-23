import { err, ok, type Result } from "@bunkit/result"
import { type AppError, ValidationError } from "@core/core/errors"
import { logger } from "@core/core/logger"
import { MIGRATIONS } from "@core/db/migrations.generated"
import { strFromU8, strToU8, unzipSync, type Zippable, zipSync } from "fflate"

/**
 * Backups: one .zip with everything an installation has.
 *
 *   manifest.json         format, app version, schema (last migration), counts
 *   tables/<name>.json    every row, as Postgres' own JSON (json_agg)
 *   files/<path>          receipt images
 *
 * Postgres writes and reads the JSON itself (json_agg / json_populate_recordset),
 * so numeric(78,0) amounts never pass through JavaScript numbers. The same
 * code exports the old server's Postgres (scripts/export-server.ts).
 * The scanner's API key is left out.
 */

export const BACKUP_FORMAT = 1

export interface BackupManifest {
  app: "finansiap"
  format: number
  schema: string
  exportedAt: string
  counts: Record<string, number>
  files: number
}

/** Runs SQL and returns rows. PGlite and Bun's SQL both fit. */
export type QueryFn = <T extends Record<string, unknown>>(
  sql: string,
  params?: unknown[],
) => Promise<T[]>

const SKIP_TABLES = new Set(["__migrations", "invites"])

async function userTables(query: QueryFn): Promise<string[]> {
  const rows = await query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`,
  )
  return rows.map((r) => r.name).filter((n) => !SKIP_TABLES.has(n))
}

function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Bad table ${name}`)
  return `"${name}"`
}

/** Build a backup zip from any Postgres (`query`) and file reader. */
export async function buildBackup(options: {
  query: QueryFn
  readFile: (path: string) => Promise<Uint8Array | null>
  schema: string
  appVersion?: string
}): Promise<{ zip: Uint8Array; manifest: BackupManifest }> {
  const { query } = options
  const entries: Zippable = {}
  const counts: Record<string, number> = {}
  for (const table of await userTables(query)) {
    const select =
      table === "app_settings"
        ? `SELECT key, value - 'apiKey' AS value, updated_at FROM "app_settings"`
        : `SELECT * FROM ${quoteIdent(table)}`
    const [row] = await query<{ json: string; n: number }>(
      `SELECT coalesce(json_agg(t), '[]')::text AS json, count(*)::int AS n
       FROM (${select}) t`,
    )
    entries[`tables/${table}.json`] = strToU8(row?.json ?? "[]")
    counts[table] = Number(row?.n ?? 0)
  }

  let files = 0
  if (counts.receipts) {
    const paths = await query<{ path: string }>(
      `SELECT DISTINCT unnest(image_paths) AS path FROM "receipts"`,
    )
    for (const { path } of paths) {
      const data = await options.readFile(path)
      if (!data) {
        logger.warn("Backup: a receipt image is missing", { path })
        continue
      }
      // Images are already compressed: store them as they are.
      entries[`files/${path}`] = [data, { level: 0 }]
      files++
    }
  }

  const manifest: BackupManifest = {
    app: "finansiap",
    format: BACKUP_FORMAT,
    schema: options.schema,
    exportedAt: new Date().toISOString(),
    counts,
    files,
  }
  entries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2))
  return { zip: zipSync(entries), manifest }
}

export interface ParsedBackup {
  manifest: BackupManifest
  tables: Map<string, string>
  files: Map<string, Uint8Array>
}

export function readBackup(zip: Uint8Array): Result<ParsedBackup, AppError> {
  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(zip)
  } catch {
    return err(new ValidationError("That file isn't a Finansiap backup"))
  }
  const rawManifest = unzipped["manifest.json"]
  if (!rawManifest)
    return err(new ValidationError("That file isn't a Finansiap backup"))
  let manifest: BackupManifest
  try {
    manifest = JSON.parse(strFromU8(rawManifest)) as BackupManifest
  } catch {
    return err(new ValidationError("The backup is damaged"))
  }
  if (manifest.app !== "finansiap" || typeof manifest.format !== "number")
    return err(new ValidationError("That file isn't a Finansiap backup"))
  if (manifest.format > BACKUP_FORMAT)
    return err(
      new ValidationError(
        "This backup was made by a newer version of Finansiap. Update the app first.",
      ),
    )
  const known = MIGRATIONS.map((m) => m.tag)
  if (!known.includes(manifest.schema))
    return err(
      new ValidationError(
        "This backup was made by a newer version of Finansiap. Update the app first.",
      ),
    )
  const tables = new Map<string, string>()
  const files = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(unzipped)) {
    if (name.startsWith("tables/") && name.endsWith(".json"))
      tables.set(name.slice(7, -5), strFromU8(data))
    else if (name.startsWith("files/") && !name.endsWith("/"))
      files.set(name.slice(6), data)
  }
  return ok({ manifest, tables, files })
}

/** Column names of a table in the target database. */
async function columnsOf(query: QueryFn, table: string): Promise<Set<string>> {
  const rows = await query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  )
  return new Set(rows.map((r) => r.name))
}

/**
 * Replace every row with the backup's. Runs inside the caller's transaction
 * (`query` must be bound to it). Columns the backup doesn't have get defaults,
 * so older backups import into a newer schema.
 */
export async function restoreTables(
  query: QueryFn,
  backup: ParsedBackup,
): Promise<Record<string, number>> {
  const tables = await userTables(query)
  // Load rows in any order: skip FK triggers for this transaction only.
  // The rows come from a consistent database, so they already line up.
  await query("SET LOCAL session_replication_role = replica")
  await query(
    `TRUNCATE ${tables.map(quoteIdent).join(", ")} RESTART IDENTITY CASCADE`,
  )
  const restored: Record<string, number> = {}
  for (const table of tables) {
    const json = backup.tables.get(table)
    if (!json || json === "[]") continue
    const rows = JSON.parse(json) as Array<Record<string, unknown>>
    if (rows.length === 0) continue
    const target = await columnsOf(query, table)
    const cols = Object.keys(rows[0] ?? {}).filter((c) => target.has(c))
    if (cols.length === 0) continue
    const list = cols.map((c) => `"${c}"`).join(", ")
    await query(
      `INSERT INTO ${quoteIdent(table)} (${list})
       SELECT ${list} FROM json_populate_recordset(NULL::${quoteIdent(table)}, $1::json)`,
      [json],
    )
    restored[table] = rows.length
  }
  return restored
}
