import { err, ok, type Result } from "@bunkit/result"
import { type AppError, DatabaseError, isAppError } from "@core/core/errors"
import { logger } from "@core/core/logger"
import { type Database, getDatabase } from "@core/db/client"

/**
 * Run a database operation and return a Result.
 *
 * Inside `op` it is fine to `throw` an AppError (e.g. NotFoundError) — that is
 * the pragmatic way to abort a multi-step db.transaction(). Thrown AppErrors are
 * returned as-is; anything else becomes a DatabaseError.
 */
export async function dbTry<T>(
  op: (db: Database) => Promise<T>,
  message: string,
): Promise<Result<T, AppError>> {
  const dbResult = getDatabase()
  if (dbResult.isErr()) return err(dbResult.error)
  try {
    return ok(await op(dbResult.value))
  } catch (error) {
    if (isAppError(error)) return err(error)
    const detail = error instanceof Error ? error.message : String(error)
    logger.error(`Database operation failed: ${message}`, {
      error: detail,
      cause:
        error instanceof Error && error.cause ? String(error.cause) : undefined,
    })
    return err(new DatabaseError(message, { error: detail }))
  }
}

/** Transaction handle type for helpers that run inside db.transaction(). */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0]
export type DbOrTx = Database | Tx
