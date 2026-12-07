/**
 * Budget planning (M12): standing and monthly targets for expense and income
 * categories (with snooze), weekly/annual/custom period budgets, zero-based
 * envelopes with rollover policies, and saved templates.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { categories } from "./finance";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** month null = standing monthly target (every month); a dated row overrides one month (seasonal) or snoozes it. */
export const categoryTargets = pgTable(
  "category_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").notNull(),
    month: date("month"),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    snoozed: boolean("snoozed").notNull().default(false),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("category_targets_standing_key").on(t.tenantId, t.categoryId).where(sql`${t.month} is null`),
    uniqueIndex("category_targets_month_key").on(t.tenantId, t.categoryId, t.month).where(sql`${t.month} is not null`),
    check("category_targets_amount", sql`${t.amountMinor} >= 0`),
    check("category_targets_month_first", sql`${t.month} is null or extract(day from ${t.month}) = 1`),
    check("category_targets_snooze_month", sql`not ${t.snoozed} or ${t.month} is not null`),
    foreignKey({ name: "category_targets_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }).onDelete("cascade"),
  ],
);

/** M12-F04: a budget over its own period; never mixed into monthly figures. */
export const periodBudgets = pgTable(
  "period_budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").notNull(),
    period: text("period").notNull(),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("period_budgets_tenant_idx").on(t.tenantId, t.startDate),
    check("period_budgets_period", sql`${t.period} in ('week', 'year', 'custom')`),
    check("period_budgets_range", sql`${t.endDate} >= ${t.startDate}`),
    check("period_budgets_amount", sql`${t.amountMinor} > 0`),
    foreignKey({ name: "period_budgets_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }).onDelete("cascade"),
  ],
);

/** M12-F09: money assigned to a spending envelope for a month. Not a ledger movement. */
export const envelopeAllocations = pgTable(
  "envelope_allocations",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    month: date("month").notNull(),
    categoryId: uuid("category_id").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.month, t.categoryId] }),
    check("envelope_allocations_amount", sql`${t.amountMinor} >= 0`),
    foreignKey({ name: "envelope_allocations_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }).onDelete("cascade"),
  ],
);

/** M12-F12: what happens to an envelope at month end. */
export const envelopePolicies = pgTable(
  "envelope_policies",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").notNull(),
    policy: text("policy").notNull(),
    refillMinor: bigint("refill_minor", { mode: "bigint" }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.categoryId] }),
    check("envelope_policies_policy", sql`${t.policy} in ('reset', 'carry', 'refill')`),
    check("envelope_policies_refill", sql`(${t.policy} = 'refill') = (${t.refillMinor} is not null and ${t.refillMinor} > 0)`),
    foreignKey({ name: "envelope_policies_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }).onDelete("cascade"),
  ],
);

/** One rollover per category per closed month (idempotency). */
export const envelopeRollovers = pgTable(
  "envelope_rollovers",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    fromMonth: date("from_month").notNull(),
    categoryId: uuid("category_id").notNull(),
    policy: text("policy").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.fromMonth, t.categoryId] })],
);

/** M12-F14: saved target sets. Items reference category names so they can be applied to another workspace. */
export const budgetTemplates = pgTable(
  "budget_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    items: jsonb("items").$type<{ categoryId: string; nameAr: string; nameEn: string; systemKey: string | null; kind: "income" | "expense"; amountMinor: string }[]>().notNull(),
    currency: text("currency").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("budget_templates_tenant_idx").on(t.tenantId), check("budget_templates_name", sql`length(trim(${t.name})) between 1 and 80`)],
);
