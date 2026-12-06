/**
 * Installments and buy-now-pay-later (M16). The purchase is recognised ONCE
 * as an expense on the purchase date; the unpaid part is a liability on the
 * plan's own ledger account. Installment payments only reduce that
 * liability (explicit fees and late fees are separate expenses).
 */
import { sql } from "drizzle-orm";
import { bigint, char, check, date, foreignKey, index, pgEnum, pgTable, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { categories, financialAccounts, ledgerAccounts, transactions } from "./finance";
import { currencies } from "./reference";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const bnplChargeKind = pgEnum("bnpl_charge_kind", ["late_fee"]);

export const bnplPlans = pgTable(
  "bnpl_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    merchant: text("merchant").notNull(),
    purchaseDate: date("purchase_date").notNull(),
    /** Full purchase price (the expense). */
    priceMinor: bigint("price_minor", { mode: "bigint" }).notNull(),
    downPaymentMinor: bigint("down_payment_minor", { mode: "bigint" }).notNull().default(sql`0`),
    currency: char("currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    categoryId: uuid("category_id").notNull(),
    cashAccountId: uuid("cash_account_id"),
    ledgerAccountId: uuid("ledger_account_id").notNull(),
    purchaseTransactionId: uuid("purchase_transaction_id"),
    settlementTransactionId: uuid("settlement_transaction_id"),
    notes: text("notes"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("bnpl_plans_id_tenant_key").on(t.id, t.tenantId),
    check("bnpl_plans_amounts", sql`${t.priceMinor} > 0 and ${t.downPaymentMinor} >= 0 and ${t.downPaymentMinor} < ${t.priceMinor}`),
    check("bnpl_plans_text_length", sql`char_length(${t.provider}) between 1 and 80 and char_length(${t.merchant}) between 1 and 120`),
    foreignKey({ name: "bnpl_plans_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }),
    foreignKey({ name: "bnpl_plans_cash_fk", columns: [t.cashAccountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }),
    foreignKey({ name: "bnpl_plans_ledger_fk", columns: [t.ledgerAccountId, t.tenantId], foreignColumns: [ledgerAccounts.id, ledgerAccounts.tenantId] }),
    foreignKey({ name: "bnpl_plans_purchase_fk", columns: [t.purchaseTransactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
    foreignKey({ name: "bnpl_plans_settlement_fk", columns: [t.settlementTransactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
    index("bnpl_plans_tenant_idx").on(t.tenantId),
  ],
);

/** The schedule as the provider gave it (unequal amounts allowed). Paid = its payment transaction is live. */
export const bnplInstallments = pgTable(
  "bnpl_installments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    planId: uuid("plan_id").notNull(),
    no: smallint("no").notNull(),
    dueDate: date("due_date").notNull(),
    /** Principal part (reduces the liability). */
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    /** Explicit provider fee charged with this installment (an expense, not principal). */
    feeMinor: bigint("fee_minor", { mode: "bigint" }).notNull().default(sql`0`),
    paymentTransactionId: uuid("payment_transaction_id"),
    paidOn: date("paid_on"),
  },
  (t) => [
    unique("bnpl_installments_plan_no_key").on(t.planId, t.no),
    check("bnpl_installments_amounts", sql`${t.amountMinor} > 0 and ${t.feeMinor} >= 0`),
    foreignKey({ name: "bnpl_installments_plan_fk", columns: [t.planId, t.tenantId], foreignColumns: [bnplPlans.id, bnplPlans.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "bnpl_installments_payment_fk", columns: [t.paymentTransactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
    index("bnpl_installments_due_idx").on(t.tenantId, t.dueDate),
  ],
);

/** Late fees and other actual charges, each its own expense transaction (M16-F06). */
export const bnplCharges = pgTable(
  "bnpl_charges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    planId: uuid("plan_id").notNull(),
    kind: bnplChargeKind("kind").notNull(),
    installmentNo: smallint("installment_no"),
    chargedOn: date("charged_on").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    transactionId: uuid("transaction_id").notNull(),
    note: text("note"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("bnpl_charges_amount", sql`${t.amountMinor} > 0`),
    foreignKey({ name: "bnpl_charges_plan_fk", columns: [t.planId, t.tenantId], foreignColumns: [bnplPlans.id, bnplPlans.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "bnpl_charges_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);
