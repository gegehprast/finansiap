import { err, ok, type Result } from "@bunkit/result"
import {
  type AppError,
  NotFoundError,
  ValidationError,
} from "@core/core/errors"
import { assets, type User, users } from "@core/db/schemas"
import { seedUserCategories } from "@core/db/seed"
import { dbTry } from "@core/db/try"
import { asc, eq } from "drizzle-orm"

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

/**
 * One installation, one user. The first start creates them (with the
 * default categories); there is no login. An imported backup replaces them.
 */
let localUserId: string | null = null

export function currentUserId(): string {
  if (!localUserId) throw new Error("No local user yet")
  return localUserId
}

export async function ensureLocalUser(): Promise<Result<User, AppError>> {
  const existing = await dbTry(
    (db) => db.select().from(users).orderBy(asc(users.createdAt)).limit(1),
    "Failed to load the user",
  )
  if (existing.isErr()) return err(existing.error)
  const [found] = existing.value
  if (found) {
    localUserId = found.id
    return ok(found)
  }
  const created = await dbTry(async (db) => {
    const [user] = await db
      .insert(users)
      .values({
        email: "me@device.local",
        passwordHash: "-",
        role: "admin",
        displayCurrency: "USD",
      })
      .returning()
    if (!user) throw new Error("Insert returned nothing")
    return user
  }, "Failed to create the user")
  if (created.isErr()) return err(created.error)
  const seeded = await seedUserCategories(created.value.id)
  if (seeded.isErr()) return err(seeded.error)
  localUserId = created.value.id
  return ok(created.value)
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
