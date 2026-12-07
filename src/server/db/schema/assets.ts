/**
 * Investments and assets (M19). Each asset has its own ledger account (code 14xx)
 * carrying its cost basis. Market/manual valuations are stored separately and
 * never post to the ledger: a revaluation is not income and not cash.
 */
import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, integer, numeric, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { financialAccounts, ledgerAccounts, transactions } from "./finance";
import { loans } from "./loans";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const assetKind = pgEnum("asset_kind", ["stock", "fund", "property", "vehicle", "gold", "business_equity", "other"]);
export const assetTradeKind = pgEnum("asset_trade_kind", ["buy", "sell", "dividend"]);

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    kind: assetKind("kind").notNull(),
    name: text("name").notNull(),
    symbol: text("symbol"),
    currency: text("currency").notNull(),
    ledgerAccountId: uuid("ledger_account_id")
      .notNull()
      .references(() => ledgerAccounts.id),
    /** Broker / investment account (financial account of kind investment) the holding sits in. */
    investmentAccountId: uuid("investment_account_id"),
    /** Financing for a property or vehicle (M19-F03): shown against the asset, counted once as a liability. */
    linkedLoanId: uuid("linked_loan_id").references(() => loans.id, { onDelete: "set null" }),
    weightGrams: numeric("weight_grams", { precision: 14, scale: 3 }),
    /** Fineness 0-1, e.g. 0.9160 for 22k. */
    purity: numeric("purity", { precision: 5, scale: 4 }),
    ownershipBp: integer("ownership_bp"),
    notes: text("notes"),
    archivedAt: ts("archived_at"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("assets_tenant_idx").on(t.tenantId),
    check("assets_gold", sql`${t.kind} <> 'gold' or (${t.weightGrams} > 0 and ${t.purity} > 0 and ${t.purity} <= 1)`),
    check("assets_ownership", sql`${t.ownershipBp} is null or ${t.ownershipBp} between 1 and 10000`),
    foreignKey({ name: "assets_investment_account_fk", columns: [t.investmentAccountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }),
  ],
);

/** Buys, sells and dividends (M19-F02/F07/F08). Units are for stocks and funds. */
export const assetTrades = pgTable(
  "asset_trades",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    kind: assetTradeKind("kind").notNull(),
    occurredOn: date("occurred_on").notNull(),
    units: numeric("units", { precision: 20, scale: 6 }),
    /** Buy: price x units (cost basis, fees excluded). Sell: gross proceeds. Dividend: cash received. */
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    feesMinor: bigint("fees_minor", { mode: "bigint" }).notNull().default(sql`0`),
    /** Sell only: average cost of the units sold, and proceeds - fees - cost. */
    costMinor: bigint("cost_minor", { mode: "bigint" }),
    realizedMinor: bigint("realized_minor", { mode: "bigint" }),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("asset_trades_asset_idx").on(t.assetId),
    check("asset_trades_amounts", sql`${t.amountMinor} >= 0 and ${t.feesMinor} >= 0`),
  ],
);

/** Dated valuations (M19-F04/F05/F09). Earlier values are kept; one per asset per day. */
export const assetValuations = pgTable(
  "asset_valuations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    valuedOn: date("valued_on").notNull(),
    /** Stocks/funds: price per unit. Gold: price per gram of pure (24k) gold. */
    unitPriceMinor: bigint("unit_price_minor", { mode: "bigint" }),
    /** Property, vehicle, other: whole value. Business equity: value of 100% of the company. */
    valueMinor: bigint("value_minor", { mode: "bigint" }),
    source: text("source").notNull().default("manual"),
    note: text("note"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("asset_valuations_asset_day_key").on(t.assetId, t.valuedOn),
    check("asset_valuations_one", sql`(${t.unitPriceMinor} is null) <> (${t.valueMinor} is null)`),
    check("asset_valuations_positive", sql`coalesce(${t.unitPriceMinor}, ${t.valueMinor}) >= 0`),
  ],
);
