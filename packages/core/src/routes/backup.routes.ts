import { createRoute } from "@bunkit/server"
import { ValidationError } from "@core/core/errors"
import { fail } from "@core/core/http"
import { authMiddleware } from "@core/middlewares/auth.middleware"
import {
  exportDeviceBackup,
  importDeviceBackup,
} from "@core/services/device-backup"
import { z } from "zod"

createRoute("GET", "/api/backup")
  .openapi({
    operationId: "exportBackup",
    summary: "Everything on this device, as a .zip",
    tags: ["Backup"],
  })
  .security()
  .middlewares(authMiddleware())
  .handler(async ({ res }) => {
    const backup = await exportDeviceBackup()
    if (backup.isErr()) return fail(res, backup.error)
    const day = backup.value.manifest.exportedAt.slice(0, 10)
    return new Response(backup.value.zip as Uint8Array<ArrayBuffer>, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="finansiap-backup-${day}.zip"`,
      },
    })
  })

/** POST multipart/form-data with `file`: the backup .zip. Replaces everything. */
createRoute("POST", "/api/backup/import")
  .openapi({
    operationId: "importBackup",
    summary: "Replace everything on this device with a backup (multipart)",
    tags: ["Backup"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(
    z.object({
      exportedAt: z.string(),
      tables: z.record(z.string(), z.number()),
      files: z.number(),
    }),
  )
  .handler(async ({ req, res }) => {
    const form = await req.formData().catch(() => null)
    const file = form?.get("file")
    if (!file || typeof file === "string")
      return fail(res, new ValidationError("Choose a backup file"))
    const result = await importDeviceBackup(
      new Uint8Array(await file.arrayBuffer()),
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({
      exportedAt: result.value.manifest.exportedAt,
      tables: result.value.tables,
      files: result.value.manifest.files,
    })
  })
