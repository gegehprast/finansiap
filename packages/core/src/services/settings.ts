import { err, ok, type Result } from "@bunkit/result"
import type { AppError } from "@core/core/errors"
import { appSettings } from "@core/db/schemas"
import { dbTry } from "@core/db/try"
import { eq } from "drizzle-orm"
import { z } from "zod"

/**
 * Device settings stored in app_settings. Today: the scanner endpoint.
 * Scans are read by a model the user points the app at: Ollama on their
 * PC, or any OpenAI-compatible server. Without one, scans wait.
 */

export const ScannerSettingsSchema = z
  .object({
    /** Base URL: http://pc:11434 (Ollama) or https://host/v1 (OpenAI-compatible). */
    url: z.url().max(500),
    model: z.string().trim().min(1).max(200),
    /** Sent as a Bearer token; most local servers don't need one. */
    apiKey: z.string().max(500).nullish(),
  })
  .meta({ id: "ScannerSettings" })

export type ScannerSettings = z.infer<typeof ScannerSettingsSchema>

const SCANNER_KEY = "scanner"
let cached: ScannerSettings | null | undefined

export async function getScanner(): Promise<
  Result<ScannerSettings | null, AppError>
> {
  if (cached !== undefined) return ok(cached)
  const row = await dbTry(
    (db) =>
      db
        .select({ value: appSettings.value })
        .from(appSettings)
        .where(eq(appSettings.key, SCANNER_KEY)),
    "Failed to read settings",
  )
  if (row.isErr()) return err(row.error)
  const parsed = ScannerSettingsSchema.safeParse(row.value[0]?.value)
  cached = parsed.success ? parsed.data : null
  return ok(cached)
}

/** Save (or with null, remove) the scanner endpoint. */
export async function setScanner(
  next: ScannerSettings | null,
): Promise<Result<ScannerSettings | null, AppError>> {
  const value = next
    ? {
        url: next.url.trim().replace(/\/+$/, ""),
        model: next.model.trim(),
        apiKey: next.apiKey?.trim() || null,
      }
    : null
  const saved = await dbTry(async (db) => {
    if (!value) {
      await db.delete(appSettings).where(eq(appSettings.key, SCANNER_KEY))
      return
    }
    await db
      .insert(appSettings)
      .values({ key: SCANNER_KEY, value, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value, updatedAt: new Date() },
      })
  }, "Failed to save settings")
  if (saved.isErr()) return err(saved.error)
  cached = value
  return ok(value)
}

/** Forget the cached value (after a backup is imported). */
export function resetSettingsCache(): void {
  cached = undefined
}
