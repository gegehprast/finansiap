import { err, ok, type Result } from "@bunkit/result"
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm"
import { hashPassword, verifyPassword } from "@/auth/auth.service"
import { config } from "@/config"
import {
  type AppError,
  ConflictError,
  ForbiddenError,
  InvalidCredentialsError,
  NotFoundError,
  ValidationError,
} from "@/core/errors"
import { assets, invites, type User, users } from "@/db/schemas"
import { seedUserCategories } from "@/db/seed"
import { dbTry } from "@/db/try"

export interface PublicUser {
  id: string
  email: string
  name: string | null
  role: "admin" | "member"
  displayCurrency: string
  createdAt: string
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    displayCurrency: user.displayCurrency,
    createdAt: user.createdAt.toISOString(),
  }
}

export async function countUsers(): Promise<Result<number, AppError>> {
  return dbTry(async (db) => {
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(users)
    return row?.n ?? 0
  }, "Failed to count users")
}

export async function registrationStatus(): Promise<
  Result<{ hasUsers: boolean; signupOpen: boolean }, AppError>
> {
  const count = await countUsers()
  if (count.isErr()) return err(count.error)
  return ok({
    hasUsers: count.value > 0,
    signupOpen: count.value === 0 || config.ALLOW_SIGNUP,
  })
}

/**
 * Register. The very first account becomes admin and needs no invite.
 * After that an invite code is required unless ALLOW_SIGNUP=true.
 */
export async function registerUser(input: {
  email: string
  password: string
  name?: string
  inviteCode?: string
  displayCurrency?: string
}): Promise<Result<User, AppError>> {
  const email = input.email.trim().toLowerCase()
  const passwordHash = await hashPassword(input.password)

  const created = await dbTry(
    (db) =>
      db.transaction(async (tx) => {
        // Serialise registrations so two "first users" can't both become admin.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(424242)`)
        const [countRow] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(users)
        const isFirst = (countRow?.n ?? 0) === 0

        let inviteId: string | null = null
        if (!isFirst && !config.ALLOW_SIGNUP) {
          const code = input.inviteCode?.trim()
          if (!code) {
            throw new ForbiddenError("Registration needs an invite code")
          }
          const [invite] = await tx
            .select()
            .from(invites)
            .where(
              and(
                eq(invites.code, code),
                isNull(invites.usedAt),
                gt(invites.expiresAt, new Date()),
              ),
            )
          if (!invite)
            throw new ForbiddenError("Invite code is invalid or expired")
          inviteId = invite.id
        }

        const [existing] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
        if (existing) throw new ConflictError("Email already registered")

        let displayCurrency = "USD"
        if (input.displayCurrency) {
          const [asset] = await tx
            .select({ code: assets.code })
            .from(assets)
            .where(eq(assets.code, input.displayCurrency.toUpperCase()))
          if (asset) displayCurrency = asset.code
        }

        const [user] = await tx
          .insert(users)
          .values({
            email,
            passwordHash,
            name: input.name?.trim() || null,
            role: isFirst ? "admin" : "member",
            displayCurrency,
          })
          .returning()
        if (!user) throw new Error("Insert returned nothing")

        if (inviteId) {
          await tx
            .update(invites)
            .set({ usedAt: new Date(), usedBy: user.id })
            .where(eq(invites.id, inviteId))
        }
        return user
      }),
    "Failed to register",
  )
  if (created.isErr()) return err(created.error)

  const seeded = await seedUserCategories(created.value.id)
  if (seeded.isErr()) return err(seeded.error)
  return ok(created.value)
}

let dummy: Promise<string> | null = null
function dummyHash(): Promise<string> {
  dummy ??= hashPassword("not-a-real-password")
  return dummy
}

const MAX_FAILED_LOGINS = 10
const LOCKOUT_MINUTES = 15

