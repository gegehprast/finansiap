import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core"

/**
 * Device-level settings (one installation, one user): the scanner
 * endpoint and the like. Values are JSON.
 */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export type AppSetting = typeof appSettings.$inferSelect
