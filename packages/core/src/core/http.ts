import type { ResponseBuilder } from "@bunkit/server"
import type { AppError } from "@core/core/errors"

/**
 * Turn an AppError into the standard JSON error response
 * ({ message, code, details }) with its HTTP status.
 */
export function fail<T>(res: ResponseBuilder<T>, error: AppError): Response {
  return res.json(
    {
      message: error.message,
      code: error.code,
      ...(error.statusCode < 500 && error.details !== undefined
        ? { details: error.details }
        : {}),
    },
    error.statusCode,
  )
}

/** The authenticated user id. authMiddleware guarantees it is present. */
export function requireUserId(ctx: { userId?: string }): string {
  if (!ctx.userId) throw new Error("authMiddleware missing on route")
  return ctx.userId
}
