import { WALLET_ROLES, WALLET_TYPES } from "@finansiap/shared"
import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { foreignId, primaryId, timestamps } from "./_helpers"
import { assets } from "./assets.schema"
import { users } from "./users.schema"

/**
 * Wallets: a place money lives (cash, bank account, e-wallet, crypto address).
 * Access is always via wallet_members (the creator is an owner member).
 */
export const wallets = pgTable("wallets", {
  id: primaryId(),
  name: text("name").notNull(),
  type: text("type", { enum: WALLET_TYPES }).notNull(),
  icon: text("icon"),
  color: text("color"),
  /** Bank / provider name, e.g. "BCA", "GoPay", "Ledger". */
  institution: text("institution"),
  /** Crypto address or account number (display only — never used on-chain). */
  address: text("address"),
  /** Chain for crypto wallets, e.g. "ethereum", "base", "solana". */
  network: text("network"),
  /** Card/account last-4 digits to match receipts ("VISA ••4421"). */
  cardLast4: text("card_last4").array().notNull().default([]),
  note: text("note"),
  archived: boolean("archived").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  createdBy: foreignId("created_by", () => users.id, {
    onDelete: "set null",
  }),
  ...timestamps(),
})

export type Wallet = typeof wallets.$inferSelect
export type NewWallet = typeof wallets.$inferInsert

export const walletMembers = pgTable(
  "wallet_members",
  {
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: WALLET_ROLES }).notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.walletId, t.userId] }),
    index("wallet_members_user_idx").on(t.userId),
  ],
)

export type WalletMember = typeof walletMembers.$inferSelect

/**
 * Accounts: one asset held in one wallet. A bank wallet usually has one
 * (its currency); a crypto wallet has one per token.
 */
export const accounts = pgTable(
  "accounts",
  {
    id: primaryId(),
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "restrict" }),
    archived: boolean("archived").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("accounts_wallet_asset_idx").on(t.walletId, t.assetId)],
)

export type Account = typeof accounts.$inferSelect
