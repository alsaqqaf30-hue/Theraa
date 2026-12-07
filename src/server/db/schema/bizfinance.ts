/**
 * Business finance (M03): projects and cost centres, reimbursements owed to
 * owners/employees, fixed assets with monthly depreciation, and the period lock.
 */
import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { categories, transactions } from "./finance";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** M03-F08 projects / campaigns and M03-F09 cost centres. */
export const bizDimensions = pgTable(
  "biz_dimensions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("biz_dimensions_name_key").on(t.tenantId, t.kind, t.name),
    unique("biz_dimensions_id_tenant_key").on(t.id, t.tenantId),
    check("biz_dimensions_kind", sql`${t.kind} in ('project', 'cost_center')`),
    check("biz_dimensions_name_len", sql`char_length(${t.name}) between 1 and 80`),
  ],
);

/** At most one project and one cost centre per transaction. */
export const transactionDimensions = pgTable(
  "transaction_dimensions",
  {
    tenantId: uuid("tenant_id").notNull(),
    transactionId: uuid("transaction_id").notNull(),
    kind: text("kind").notNull(),
    dimensionId: uuid("dimension_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.transactionId, t.kind] }),
    index("transaction_dimensions_dim_idx").on(t.dimensionId),
    check("transaction_dimensions_kind", sql`${t.kind} in ('project', 'cost_center')`),
    foreignKey({ name: "transaction_dimensions_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "transaction_dimensions_dim_fk", columns: [t.dimensionId, t.tenantId], foreignColumns: [bizDimensions.id, bizDimensions.tenantId] }).onDelete("cascade"),
  ],
);

/** M03-F13: an expense paid by an owner or employee, owed back until reimbursed. */
export const bizReimbursements = pgTable(
  "biz_reimbursements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    payee: text("payee").notNull(),
    categoryId: uuid("category_id").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    incurredOn: date("incurred_on").notNull(),
    expenseTransactionId: uuid("expense_transaction_id").notNull(),
    settledOn: date("settled_on"),
    settlementTransactionId: uuid("settlement_transaction_id"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("biz_reimbursements_tenant_idx").on(t.tenantId),
    check("biz_reimbursements_amount", sql`${t.amountMinor} > 0`),
    foreignKey({ name: "biz_reimbursements_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }),
  ],
);

/** M03-F15 fixed assets (straight line). Cost sits in 1500; depreciation accumulates in 1590. */
export const fixedAssets = pgTable(
  "fixed_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    costMinor: bigint("cost_minor", { mode: "bigint" }).notNull(),
    salvageMinor: bigint("salvage_minor", { mode: "bigint" }).notNull().default(sql`0`),
    lifeMonths: integer("life_months").notNull(),
    method: text("method").notNull().default("straight_line"),
    acquiredOn: date("acquired_on").notNull(),
    purchaseTransactionId: uuid("purchase_transaction_id"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("fixed_assets_tenant_idx").on(t.tenantId),
    check("fixed_assets_amounts", sql`${t.costMinor} > 0 and ${t.salvageMinor} >= 0 and ${t.salvageMinor} < ${t.costMinor}`),
    check("fixed_assets_life", sql`${t.lifeMonths} between 1 and 600`),
    check("fixed_assets_method", sql`${t.method} = 'straight_line'`),
  ],
);

export const fixedAssetDepreciation = pgTable(
  "fixed_asset_depreciation",
  {
    assetId: uuid("asset_id")
      .notNull()
      .references(() => fixedAssets.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id").notNull(),
    /** First day of the month depreciated. */
    period: date("period").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    transactionId: uuid("transaction_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.assetId, t.period] }), index("fixed_asset_depreciation_tenant_idx").on(t.tenantId)],
);
