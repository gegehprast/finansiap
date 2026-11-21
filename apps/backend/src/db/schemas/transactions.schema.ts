import {
  CATEGORY_KINDS,
  LINE_KINDS,
  TX_KINDS,
  TX_ORIGINS,
  TX_STATUSES,
} from "@finansiap/shared"
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core"
import { foreignId, primaryId, timestamps } from "./_helpers"
import { receipts } from "./receipts.schema"
import { users } from "./users.schema"
import { accounts } from "./wallets.schema"

/** Atomic amount column: integer count of the asset's smallest unit. */
export function atomic(name: string) {
  return numeric(name, { precision: 78, scale: 0 })
}

/**
 * Categories (per user).
 */
export const categories = pgTable(
  "categories",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind", { enum: CATEGORY_KINDS }).notNull(),
    icon: text("icon"),
    color: text("color"),
    parentId: uuid("parent_id").references((): AnyPgColumn => categories.id, {
      onDelete: "set null",
    }),
    archived: boolean("archived").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps(),
  },
  (t) => [index("categories_user_idx").on(t.userId)],
)

export type Category = typeof categories.$inferSelect

/**
 * Counterparties: merchants / people. Learns aliases and defaults from use.
 */
export const counterparties = pgTable(
  "counterparties",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Lower-cased raw names seen on receipts ("grab*food 123"). */
    aliases: text("aliases").array().notNull().default([]),
    defaultCategoryId: foreignId("default_category_id", () => categories.id, {
      onDelete: "set null",
    }),
    defaultAccountId: foreignId("default_account_id", () => accounts.id, {
      onDelete: "set null",
    }),
    /**
     * How many saved transactions in a row agreed on defaultCategoryId. The
     * category is only trusted over the model's guess from 2 on, so one
     * unnoticed mistake isn't repeated forever.
     */
    categoryConfirmations: integer("category_confirmations")
      .notNull()
      .default(1),
    useCount: integer("use_count").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [index("counterparties_user_idx").on(t.userId)],
)

export type Counterparty = typeof counterparties.$inferSelect

/**
 * Transactions: the header of a money movement. Amounts live in postings.
 */
export const transactions = pgTable(
  "transactions",
  {
    id: primaryId(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: TX_KINDS }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    description: text("description"),
    counterpartyId: foreignId("counterparty_id", () => counterparties.id, {
      onDelete: "set null",
    }),
    /**
     * The name as written on this transaction ("SPBU 34.15807"). The linked
     * counterparty is the merchant it is filed under ("Pertamina").
     */
    counterpartyLabel: text("counterparty_label"),
    /** Marketplace / app it went through ("Tokopedia"); the counterparty is the seller. */
    platform: text("platform"),
    categoryId: foreignId("category_id", () => categories.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    tags: text("tags").array().notNull().default([]),
    status: text("status", { enum: TX_STATUSES })
      .notNull()
      .default("confirmed"),
    reviewNote: text("review_note"),
    origin: text("origin", { enum: TX_ORIGINS }).notNull().default("manual"),
    receiptId: foreignId("receipt_id", () => receipts.id, {
      onDelete: "set null",
    }),
    recurringRuleId: uuid("recurring_rule_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps({ withTimezone: true }),
  },
  (t) => [
    index("transactions_occurred_idx").on(t.occurredAt),
    index("transactions_created_by_idx").on(t.createdBy),
    index("transactions_status_idx").on(t.status),
  ],
)

export type Transaction = typeof transactions.$inferSelect
export type NewTransaction = typeof transactions.$inferInsert

/**
 * Postings: the legs of a transaction. Balance of an account = sum(amount).
 */
export const postings = pgTable(
  "postings",
  {
    id: primaryId(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    /** Signed atomic amount. Negative = money leaves the account. */
    amount: atomic("amount").notNull(),
    /** USD value at the time of the transaction (frozen for reporting). */
    usdValue: numeric("usd_value", { precision: 38, scale: 8 }),
    isFee: boolean("is_fee").notNull().default(false),
  },
  (t) => [
    index("postings_tx_idx").on(t.transactionId),
    index("postings_account_idx").on(t.accountId),
  ],
)

export type Posting = typeof postings.$inferSelect
export type NewPosting = typeof postings.$inferInsert

/**
 * Line items from a receipt (informational; the posting holds the total).
 */
export const lineItems = pgTable(
  "line_items",
  {
    id: primaryId(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    /** item | tax | service | tip | discount (see LINE_KINDS). */
    kind: text("kind", { enum: LINE_KINDS }).notNull().default("item"),
    name: text("name").notNull(),
    quantity: numeric("quantity", { precision: 20, scale: 6 }),
    /** Line total, atomic units of the transaction's main asset. */
    amount: atomic("amount").notNull(),
    categoryId: foreignId("category_id", () => categories.id, {
      onDelete: "set null",
    }),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("line_items_tx_idx").on(t.transactionId)],
)

export type LineItem = typeof lineItems.$inferSelect
