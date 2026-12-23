#!/usr/bin/env bun
/**
 * One-time move from the old server to the app: read the server's Postgres
 * and its receipt images, write a backup .zip the app can import
 * (More → Backup → Import).
 *
 *   docker cp finansiap-app:/data/uploads ./uploads
 *   DATABASE_URL=postgresql://user:pass@127.0.0.1:5433/finansiap \
 *     bun run export-server -- --uploads ./uploads --out finansiap-backup.zip
 *
 * Nothing on the server is changed.
 */
import { readFile } from "node:fs/promises"
import { join, resolve, sep } from "node:path"
import { parseArgs } from "node:util"
import { MIGRATIONS } from "@core/db/migrations.generated"
import { buildBackup, type QueryFn } from "@core/services/backup"
import { SQL } from "bun"

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    uploads: { type: "string" },
    out: { type: "string", default: "finansiap-backup.zip" },
  },
})
const url = process.env.DATABASE_URL
if (!url || !values.uploads) {
  console.error(
    "Usage: DATABASE_URL=… bun run export-server -- --uploads <dir> [--out file.zip]",
  )
  process.exit(1)
}

const sql = new SQL(url)
const query: QueryFn = async (text, params = []) =>
  (await sql.unsafe(text, params as never[])) as never

// The server's schema must be one the app knows.
const applied = (await sql.unsafe(
  `SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`,
)) as Array<{ n: number }>
const n = applied[0]?.n ?? 0
const schema = MIGRATIONS[n - 1]?.tag
if (!schema) {
  console.error(
    `The server has ${n} migrations; this app knows ${MIGRATIONS.length}.`,
  )
  process.exit(1)
}

const root = resolve(values.uploads)
const { zip, manifest } = await buildBackup({
  query,
  schema,
  readFile: async (path) => {
    const full = resolve(root, path)
    if (!full.startsWith(root + sep)) return null
    try {
      return new Uint8Array(await readFile(full))
    } catch {
      return null
    }
  },
})
await Bun.write(join(process.cwd(), values.out ?? "finansiap-backup.zip"), zip)
sql.close()
console.log(
  `Wrote ${values.out}: ${Object.entries(manifest.counts)
    .filter(([, c]) => c > 0)
    .map(([t, c]) => `${t} ${c}`)
    .join(", ")}; ${manifest.files} image(s). Schema ${schema}.`,
)
