#!/usr/bin/env bun
/**
 * Write the API contract the app's UI is typed against:
 * apps/frontend/src/generated/openapi.json and openapi.d.ts.
 * Run after changing routes: `bun run openapi:generate` from the repo root.
 */
import { join } from "node:path"
import { generateOpenApiSpec, SecuritySchemes } from "@bunkit/server"
import "@core/types"
import "@core/routes"

const out = join(import.meta.dir, "../../../apps/frontend/src/generated")
const spec = generateOpenApiSpec({
  title: "Finansiap engine",
  version: "1.0.0",
  description: "The on-device API the app's UI calls in-process",
  securitySchemes: { bearerAuth: SecuritySchemes.bearerAuth() },
  servers: [],
})
if (spec.isErr()) throw spec.error
const jsonPath = join(out, "openapi.json")
await Bun.write(jsonPath, JSON.stringify(spec.value, null, 2))
const proc = Bun.spawn(
  [
    "bunx",
    "openapi-typescript",
    jsonPath,
    "--output",
    join(out, "openapi.d.ts"),
  ],
  { stdout: "inherit", stderr: "inherit" },
)
if ((await proc.exited) !== 0) process.exit(1)
