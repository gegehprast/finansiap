import z from "zod"
import "@/types"
import { config } from "@/config"
import { logger } from "@/core/logger"
import { closeRedis, initRedis } from "@/core/redis"
import { shutdownManager } from "@/core/shutdown-manager"
import { seedAssets } from "@/db/seed"
import { startPriceRefresher, stopPriceRefresher } from "@/services/prices"
import { startScheduler, stopScheduler } from "@/services/recurring"
import {
  startInferenceWorker,
  stopInferenceWorker,
} from "@/workers/inference-worker"
import { server } from "./core/server"
import { closeDatabase, initDatabase } from "./db/client"

// Clear z.globalRegistry to avoid duplicate schema IDs on hot reload
z.globalRegistry.clear()

async function main() {
  logger.info("🚀 Starting Finansiap...")
  logger.debug("Environment configuration", {
    nodeEnv: config.NODE_ENV,
    port: config.PORT,
    host: config.HOST,
    ollama: config.OLLAMA_URL,
    model: config.OLLAMA_MODEL,
  })

  await import("@/routes")

  try {
    shutdownManager.setupSignalHandlers()
    shutdownManager.setupErrorHandlers()

    shutdownManager.onShutdown("main-cleanup", async () => {
      stopScheduler()
      stopPriceRefresher()
      await stopInferenceWorker()

      logger.info("Stopping server...")
      const stopServerResult = await server.stop()
      if (stopServerResult.isErr()) {
        logger.error("Error stopping server", { error: stopServerResult.error })
      }

      closeRedis()
      const closeDbResult = await closeDatabase(logger)
      if (closeDbResult.isErr()) {
        logger.error("Error closing database", { error: closeDbResult.error })
      }
    })

    const initDbResult = await initDatabase(logger)
    if (initDbResult.isErr()) throw initDbResult.error

    const redisResult = await initRedis()
    if (redisResult.isErr()) throw redisResult.error

    const seeded = await seedAssets()
    if (seeded.isErr()) throw seeded.error

    const serverStartResult = await server.start()
    if (serverStartResult.isErr()) throw serverStartResult.error

    startInferenceWorker()
    startPriceRefresher()
    startScheduler()

    logger.info(`✅ Finansiap ready at http://${config.HOST}:${config.PORT}`)
  } catch (error) {
    logger.error("Failed to start application", { error })
    await shutdownManager.shutdown("ERROR")
    process.exit(1)
  }
}

main()
