/** M07 statement import: a staged file (job) and its rows. Nothing reaches the ledger until rows are committed. */
import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { categories, financialAccounts, transactions } from "./finance";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export interface StatementMapping {
  headerRow: number;
  date: number;
  valueDate?: number | null;
  description: number;
  amount?: number | null;
  debit?: number | null;
  credit?: number | null;
  balance?: number | null;
  reference?: number | null;
  /** For a single signed amount column: is a positive value money in (default) or money out? */
  positiveIs?: "in" | "out";
}

export const statementImports = pgTable(
  "statement_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    financialAccountId: uuid("financial_account_id"),
    fileName: text("file_name").notNull(),
    fileHash: text("file_hash").notNull(),
    format: text("format").notNull(),
    detail: jsonb("detail").$type<{ delimiter?: string; encoding?: string; sheet?: string; layout?: string }>().notNull().default({}),
    /** needs_mapping → staged → committed / partly_committed → rolled_back */
    status: text("status").notNull(),
    mapping: jsonb("mapping").$type<StatementMapping | null>(),
    dateFormat: text("date_format"),
    /** The raw parsed table (text cells only, as read from the file). */
    rawTable: jsonb("raw_table").$type<string[][]>().notNull(),
    openingBalanceMinor: bigint("opening_balance_minor", { mode: "bigint" }),
    closingBalanceMinor: bigint("closing_balance_minor", { mode: "bigint" }),
    rowCount: integer("row_count").notNull().default(0),
    postedCount: integer("posted_count").notNull().default(0),
    errors: jsonb("errors").$type<string[]>().notNull().default([]),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("statement_imports_tenant_idx").on(t.tenantId, t.createdAt),
    unique("statement_imports_id_tenant_key").on(t.id, t.tenantId),
    check("statement_imports_status", sql`${t.status} in ('needs_mapping', 'staged', 'committed', 'partly_committed', 'rolled_back')`),
    check("statement_imports_format", sql`${t.format} in ('csv', 'xlsx')`),
    check("statement_imports_date_format", sql`${t.dateFormat} is null or ${t.dateFormat} in ('YMD', 'DMY', 'MDY')`),
    foreignKey({ name: "statement_imports_account_fk", columns: [t.financialAccountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }),
  ],
);

export const statementRows = pgTable(
  "statement_rows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    importId: uuid("import_id").notNull(),
    rowNo: integer("row_no").notNull(),
    /** Original cells, kept unchanged (dates and amounts as written). */
    raw: jsonb("raw").$type<string[]>().notNull(),
    occurredOn: date("occurred_on"),
    description: text("description"),
    /** Signed, account currency, minor units: + money in, − money out. */
    amountMinor: bigint("amount_minor", { mode: "bigint" }),
    balanceMinor: bigint("balance_minor", { mode: "bigint" }),
    reference: text("reference"),
    categoryId: uuid("category_id"),
    status: text("status").notNull(),
    issues: jsonb("issues").$type<string[]>().notNull().default([]),
    fingerprint: text("fingerprint"),
    matchedTransactionId: uuid("matched_transaction_id"),
    transactionId: uuid("transaction_id"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("statement_rows_import_idx").on(t.tenantId, t.importId, t.rowNo),
    index("statement_rows_fingerprint_idx").on(t.tenantId, t.fingerprint),
    check("statement_rows_status", sql`${t.status} in ('pending', 'approved', 'rejected', 'duplicate', 'posted', 'rolled_back')`),
    check("statement_rows_posted", sql`(${t.status} in ('posted', 'rolled_back')) = (${t.transactionId} is not null)`),
    foreignKey({ name: "statement_rows_import_fk", columns: [t.importId, t.tenantId], foreignColumns: [statementImports.id, statementImports.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "statement_rows_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }),
    foreignKey({ name: "statement_rows_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
    foreignKey({ name: "statement_rows_match_fk", columns: [t.matchedTransactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);
