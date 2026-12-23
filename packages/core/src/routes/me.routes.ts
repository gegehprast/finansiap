import { createRoute } from "@bunkit/server"
import { fail, requireUserId } from "@core/core/http"
import { authMiddleware } from "@core/middlewares/auth.middleware"
import { getUser, toPublicUser, updateProfile } from "@core/services/users"
import { z } from "zod"

export const UserSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    name: z.string().nullable(),
    role: z.enum(["admin", "member"]),
    displayCurrency: z.string(),
    createdAt: z.string(),
  })
  .meta({ id: "User" })

createRoute("GET", "/auth/me")
  .openapi({ operationId: "me", summary: "The device's user", tags: ["Me"] })
  .security()
  .middlewares(authMiddleware())
  .response(UserSchema)
  .handler(async ({ ctx, res }) => {
    const user = await getUser(requireUserId(ctx))
    if (user.isErr()) return fail(res, user.error)
    return res.ok(toPublicUser(user.value))
  })

createRoute("PATCH", "/auth/me")
  .openapi({
    operationId: "updateMe",
    summary: "Update profile",
    tags: ["Me"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(
    z.object({
      name: z.string().max(100).nullish(),
      displayCurrency: z.string().max(20).optional(),
    }),
  )
  .response(UserSchema)
  .handler(async ({ ctx, body, res }) => {
    const user = await updateProfile(requireUserId(ctx), body)
    if (user.isErr()) return fail(res, user.error)
    return res.ok(toPublicUser(user.value))
  })
