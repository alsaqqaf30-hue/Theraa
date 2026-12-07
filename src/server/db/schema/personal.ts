/**
 * Personal finance (M02): family-support recipients, money paid on behalf of
 * someone else (receivables) with their repayments, and a yearly giving target.
 */
import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { transactions } from "./finance";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** M02-F04: a dependant or household recipient. Name only; no contact details are stored. */
export const personalRecipients = pgTable(
  "personal_recipients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    relation: text("relation"),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("personal_recipients_id_tenant_key").on(t.id, t.tenantId),
    index("personal_recipients_tenant_idx").on(t.tenantId),
    check("personal_recipients_name", sql`length(trim(${t.name})) between 1 and 80`),
  ],
);

/** One recipient per transaction. */
export const transactionRecipients = pgTable(
  "transaction_recipients",
  {
    tenantId: uuid("tenant_id").notNull(),
    transactionId: uuid("transaction_id").notNull(),
    recipientId: uuid("recipient_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.transactionId] }),
    index("transaction_recipients_recipient_idx").on(t.recipientId),
    foreignKey({ name: "transaction_recipients_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "transaction_recipients_recipient_fk", columns: [t.recipientId, t.tenantId], foreignColumns: [personalRecipients.id, personalRecipients.tenantId] }).onDelete("cascade"),
  ],
);

/** M02-F07: money paid for another person (DR 1900 / CR bank). Repayments clear it; neither is income or expense. */
export const personalReceivables = pgTable(
  "personal_receivables",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    person: text("person").notNull(),
    description: text("description"),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    currency: text("currency").notNull(),
    incurredOn: date("incurred_on").notNull(),
    transactionId: uuid("transaction_id").notNull(),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("personal_receivables_id_tenant_key").on(t.id, t.tenantId),
    index("personal_receivables_tenant_idx").on(t.tenantId),
    check("personal_receivables_amount", sql`${t.amountMinor} > 0`),
    foreignKey({ name: "personal_receivables_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);

export const personalReceivablePayments = pgTable(
  "personal_receivable_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    receivableId: uuid("receivable_id").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    paidOn: date("paid_on").notNull(),
    transactionId: uuid("transaction_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("personal_receivable_payments_rec_idx").on(t.receivableId),
    check("personal_receivable_payments_amount", sql`${t.amountMinor} > 0`),
    foreignKey({ name: "personal_receivable_payments_rec_fk", columns: [t.receivableId, t.tenantId], foreignColumns: [personalReceivables.id, personalReceivables.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "personal_receivable_payments_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);

/** M02-F08: optional yearly giving target (base currency). */
export const givingTargets = pgTable(
  "giving_targets",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    targetMinor: bigint("target_minor", { mode: "bigint" }).notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.year] }), check("giving_targets_amount", sql`${t.targetMinor} > 0`), check("giving_targets_year", sql`${t.year} between 2000 and 2100`)],
);
