import { err, ok, type Result } from "@bunkit/result"
import { config } from "@core/config"
import { type AppError, DatabaseError } from "@core/core/errors"
import { logger } from "@core/core/logger"
import { redis } from "@core/core/redis"
import { getPglite, schemaVersion } from "@core/db/client"
import {
  type BackupManifest,
  buildBackup,
  type QueryFn,
  readBackup,
  restoreTables,
} from "@core/services/backup"
import { publishToUser } from "@core/services/events"
import { refreshPrices } from "@core/services/prices"
import { resetSettingsCache } from "@core/services/settings"
import { deleteFiles, fileStore, readFile } from "@core/services/storage"
import { ensureLocalUser } from "@core/services/users"

/** Export this installation: database rows and receipt images. */
export async function exportDeviceBackup(): Promise<
  Result<{ zip: Uint8Array; manifest: BackupManifest }, AppError>
> {
  try {
    const pg = getPglite()
    const query: QueryFn = async (sql, params) =>
      (await pg.query(sql, params)).rows as never
    return ok(
      await buildBackup({
        query,
        readFile,
        schema: schemaVersion(),
        appVersion: config.VERSION,
      }),
    )
  } catch (error) {
    logger.error("Backup failed", { error: String(error) })
    return err(new DatabaseError("Couldn't make the backup"))
  }
}

/**
 * Replace everything on this installation with a backup. The database
 * swap is one transaction: if it fails, nothing changes.
 */
export async function importDeviceBackup(
  zip: Uint8Array,
): Promise<
  Result<{ manifest: BackupManifest; tables: Record<string, number> }, AppError>
> {
  const parsed = readBackup(zip)
  if (parsed.isErr()) return err(parsed.error)
  const backup = parsed.value
  const pg = getPglite()

  let oldFiles: string[] = []
  let restored: Record<string, number>
  try {
    oldFiles = (
      await pg.query<{ path: string }>(
        `SELECT DISTINCT unnest(image_paths) AS path FROM "receipts"`,
      )
    ).rows.map((r) => r.path)
    restored = await pg.transaction(async (tx) => {
      const query: QueryFn = async (sql, params) =>
        (await tx.query(sql, params)).rows as never
      return restoreTables(query, backup)
    })
  } catch (error) {
    logger.error("Import failed", { error: String(error) })
    return err(
      new DatabaseError("Couldn't import the backup; nothing was changed", {
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  }

  // Files: drop the old installation's images, write the backup's.
  const incoming = new Set(backup.files.keys())
  await deleteFiles(oldFiles.filter((p) => !incoming.has(p)))
  for (const [path, data] of backup.files) await fileStore().write(path, data)

  redis().clear()
  resetSettingsCache()
  const user = await ensureLocalUser()
  if (user.isErr()) return err(user.error)
  // Prices are keyed by asset ids, which came with the backup.
  void refreshPrices()
  publishToUser(user.value.id, {
    type: "changed",
    scopes: [
      "transactions",
      "wallets",
      "categories",
      "budgets",
      "receipts",
      "recurring",
      "counterparties",
      "settings",
    ],
  })
  return ok({ manifest: backup.manifest, tables: restored })
}
