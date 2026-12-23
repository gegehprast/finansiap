import { err, ok, type Result } from "@bunkit/result"
import { RateLimitError } from "@core/core/errors"

/**
 * In-memory stand-in for the few Redis commands the engine uses: locks,
 * a price cache, an idempotency map, counters and the scan queue. The app
 * runs in one process, so nothing has to survive a restart (the scan queue
 * is rebuilt from pending receipts on start).
 */

export const REDIS_KEYS = {
  inferenceQueue: "fa:queue:inference",
  rateLimit: (bucket: string, id: string) => `fa:rl:${bucket}:${id}`,
  fxLatest: "fa:fx:latest",
  fxFetchLock: "fa:fx:lock",
  schedulerLock: "fa:scheduler:lock",
  idempotency: (userId: string, key: string) => `fa:idem:${userId}:${key}`,
} as const

type Expiry = "EX" | "PX"

export class MemoryKv {
  private readonly values = new Map<string, { v: string; until: number }>()
  private readonly lists = new Map<string, string[]>()
  private readonly waiters = new Map<string, Array<(v: string) => void>>()

  private alive(key: string): string | null {
    const e = this.values.get(key)
    if (!e) return null
    if (e.until && e.until <= Date.now()) {
      this.values.delete(key)
      return null
    }
    return e.v
  }

  public async get(key: string): Promise<string | null> {
    return this.alive(key)
  }

  /** SET key value [EX seconds | PX ms] [NX]. Returns "OK", or null if NX failed. */
  public async set(
    key: string,
    value: string,
    ...args: Array<string | number>
  ): Promise<"OK" | null> {
    let until = 0
    let nx = false
    for (let i = 0; i < args.length; i++) {
      const a = String(args[i]).toUpperCase()
      if (a === "NX") nx = true
      else if (a === "EX" || a === "PX") {
        const n = Number(args[++i])
        until = Date.now() + ((a as Expiry) === "EX" ? n * 1000 : n)
      }
    }
    if (nx && this.alive(key) !== null) return null
    this.values.set(key, { v: value, until })
    return "OK"
  }

  public async del(key: string): Promise<number> {
    const had = this.values.delete(key) || this.lists.delete(key)
    return had ? 1 : 0
  }

  public async incr(key: string): Promise<number> {
    const e = this.values.get(key)
    const n = Number(this.alive(key) ?? "0") + 1
    this.values.set(key, { v: String(n), until: e?.until ?? 0 })
    return n
  }

  public async expire(key: string, seconds: number): Promise<number> {
    const e = this.values.get(key)
    if (!e) return 0
    e.until = Date.now() + seconds * 1000
    return 1
  }

  public async ttl(key: string): Promise<number> {
    const e = this.values.get(key)
    if (!e || this.alive(key) === null) return -2
    return e.until ? Math.ceil((e.until - Date.now()) / 1000) : -1
  }

  public async lpush(key: string, value: string): Promise<number> {
    const waiting = this.waiters.get(key)?.shift()
    if (waiting) {
      waiting(value)
      return 0
    }
    const list = this.lists.get(key) ?? []
    list.unshift(value)
    this.lists.set(key, list)
    return list.length
  }

  public async llen(key: string): Promise<number> {
    return this.lists.get(key)?.length ?? 0
  }

  /** Pop from the right, waiting up to `timeoutSeconds` (0 = forever). */
  public async brpop(
    key: string,
    timeoutSeconds: number,
  ): Promise<[string, string] | null> {
    const list = this.lists.get(key)
    const v = list?.pop()
    if (v !== undefined) return [key, v]
    return new Promise((resolve) => {
      const queue = this.waiters.get(key) ?? []
      const take = (value: string) => {
        clearTimeout(timer)
        resolve([key, value])
      }
      const timer =
        timeoutSeconds > 0
          ? setTimeout(() => {
              const q = this.waiters.get(key)
              const i = q?.indexOf(take) ?? -1
              if (q && i >= 0) q.splice(i, 1)
              resolve(null)
            }, timeoutSeconds * 1000)
          : undefined
      queue.push(take)
      this.waiters.set(key, queue)
    })
  }

  public clear(): void {
    this.values.clear()
    this.lists.clear()
  }
}

const kv = new MemoryKv()

export function redis(): MemoryKv {
  return kv
}

export function blockingRedis(): MemoryKv {
  return kv
}

/** Fixed-window rate limiter. Returns remaining requests, or err when exceeded. */
export async function hitRateLimit(
  bucket: string,
  id: string,
  limit: number,
  windowSeconds: number,
): Promise<Result<number, RateLimitError>> {
  const key = REDIS_KEYS.rateLimit(bucket, id)
  const count = await kv.incr(key)
  if (count === 1) await kv.expire(key, windowSeconds)
  if (count > limit) {
    const ttl = await kv.ttl(key)
    return err(
      new RateLimitError("Too many requests", ttl > 0 ? ttl : windowSeconds),
    )
  }
  return ok(limit - count)
}
