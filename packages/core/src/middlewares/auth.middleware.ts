import type { MiddlewareArgs, MiddlewareFn } from "@bunkit/server"
import { currentUserId } from "@core/services/users"

/**
 * No login on a phone: every request acts as the installation's one user.
 * Routes keep calling authMiddleware() so they read the same as before.
 */
export function authMiddleware(): MiddlewareFn {
  return async ({ ctx, next }: MiddlewareArgs) => {
    ctx.userId = currentUserId()
    return next()
  }
}
