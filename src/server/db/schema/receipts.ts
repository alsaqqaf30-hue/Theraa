/**
 * M09 receipts: what was read from a receipt and what it is linked to. The image/PDF itself is NOT
 * stored (file storage, decision D09, is open); only the extracted fields are kept.
 */
import { sql } from "drizzle-orm";
import { bigint, char, check, date, foreignKey, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { captureDrafts } from "./capture";
import { categories, transactions } from "./finance";
import { tenants } from "./tenancy";
import type { ReceiptFields } from "@/lib/capture/receipt";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const receipts = pgTable(
  "receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    source: text("source").notNull(),
    fileName: text("file_name"),
    merchant: text("merchant"),
    receiptDate: date("receipt_date"),
    currency: char("currency", { length: 3 }),
    grossMinor: bigint("gross_minor", { mode: "bigint" }),
    fields: jsonb("fields").$type<ReceiptFields>().notNull(),
    status: text("status").notNull(),
    suggestedCategoryId: uuid("suggested_category_id"),
    suggestionReason: text("suggestion_reason"),
    candidateTransactionIds: jsonb("candidate_transaction_ids").$type<string[]>().notNull().default([]),
    draftId: uuid("draft_id"),
    transactionId: uuid("transaction_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("receipts_tenant_idx").on(t.tenantId, t.createdAt),
    index("receipts_txn_idx").on(t.tenantId, t.transactionId),
    check("receipts_source", sql`${t.source} in ('photo', 'image', 'pdf', 'text')`),
    check("receipts_status", sql`${t.status} in ('review', 'match_suggested', 'matched', 'dismissed')`),
    check("receipts_matched", sql`(${t.status} = 'matched') = (${t.transactionId} is not null)`),
    foreignKey({ name: "receipts_category_fk", columns: [t.suggestedCategoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }),
    foreignKey({ name: "receipts_draft_fk", columns: [t.draftId, t.tenantId], foreignColumns: [captureDrafts.id, captureDrafts.tenantId] }).onDelete("set null"),
    foreignKey({ name: "receipts_txn_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);
