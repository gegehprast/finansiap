import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core"
import { foreignId, primaryId, timestamps } from "./_helpers"

export const USER_ROLES = ["admin", "member"] as const
export type UserRole = (typeof USER_ROLES)[number]

/**
 * Users table
 */
export const users = pgTable("users", {
  id: primaryId(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name"),
  role: text("role", { enum: USER_ROLES }).notNull().default("member"),
  /** Currency the user views totals in. Conversion goes through USD. */
  displayCurrency: text("display_currency").notNull().default("USD"),
  failedLoginAttempts: integer("failed_login_attempts").notNull().default(0),
  lockoutUntil: timestamp("lockout_until"),
  ...timestamps(),
})

export type User = typeof users.$inferSelect
export type NewUser = typeof users.$inferInsert

/**
 * Invite codes for registration when ALLOW_SIGNUP=false.
 */
export const invites = pgTable("invites", {
  id: primaryId(),
  code: text("code").notNull().unique(),
  createdBy: foreignId("created_by", () => users.id, {
    onDelete: "cascade",
  }).notNull(),
  usedBy: foreignId("used_by", () => users.id, { onDelete: "set null" }),
  note: text("note"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export type Invite = typeof invites.$inferSelect
