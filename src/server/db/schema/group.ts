/**
 * Consolidated (group) reporting (M04). Everything here belongs to one user:
 * their reporting currency and rates, the ownership share they hold in each
 * business, and links between two transactions in two of their workspaces.
 * It never changes any workspace's ledger.
 */
import { sql } from "drizzle-orm";
import { char, check, date, index, integer, numeric, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { currencies } from "./reference";
import { tenants } from "./tenancy";
import { assets } from "./assets";
import { transactions } from "./finance";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const groupSettings = pgTable("group_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  reportingCurrency: char("reporting_currency", { length: 3 })
    .notNull()
    .references(() => currencies.code),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Units of `to` per 1 unit of `from`, valid from `asOf` (user-entered, documented). */
export const groupFxRates = pgTable(
  "group_fx_rates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    fromCurrency: char("from_currency", { length: 3 }).notNull().references(() => currencies.code),
    toCurrency: char("to_currency", { length: 3 }).notNull().references(() => currencies.code),
    rate: numeric("rate", { precision: 28, scale: 12 }).notNull(),
    asOf: date("as_of").notNull(),
    source: text("source"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("group_fx_rates_key").on(t.userId, t.fromCurrency, t.toCurrency, t.asOf),
    check("group_fx_rates_positive", sql`${t.rate} > 0`),
    check("group_fx_rates_pair", sql`${t.fromCurrency} <> ${t.toCurrency}`),
  ],
);

/** The user's share of a business, and the personal asset (if any) that already represents that stake. */
export const groupOwnership = pgTable(
  "group_ownership",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    ownershipBp: integer("ownership_bp").notNull(),
    stakeAssetId: uuid("stake_asset_id").references(() => assets.id, { onDelete: "set null" }),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.tenantId] }), check("group_ownership_bp", sql`${t.ownershipBp} between 1 and 10000`)],
);

/** Two records of one movement in two workspaces, eliminated once when both are in scope. */
export const groupLinks = pgTable(
  "group_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    aTenantId: uuid("a_tenant_id").notNull(),
    aTransactionId: uuid("a_transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    bTenantId: uuid("b_tenant_id").notNull(),
    bTransactionId: uuid("b_transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    note: text("note"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("group_links_user_idx").on(t.userId),
    unique("group_links_a_key").on(t.userId, t.aTransactionId),
    unique("group_links_b_key").on(t.userId, t.bTransactionId),
    check("group_links_kind", sql`${t.kind} in ('transfer', 'owner_contribution', 'owner_distribution', 'intercompany')`),
    check("group_links_two_workspaces", sql`${t.aTenantId} <> ${t.bTenantId}`),
  ],
);
