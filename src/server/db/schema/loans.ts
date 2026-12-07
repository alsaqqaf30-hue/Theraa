/**
 * Debts and loans (M15). A loan has its own ledger account (a liability for
 * money borrowed, a receivable asset for money lent), so the outstanding
 * principal is always the ledger balance. Payments, write-offs and the
 * disbursement are normal posted transactions; this table only adds the
 * terms (rate, term, due dates) and which installment a payment settled.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, char, check, date, foreignKey, index, integer, pgEnum, pgTable, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { financialAccounts, ledgerAccounts, transactions } from "./finance";
import { currencies } from "./reference";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const loanDirection = pgEnum("loan_direction", ["borrowed", "lent"]);
export const loanPaymentKind = pgEnum("loan_payment_kind", ["installment", "extra", "writeoff"]);

export const loans = pgTable(
  "loans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    direction: loanDirection("direction").notNull(),
    /** Lender (borrowed) or borrower (lent). */
    counterparty: text("counterparty").notNull(),
    principalMinor: bigint("principal_minor", { mode: "bigint" }).notNull(),
    currency: char("currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    /** Annual rate in basis points: 0 = interest-free, 550 = 5.50 %. */
    annualRateBp: integer("annual_rate_bp").notNull().default(0),
    termMonths: smallint("term_months").notNull(),
    startDate: date("start_date").notNull(),
    firstDueDate: date("first_due_date").notNull(),
    ledgerAccountId: uuid("ledger_account_id").notNull(),
    /** Where the money came in / went out at the start (null = an existing loan recorded against opening balance equity). */
    cashAccountId: uuid("cash_account_id"),
    disbursementTransactionId: uuid("disbursement_transaction_id"),
    reminders: boolean("reminders").notNull().default(true),
    notes: text("notes"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("loans_id_tenant_key").on(t.id, t.tenantId),
    check("loans_principal_positive", sql`${t.principalMinor} > 0`),
    check("loans_rate_range", sql`${t.annualRateBp} between 0 and 10000`),
    check("loans_term_range", sql`${t.termMonths} between 1 and 600`),
    check("loans_counterparty_length", sql`char_length(${t.counterparty}) between 1 and 120`),
    foreignKey({ name: "loans_ledger_fk", columns: [t.ledgerAccountId, t.tenantId], foreignColumns: [ledgerAccounts.id, ledgerAccounts.tenantId] }),
    foreignKey({ name: "loans_cash_fk", columns: [t.cashAccountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }),
    foreignKey({ name: "loans_disbursement_fk", columns: [t.disbursementTransactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
    index("loans_tenant_idx").on(t.tenantId),
  ],
);

/** One row per repayment / extra payment / write-off; the money is in `transactionId`. A voided transaction un-does the row. */
export const loanPayments = pgTable(
  "loan_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    loanId: uuid("loan_id").notNull(),
    kind: loanPaymentKind("kind").notNull(),
    installmentNo: smallint("installment_no"),
    paidOn: date("paid_on").notNull(),
    principalMinor: bigint("principal_minor", { mode: "bigint" }).notNull(),
    interestMinor: bigint("interest_minor", { mode: "bigint" }).notNull().default(sql`0`),
    transactionId: uuid("transaction_id").notNull(),
    note: text("note"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("loan_payments_amounts", sql`${t.principalMinor} >= 0 and ${t.interestMinor} >= 0 and ${t.principalMinor} + ${t.interestMinor} > 0`),
    check("loan_payments_installment", sql`(${t.kind} = 'installment') = (${t.installmentNo} is not null)`),
    foreignKey({ name: "loan_payments_loan_fk", columns: [t.loanId, t.tenantId], foreignColumns: [loans.id, loans.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "loan_payments_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
    index("loan_payments_loan_idx").on(t.loanId),
  ],
);
