import { createRoute } from "@bunkit/server"
import { z } from "zod"
import { generateToken } from "@/auth/auth.service"
import { InternalError } from "@/core/errors"
import { fail, requireUserId } from "@/core/http"
import { hitRateLimit } from "@/core/redis"
import { adminMiddleware, authMiddleware } from "@/middlewares/auth.middleware"
import {
  authenticate,
  changePassword,
  createInvite,
  deleteInvite,
  getUser,
  listInvites,
  listUsers,
  registerUser,
  registrationStatus,
  toPublicUser,
  updateProfile,
} from "@/services/users"

const Password = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128, "Password must be less than 128 characters")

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

const AuthResponseSchema = z
  .object({ user: UserSchema, token: z.string() })
  .meta({ id: "AuthResponse" })

function clientIp(
  req: Request,
  server: { requestIP(r: Request): { address: string } | null },
): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    server.requestIP(req)?.address ||
    "unknown"
  )
}

createRoute("GET", "/auth/status")
  .openapi({
    operationId: "authStatus",
    summary: "Registration status",
    tags: ["Auth"],
  })
  .response(z.object({ hasUsers: z.boolean(), signupOpen: z.boolean() }))
  .handler(async ({ res }) => {
    const status = await registrationStatus()
    if (status.isErr()) return fail(res, status.error)
    return res.ok(status.value)
  })

createRoute("POST", "/auth/register")
  .openapi({ operationId: "register", summary: "Register", tags: ["Auth"] })
  .body(
    z.object({
      email: z.email(),
      password: Password,
      name: z.string().max(100).optional(),
      inviteCode: z.string().max(100).optional(),
      displayCurrency: z.string().max(20).optional(),
    }),
  )
  .response(AuthResponseSchema)
  .handler(async ({ req, body, res, bunServer }) => {
    const limited = await hitRateLimit(
      "register",
      clientIp(req, bunServer),
      10,
      3600,
    )
    if (limited.isErr()) return fail(res, limited.error)
    const user = await registerUser(body)
    if (user.isErr()) return fail(res, user.error)
    const token = await generateToken(user.value.id, user.value.email)
    if (token.isErr())
      return fail(res, new InternalError("Failed to issue token"))
    return res.created({ user: toPublicUser(user.value), token: token.value })
  })

createRoute("POST", "/auth/login")
  .openapi({ operationId: "login", summary: "Login", tags: ["Auth"] })
  .body(z.object({ email: z.email(), password: z.string().max(128) }))
  .response(AuthResponseSchema)
  .handler(async ({ req, body, res, bunServer }) => {
    const limited = await hitRateLimit(
      "login",
      `${clientIp(req, bunServer)}:${body.email.toLowerCase()}`,
      10,
      60,
    )
    if (limited.isErr()) return fail(res, limited.error)
    const user = await authenticate(body.email, body.password)
    if (user.isErr()) return fail(res, user.error)
    const token = await generateToken(user.value.id, user.value.email)
    if (token.isErr())
      return fail(res, new InternalError("Failed to issue token"))
    return res.ok({ user: toPublicUser(user.value), token: token.value })
  })

createRoute("GET", "/auth/me")
  .openapi({ operationId: "me", summary: "Current user", tags: ["Auth"] })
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
    tags: ["Auth"],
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

createRoute("POST", "/auth/password")
  .openapi({
    operationId: "changePassword",
    summary: "Change password",
    tags: ["Auth"],
  })
  .security()
  .middlewares(authMiddleware())
  .body(z.object({ current: z.string().max(128), next: Password }))
  .response(z.object({ ok: z.boolean() }))
  .handler(async ({ ctx, body, res }) => {
    const result = await changePassword(
      requireUserId(ctx),
      body.current,
      body.next,
    )
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

const InviteSchema = z
  .object({
    id: z.string(),
    code: z.string(),
    note: z.string().nullable(),
    expiresAt: z.string(),
    usedAt: z.string().nullable(),
    usedByEmail: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: "Invite" })

createRoute("GET", "/api/admin/invites")
  .openapi({
    operationId: "listInvites",
    summary: "List invites",
    tags: ["Admin"],
  })
  .security()
  .middlewares(authMiddleware(), adminMiddleware())
  .response(z.array(InviteSchema))
  .handler(async ({ res }) => {
    const list = await listInvites()
    if (list.isErr()) return fail(res, list.error)
    return res.ok(
      list.value.map((i) => ({
        id: i.id,
        code: i.code,
        note: i.note,
        expiresAt: i.expiresAt.toISOString(),
        usedAt: i.usedAt?.toISOString() ?? null,
        usedByEmail: i.usedByEmail,
        createdAt: i.createdAt.toISOString(),
      })),
    )
  })

createRoute("POST", "/api/admin/invites")
  .openapi({
    operationId: "createInvite",
    summary: "Create invite",
    tags: ["Admin"],
  })
  .security()
  .middlewares(authMiddleware(), adminMiddleware())
  .body(
    z.object({
      note: z.string().max(200).optional(),
      days: z.number().int().min(1).max(90).optional(),
    }),
  )
  .response(InviteSchema)
  .handler(async ({ ctx, body, res }) => {
    const invite = await createInvite(requireUserId(ctx), body)
    if (invite.isErr()) return fail(res, invite.error)
    const i = invite.value
    return res.created({
      id: i.id,
      code: i.code,
      note: i.note,
      expiresAt: i.expiresAt.toISOString(),
      usedAt: null,
      usedByEmail: null,
      createdAt: i.createdAt.toISOString(),
    })
  })

createRoute("DELETE", "/api/admin/invites/:id")
  .openapi({
    operationId: "deleteInvite",
    summary: "Delete invite",
    tags: ["Admin"],
  })
  .security()
  .middlewares(authMiddleware(), adminMiddleware())
  .response(z.object({ ok: z.boolean() }))
  .handler(async ({ params, res }) => {
    const result = await deleteInvite(params.id)
    if (result.isErr()) return fail(res, result.error)
    return res.ok({ ok: true })
  })

createRoute("GET", "/api/admin/users")
  .openapi({ operationId: "listUsers", summary: "List users", tags: ["Admin"] })
  .security()
  .middlewares(authMiddleware(), adminMiddleware())
  .response(z.array(UserSchema))
  .handler(async ({ res }) => {
    const list = await listUsers()
    if (list.isErr()) return fail(res, list.error)
    return res.ok(list.value)
  })
