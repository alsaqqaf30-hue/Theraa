/** M06-F13 merchant directory and M10-F06 user automation rules. */
import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { categories, financialAccounts } from "./finance";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const merchants = pgTable(
  "merchants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    phone: text("phone"),
    website: text("website"),
    notes: text("notes"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [unique("merchants_id_tenant_key").on(t.id, t.tenantId), check("merchants_name_len", sql`char_length(${t.name}) between 1 and 80`)],
);

export const merchantAliases = pgTable(
  "merchant_aliases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    merchantId: uuid("merchant_id").notNull(),
    alias: text("alias").notNull(),
    aliasNorm: text("alias_norm").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("merchant_aliases_norm_idx").on(t.tenantId, t.aliasNorm),
    foreignKey({ name: "merchant_aliases_merchant_fk", columns: [t.merchantId, t.tenantId], foreignColumns: [merchants.id, merchants.tenantId] }).onDelete("cascade"),
  ],
);

export const automationRules = pgTable(
  "automation_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    priority: integer("priority").notNull().default(100),
    merchantId: uuid("merchant_id"),
    /** Free phrase when the rule is not tied to a directory merchant. */
    phrase: text("phrase"),
    kind: text("kind"),
    categoryId: uuid("category_id"),
    financialAccountId: uuid("financial_account_id"),
    active: boolean("active").notNull().default(true),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("automation_rules_tenant_idx").on(t.tenantId, t.priority),
    check("automation_rules_target", sql`(${t.merchantId} is not null) <> (${t.phrase} is not null)`),
    check("automation_rules_action", sql`${t.categoryId} is not null or ${t.financialAccountId} is not null`),
    check("automation_rules_kind", sql`${t.kind} is null or ${t.kind} in ('expense', 'income')`),
    check("automation_rules_priority", sql`${t.priority} between 1 and 1000`),
    foreignKey({ name: "automation_rules_merchant_fk", columns: [t.merchantId, t.tenantId], foreignColumns: [merchants.id, merchants.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "automation_rules_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "automation_rules_account_fk", columns: [t.financialAccountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }).onDelete("cascade"),
  ],
);
