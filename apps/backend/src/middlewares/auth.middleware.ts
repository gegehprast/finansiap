import type { MiddlewareArgs, MiddlewareFn } from "@bunkit/server"
import { verifyToken } from "@/auth/auth.service"
import { getUser } from "@/services/users"

function unauthorized(message: string, code: string, status = 401): Response {
  return new Response(JSON.stringify({ message, code }), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

export function authMiddleware(): MiddlewareFn {
  return async ({ req, ctx, next }: MiddlewareArgs) => {
    const authHeader = req.headers.get("authorization")
    if (!authHeader?.startsWith("Bearer ")) {
      return unauthorized("No token", "no_token")
    }
    const tokenResult = await verifyToken(authHeader.slice(7))
    if (tokenResult.isErr()) {
      return unauthorized("Invalid token", "invalid_token")
    }
    ctx.userId = tokenResult.value.userId
    ctx.userEmail = tokenResult.value.email
    return next()
  }
}

/** Requires authMiddleware first. Loads the user and checks the admin role. */
export function adminMiddleware(): MiddlewareFn {
  return async ({ ctx, next }: MiddlewareArgs) => {
    if (!ctx.userId) return unauthorized("No token", "no_token")
    const user = await getUser(ctx.userId)
    if (user.isErr() || user.value.role !== "admin") {
      return unauthorized("Admins only", "forbidden", 403)
    }
    return next()
  }
}
