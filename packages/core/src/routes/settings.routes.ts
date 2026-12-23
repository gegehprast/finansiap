import { createRoute } from "@bunkit/server"
import { fail } from "@core/core/http"
import { authMiddleware } from "@core/middlewares/auth.middleware"
import { inferenceStatus } from "@core/services/inference/client"
import { requeueUnscanned } from "@core/services/receipts"
import {
  getScanner,
  ScannerSettingsSchema,
  setScanner,
} from "@core/services/settings"
import { z } from "zod"

export const InferenceStatusSchema = z
  .object({
    configured: z.boolean(),
    provider: z.enum(["ollama", "openai"]).nullable(),
    reachable: z.boolean(),
    url: z.string().nullable(),
    model: z.string().nullable(),
    modelAvailable: z.boolean(),
    models: z.array(z.string()),
    error: z.string().nullable(),
  })
  .meta({ id: "InferenceStatus" })

createRoute("GET", "/api/settings/scanner")
  .openapi({
    operationId: "getScanner",
    summary: "The scanner endpoint (null when not set up)",
    tags: ["Settings"],
  })
  .security()
  .middlewares(authMiddleware())
  .response(ScannerSettingsSchema.nullable())
  .handler(async ({ res }) => {
    const s = await getScanner()
    if (s.isErr()) return fail(res, s.error)
    return res.ok(s.value)
  })

createRoute("PUT", "/api/settings/scanner")
  .openapi({
    operationId: "setScanner",
    summary: "Set the scanner endpoint, or null to remove it",
    tags: ["Settings"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(z.object({ scanner: ScannerSettingsSchema.nullable() }))
  .response(ScannerSettingsSchema.nullable())
  .handler(async ({ body, res }) => {
    const s = await setScanner(body.scanner)
    if (s.isErr()) return fail(res, s.error)
    if (s.value) await requeueUnscanned()
    return res.ok(s.value)
  })

createRoute("POST", "/api/settings/scanner/test")
  .openapi({
    operationId: "testScanner",
    summary: "Check an endpoint before saving it",
    tags: ["Settings"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(ScannerSettingsSchema)
  .response(InferenceStatusSchema)
  .handler(async ({ body, res }) => {
    return res.ok(await inferenceStatus(body))
  })
