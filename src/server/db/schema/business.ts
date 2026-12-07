/**
 * Business receivables and payables (M20/M21): clients and suppliers,
 * invoices and bills, and the payments / credit notes / write-offs applied
 * to them. Accrual basis: an issued invoice or approved bill posts once;
 * every later movement is its own posted transaction.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, char, check, date, foreignKey, index, integer, numeric, pgEnum, pgTable, smallint, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { categories, transactions } from "./finance";
import { currencies } from "./reference";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const partyKind = pgEnum("party_kind", ["client", "supplier"]);
export const bizDocKind = pgEnum("biz_doc_kind", ["invoice", "bill"]);
export const bizDocStatus = pgEnum("biz_doc_status", ["draft", "submitted", "approved", "issued", "rejected", "void"]);
export const bizEventKind = pgEnum("biz_event_kind", ["payment", "credit_note", "write_off"]);
export const bizConfidence = pgEnum("biz_confidence", ["high", "medium", "low"]);

export const parties = pgTable(
  "parties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    kind: partyKind("kind").notNull(),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    taxId: text("tax_id"),
    paymentTermsDays: smallint("payment_terms_days").notNull().default(30),
    notes: text("notes"),
    createdAt: ts("created_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("parties_id_tenant_key").on(t.id, t.tenantId),
    check("parties_name_length", sql`char_length(${t.name}) between 1 and 160`),
    check("parties_terms", sql`${t.paymentTermsDays} between 0 and 365`),
    index("parties_tenant_kind_idx").on(t.tenantId, t.kind),
  ],
);

export const bizDocs = pgTable(
  "biz_docs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    kind: bizDocKind("kind").notNull(),
    partyId: uuid("party_id").notNull(),
    /** Invoice number (unique per workspace) or the supplier's bill reference. */
    number: text("number").notNull(),
    issueDate: date("issue_date").notNull(),
    dueDate: date("due_date").notNull(),
    currency: char("currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    status: bizDocStatus("status").notNull().default("draft"),
    subtotalMinor: bigint("subtotal_minor", { mode: "bigint" }).notNull(),
    taxMinor: bigint("tax_minor", { mode: "bigint" }).notNull(),
    totalMinor: bigint("total_minor", { mode: "bigint" }).notNull(),
    postingTransactionId: uuid("posting_transaction_id"),
    /** Expected collection / payment date and confidence (M20-F09); a forecast only, never posted. */
    expectedDate: date("expected_date"),
    confidence: bizConfidence("confidence").notNull().default("medium"),
    /** Bills only: the client this cost is attributed to (M20-F10). */
    clientId: uuid("client_id"),
    notes: text("notes"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    submittedByUserId: text("submitted_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approvedByUserId: text("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("biz_docs_id_tenant_key").on(t.id, t.tenantId),
    check("biz_docs_totals", sql`${t.subtotalMinor} >= 0 and ${t.taxMinor} >= 0 and ${t.totalMinor} = ${t.subtotalMinor} + ${t.taxMinor} and ${t.totalMinor} > 0`),
    check("biz_docs_dates", sql`${t.dueDate} >= ${t.issueDate}`),
    check("biz_docs_number_length", sql`char_length(${t.number}) between 1 and 60`),
    foreignKey({ name: "biz_docs_party_fk", columns: [t.partyId, t.tenantId], foreignColumns: [parties.id, parties.tenantId] }),
    foreignKey({ name: "biz_docs_client_fk", columns: [t.clientId, t.tenantId], foreignColumns: [parties.id, parties.tenantId] }),
    foreignKey({ name: "biz_docs_posting_fk", columns: [t.postingTransactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
    index("biz_docs_tenant_kind_idx").on(t.tenantId, t.kind, t.dueDate),
    // M20-F02: an invoice number is used once per workspace (void ones free it again).
    uniqueIndex("biz_docs_invoice_number_idx").on(t.tenantId, t.number).where(sql`${t.kind} = 'invoice' and ${t.status} <> 'void'`),
  ],
);

export const bizDocLines = pgTable(
  "biz_doc_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    docId: uuid("doc_id").notNull(),
    lineNo: smallint("line_no").notNull(),
    description: text("description").notNull(),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
    unitPriceMinor: bigint("unit_price_minor", { mode: "bigint" }).notNull(),
    /** Tax rate in basis points (500 = 5 % VAT). */
    taxRateBp: integer("tax_rate_bp").notNull().default(0),
    categoryId: uuid("category_id").notNull(),
    netMinor: bigint("net_minor", { mode: "bigint" }).notNull(),
    taxMinor: bigint("tax_minor", { mode: "bigint" }).notNull(),
  },
  (t) => [
    unique("biz_doc_lines_doc_line_key").on(t.docId, t.lineNo),
    check("biz_doc_lines_amounts", sql`${t.netMinor} > 0 and ${t.taxMinor} >= 0 and ${t.taxRateBp} between 0 and 10000`),
    foreignKey({ name: "biz_doc_lines_doc_fk", columns: [t.docId, t.tenantId], foreignColumns: [bizDocs.id, bizDocs.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "biz_doc_lines_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }),
  ],
);

/** Payments (one transaction may pay several documents), credit notes and write-offs. Counted only while the transaction is live. */
export const bizDocEvents = pgTable(
  "biz_doc_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    docId: uuid("doc_id").notNull(),
    kind: bizEventKind("kind").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    occurredOn: date("occurred_on").notNull(),
    transactionId: uuid("transaction_id").notNull(),
    note: text("note"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("biz_doc_events_amount", sql`${t.amountMinor} > 0`),
    foreignKey({ name: "biz_doc_events_doc_fk", columns: [t.docId, t.tenantId], foreignColumns: [bizDocs.id, bizDocs.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "biz_doc_events_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
    index("biz_doc_events_doc_idx").on(t.docId),
  ],
);

export const businessSettings = pgTable("business_settings", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  /** M21-F07: bills need a second person with posting rights to approve. */
  billApprovalRequired: boolean("bill_approval_required").notNull().default(false),
  /** M03-F16: nothing may be posted on or before this date without `periods:manage`. */
  lockedThrough: date("locked_through"),
  /** M03-F12: owner withdrawals post to drawings (sole owner) or dividends (company). */
  ownerDrawAs: text("owner_draw_as").notNull().default("drawings"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
