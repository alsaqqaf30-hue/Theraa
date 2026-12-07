/** M05-F08 statement reconciliations per money account. */
import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { financialAccounts, transactions } from "./finance";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const accountReconciliations = pgTable(
  "account_reconciliations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    financialAccountId: uuid("financial_account_id").notNull(),
    statementDate: date("statement_date").notNull(),
    /** Statement closing balance and the recorded cleared balance, account currency, minor units. */
    statementBalanceMinor: bigint("statement_balance_minor", { mode: "bigint" }).notNull(),
    recordedBalanceMinor: bigint("recorded_balance_minor", { mode: "bigint" }).notNull(),
    differenceMinor: bigint("difference_minor", { mode: "bigint" }).notNull(),
    status: text("status").notNull(),
    adjustmentTransactionId: uuid("adjustment_transaction_id"),
    reconciledAt: ts("reconciled_at"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("account_reconciliations_account_idx").on(t.tenantId, t.financialAccountId, t.statementDate),
    check("account_reconciliations_status", sql`${t.status} in ('open', 'closed')`),
    check("account_reconciliations_closed", sql`(${t.status} = 'closed') = (${t.reconciledAt} is not null)`),
    foreignKey({ name: "account_reconciliations_account_fk", columns: [t.financialAccountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }),
    foreignKey({ name: "account_reconciliations_adj_fk", columns: [t.adjustmentTransactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);