export async function authenticate(
  email: string,
  password: string,
): Promise<Result<User, AppError>> {
  const found = await dbTry(async (db) => {
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email.trim().toLowerCase()))
    return user ?? null
  }, "Failed to load user")
  if (found.isErr()) return err(found.error)
  const user = found.value
  if (!user) {
    // Spend comparable time to avoid account enumeration by timing.
    await verifyPassword(password, await dummyHash())
    return err(new InvalidCredentialsError())
  }
  if (user.lockoutUntil && user.lockoutUntil > new Date()) {
    return err(
      new ForbiddenError(
        "Too many failed attempts. Try again in a few minutes.",
      ),
    )
  }
  const valid = await verifyPassword(password, user.passwordHash)
  await dbTry(async (db) => {
    if (valid) {
      await db
        .update(users)
        .set({ failedLoginAttempts: 0, lockoutUntil: null })
        .where(eq(users.id, user.id))
    } else {
      const attempts = user.failedLoginAttempts + 1
      await db
        .update(users)
        .set({
          failedLoginAttempts: attempts,
          lockoutUntil:
            attempts >= MAX_FAILED_LOGINS
              ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000)
              : null,
        })
        .where(eq(users.id, user.id))
    }
  }, "Failed to record login attempt")
  return valid ? ok(user) : err(new InvalidCredentialsError())
}

export async function getUser(userId: string): Promise<Result<User, AppError>> {
  return dbTry(async (db) => {
    const [user] = await db.select().from(users).where(eq(users.id, userId))
    if (!user) throw new NotFoundError("User not found")
    return user
  }, "Failed to load user")
}

export async function updateProfile(
  userId: string,
  input: { name?: string | null; displayCurrency?: string },
): Promise<Result<User, AppError>> {
  return dbTry(async (db) => {
    const patch: Partial<User> = { updatedAt: new Date() }
    if (input.name !== undefined) patch.name = input.name?.trim() || null
    if (input.displayCurrency) {
      const [asset] = await db
        .select({ code: assets.code })
        .from(assets)
        .where(eq(assets.code, input.displayCurrency.toUpperCase()))
      if (!asset) {
        throw new ValidationError("Unknown currency", [
          { field: "displayCurrency", message: "Unknown currency" },
        ])
      }
      patch.displayCurrency = asset.code
    }
    const [user] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, userId))
      .returning()
    if (!user) throw new NotFoundError("User not found")
    return user
  }, "Failed to update profile")
}

export async function changePassword(
  userId: string,
  current: string,
  next: string,
): Promise<Result<void, AppError>> {
  const user = await getUser(userId)
  if (user.isErr()) return err(user.error)
  if (!(await verifyPassword(current, user.value.passwordHash))) {
    return err(new InvalidCredentialsError("Current password is wrong"))
  }
  const hash = await hashPassword(next)
  return dbTry(async (db) => {
    await db
      .update(users)
      .set({ passwordHash: hash, updatedAt: new Date() })
      .where(eq(users.id, userId))
  }, "Failed to change password")
}

// ---------------------------------------------------------------------------
// Invites (admin)
// ---------------------------------------------------------------------------

function inviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return Buffer.from(bytes).toString("base64url")
}

export async function createInvite(
  adminId: string,
  options: { note?: string; days?: number },
): Promise<Result<typeof invites.$inferSelect, AppError>> {
  return dbTry(async (db) => {
    const [invite] = await db
      .insert(invites)
      .values({
        code: inviteCode(),
        createdBy: adminId,
        note: options.note ?? null,
        expiresAt: new Date(Date.now() + (options.days ?? 7) * 86_400_000),
      })
      .returning()
    if (!invite) throw new Error("Insert returned nothing")
    return invite
  }, "Failed to create invite")
}

export async function listInvites(): Promise<
  Result<
    Array<typeof invites.$inferSelect & { usedByEmail: string | null }>,
    AppError
  >
> {
  return dbTry(async (db) => {
    const rows = await db
      .select({ invite: invites, usedByEmail: users.email })
      .from(invites)
      .leftJoin(users, eq(users.id, invites.usedBy))
      .orderBy(desc(invites.createdAt))
      .limit(100)
    return rows.map((r) => ({ ...r.invite, usedByEmail: r.usedByEmail }))
  }, "Failed to list invites")
}

export async function deleteInvite(
  id: string,
): Promise<Result<void, AppError>> {
  return dbTry(async (db) => {
    await db.delete(invites).where(eq(invites.id, id))
  }, "Failed to delete invite")
}

export async function listUsers(): Promise<Result<PublicUser[], AppError>> {
  return dbTry(async (db) => {
    const rows = await db.select().from(users).orderBy(users.createdAt)
    return rows.map(toPublicUser)
  }, "Failed to list users")
}
