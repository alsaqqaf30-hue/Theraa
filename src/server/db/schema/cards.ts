/**
 * Credit card management (M17). The card itself is a financial account of
 * kind credit_card (a liability); this adds the issuer, masked number, limit,
 * provider-stated statements, interest/fee charges and rewards.
 */
import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, pgEnum, pgTable, primaryKey, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { financialAccounts, transactions } from "./finance";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const cardChargeKind = pgEnum("card_charge_kind", ["interest", "annual_fee", "other_fee"]);
export const cardRewardKind = pgEnum("card_reward_kind", ["points", "cashback"]);

export const cardProfiles = pgTable(
  "card_profiles",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull(),
    issuer: text("issuer"),
    /** Only the last four digits are ever stored. */
    last4: text("last4"),
    limitMinor: bigint("limit_minor", { mode: "bigint" }),
    /** Day of month the statement usually closes, and days from close to due. Used for defaults only. */
    statementDay: smallint("statement_day"),
    dueDays: smallint("due_days"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.accountId] }),
    check("card_profiles_last4", sql`${t.last4} is null or ${t.last4} ~ '^[0-9]{4}$'`),
    check("card_profiles_limit", sql`${t.limitMinor} is null or ${t.limitMinor} > 0`),
    check("card_profiles_days", sql`(${t.statementDay} is null or ${t.statementDay} between 1 and 28) and (${t.dueDays} is null or ${t.dueDays} between 0 and 60)`),
    foreignKey({ name: "card_profiles_account_fk", columns: [t.accountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }).onDelete("cascade"),
  ],
);

/** What the bank's statement said (M17-F03/F06). Payment progress is computed from real payments. */
export const cardStatements = pgTable(
  "card_statements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    accountId: uuid("account_id").notNull(),
    closeDate: date("close_date").notNull(),
    dueDate: date("due_date").notNull(),
    statementBalanceMinor: bigint("statement_balance_minor", { mode: "bigint" }).notNull(),
    minimumDueMinor: bigint("minimum_due_minor", { mode: "bigint" }).notNull(),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("card_statements_account_close_key").on(t.accountId, t.closeDate),
    check("card_statements_amounts", sql`${t.statementBalanceMinor} >= 0 and ${t.minimumDueMinor} >= 0 and ${t.minimumDueMinor} <= ${t.statementBalanceMinor}`),
    check("card_statements_dates", sql`${t.dueDate} >= ${t.closeDate}`),
    foreignKey({ name: "card_statements_account_fk", columns: [t.accountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }).onDelete("cascade"),
    index("card_statements_due_idx").on(t.tenantId, t.dueDate),
  ],
);

export const cardCharges = pgTable(
  "card_charges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    accountId: uuid("account_id").notNull(),
    kind: cardChargeKind("kind").notNull(),
    chargedOn: date("charged_on").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    transactionId: uuid("transaction_id").notNull(),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("card_charges_amount", sql`${t.amountMinor} > 0`),
    foreignKey({ name: "card_charges_account_fk", columns: [t.accountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "card_charges_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);

/**
 * Rewards ledger (M17-F10). Points are a count, never money: they are not in
 * the journal and never touch net worth. Actual cashback posts a real
 * transaction (transactionId) under the classification the user picked.
 */
export const cardRewards = pgTable(
  "card_rewards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    accountId: uuid("account_id").notNull(),
    kind: cardRewardKind("kind").notNull(),
    /** Points (whole units, +earned / −redeemed) or cashback in minor units of the card currency. */
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    occurredOn: date("occurred_on").notNull(),
    note: text("note"),
    transactionId: uuid("transaction_id"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("card_rewards_nonzero", sql`${t.amount} <> 0`),
    check("card_rewards_cashback_txn", sql`(${t.kind} = 'cashback') = (${t.transactionId} is not null)`),
    foreignKey({ name: "card_rewards_account_fk", columns: [t.accountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "card_rewards_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);
