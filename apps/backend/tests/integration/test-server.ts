import { err, ok, type Result } from "@bunkit/result"
import { z } from "zod"
import { config } from "@/config"
import { type AppError, toAppError } from "@/core/errors"
import { logger } from "@/core/logger"
import { closeRedis, initRedis } from "@/core/redis"
import { server } from "@/core/server"
import { closeDatabase, initDatabase } from "@/db/client"
import { seedAssets } from "@/db/seed"

export interface TestServer {
  start: () => Promise<Result<void, AppError>>
  stop: () => Promise<Result<void, AppError>>
  getBaseUrl: () => string
}

/**
 * Integration tests wipe their database. Refuse to run against anything that
 * isn't clearly a test database (e.g. `bun test` from the repo root, where
 * apps/backend/.env.test is not loaded).
 */
export function assertTestDatabase(): void {
  const dbName = new URL(config.DATABASE_URL).pathname.slice(1)
  if (config.NODE_ENV !== "test" || !dbName.endsWith("_test")) {
    throw new Error(
      `Refusing to run integration tests against "${dbName}" (NODE_ENV=${config.NODE_ENV}). Run them from apps/backend (bun run backend:test).`,
    )
  }
}

export async function createTestServer(): Promise<TestServer> {
  assertTestDatabase()
  console.log("Creating test server...", config.PORT)
  const baseUrl = `http://localhost:${config.PORT || 3099}`
  let isStarted = false

  return {
    async start(): Promise<Result<void, AppError>> {
      if (isStarted) {
        return ok(undefined)
      }

      try {
        // Clear z.globalRegistry to avoid duplicate schema IDs
        z.globalRegistry.clear()

        // Load routes
        await import("@/routes")

        // Initialize database (will skip if already initialized)
        const initDbResult = await initDatabase()
        if (initDbResult.isErr()) {
          return err(initDbResult.error)
        }

        const redisResult = await initRedis()
        if (redisResult.isErr()) {
          return err(redisResult.error)
        }
        await seedAssets()

        // Start server
        const serverStartResult = await server.start()
        if (serverStartResult.isErr()) {
          return err(toAppError(serverStartResult.error))
        }

        isStarted = true
        logger.info(`Test server started at ${baseUrl}`)
        return ok(undefined)
      } catch (error) {
        return err(toAppError(error))
      }
    },

    async stop(): Promise<Result<void, AppError>> {
      if (!isStarted) {
        return ok(undefined)
      }

      try {
        // Stop server
        const stopServerResult = await server.stop()
        if (stopServerResult.isErr()) {
          logger.error("Error stopping test server", {
            error: stopServerResult.error,
          })
        }

        closeRedis()

        // Close database
        const closeDbResult = await closeDatabase(logger)
        if (closeDbResult.isErr()) {
          logger.error("Error closing database", { error: closeDbResult.error })
        }

        isStarted = false
        logger.info("Test server stopped")
        return ok(undefined)
      } catch (error) {
        return err(toAppError(error))
      }
    },

    getBaseUrl(): string {
      return baseUrl
    },
  }
}
