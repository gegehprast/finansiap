import { err, ok, type Result } from "@bunkit/result"
import { RedisClient } from "bun"
import { config } from "@/config"
import { RateLimitError, ServiceUnavailableError } from "@/core/errors"
import { logger } from "@/core/logger"

/**
 * Redis access. Two connections:
 * - `redis()`   general commands (cache, counters, queue pushes)
 * - `blocking()` dedicated to blocking pops so it never stalls other commands
 */
let main: RedisClient | null = null
let blockingClient: RedisClient | null = null

export const REDIS_KEYS = {
  inferenceQueue: "fa:queue:inference",
  rateLimit: (bucket: string, id: string) => `fa:rl:${bucket}:${id}`,
  fxLatest: "fa:fx:latest",
  fxFetchLock: "fa:fx:lock",
  schedulerLock: "fa:scheduler:lock",
  idempotency: (userId: string, key: string) => `fa:idem:${userId}:${key}`,
} as const

export async function initRedis(): Promise<
  Result<void, ServiceUnavailableError>
> {
  try {
    main = new RedisClient(config.REDIS_URL, { autoReconnect: true })
    await main.connect()
    blockingClient = new RedisClient(config.REDIS_URL, { autoReconnect: true })
    await blockingClient.connect()
    await main.send("PING", [])
    logger.info("✅ Redis connection established")
    return ok(undefined)
  } catch (error) {
    logger.error("Redis connection failed", {
      error: error instanceof Error ? error.message : String(error),
    })
    return err(new ServiceUnavailableError("Redis unavailable"))
  }
}

export function redis(): RedisClient {
  if (!main) throw new Error("Redis not initialised")
  return main
}

export function blockingRedis(): RedisClient {
  if (!blockingClient) throw new Error("Redis not initialised")
  return blockingClient
}

export function closeRedis(): void {
  main?.close()
  blockingClient?.close()
  main = null
  blockingClient = null
}

/**
 * Fixed-window rate limiter. Returns remaining requests, or err when exceeded.
 */
export async function hitRateLimit(
  bucket: string,
  id: string,
  limit: number,
  windowSeconds: number,
): Promise<Result<number, RateLimitError>> {
  const key = REDIS_KEYS.rateLimit(bucket, id)
  const count = await redis().incr(key)
  if (count === 1) await redis().expire(key, windowSeconds)
  if (count > limit) {
    const ttl = Number(await redis().send("TTL", [key]))
    return err(
      new RateLimitError("Too many requests", ttl > 0 ? ttl : windowSeconds),
    )
  }
  return ok(limit - count)
}
