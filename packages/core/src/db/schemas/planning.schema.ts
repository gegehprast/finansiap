import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { primaryId, timestamps } from "./_helpers"
import { categories } from "./transactions.schema"
import { users } from "./users.schema"

/**
 * Monthly budget per category, in a currency of the user's choice.
 */
export const budgets = pgTable(
  "budgets",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    /** Decimal amount per month in `currency`. */
    amount: numeric("amount", { precision: 38, scale: 8 }).notNull(),
    currency: text("currency").notNull(),
    /** Unspent money (or overspending) carries into the next month. */
    rollover: boolean("rollover").notNull().default(false),
    ...timestamps(),
  },
  (t) => [uniqueIndex("budgets_user_category_idx").on(t.userId, t.categoryId)],
)

export type Budget = typeof budgets.$inferSelect

export const RECURRING_INTERVALS = [
  "daily",
  "weekly",
  "monthly",
  "yearly",
] as const
export type RecurringInterval = (typeof RECURRING_INTERVALS)[number]

/**
 * Recurring transactions (subscriptions, salary). `template` is a
 * CreateTransaction input; the scheduler materialises it when due.
 */
export const recurringRules = pgTable(
  "recurring_rules",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    template: jsonb("template").notNull(),
    interval: text("interval", { enum: RECURRING_INTERVALS }).notNull(),
    every: integer("every").notNull().default(1),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }),
    /** Create as needs_review so the user confirms the actual amount. */
    requireReview: boolean("require_review").notNull().default(false),
    active: boolean("active").notNull().default(true),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [index("recurring_next_idx").on(t.active, t.nextRunAt)],
)

export type RecurringRule = typeof recurringRules.$inferSelect

/**
 * Recurring-pattern suggestions the user dismissed ("not a subscription").
 * `key` identifies the pattern: kind + counterparty.
 */
export const recurringDismissals = pgTable(
  "recurring_dismissals",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("recurring_dismissals_user_key_idx").on(t.userId, t.key)],
)
