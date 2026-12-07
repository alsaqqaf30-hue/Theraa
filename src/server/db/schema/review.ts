/**
 * Transaction tags (M06-F14) and duplicate-review exceptions (M06-F17).
 *
 * - transaction_tags: many tags per transaction; a transaction tagged
 *   "travel" and "client" stays ONE transaction (tags never touch the ledger).
 * - duplicate_exceptions: a pair of transactions the user confirmed are both
 *   legitimate (e.g. two equal coffees on the same day). Stored as an ordered
 *   pair (a < b) so it is recorded once; the pair is never flagged again.
 */
import { sql } from "drizzle-orm";
import { check, foreignKey, index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { transactions } from "./finance";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const transactionTags = pgTable(
  "transaction_tags",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    transactionId: uuid("transaction_id").notNull(),
    tag: text("tag").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.transactionId, t.tag] }),
    foreignKey({ columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }).onDelete("cascade"),
    index("transaction_tags_tenant_tag_idx").on(t.tenantId, t.tag),
    check("transaction_tags_length", sql`char_length(${t.tag}) between 1 and 30`),
  ],
);

export const duplicateExceptions = pgTable(
  "duplicate_exceptions",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    aId: uuid("a_id").notNull(),
    bId: uuid("b_id").notNull(),
    decidedBy: text("decided_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.aId, t.bId] }),
    foreignKey({ columns: [t.aId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }).onDelete("cascade"),
    foreignKey({ columns: [t.bId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }).onDelete("cascade"),
    check("duplicate_exceptions_ordered", sql`${t.aId} < ${t.bId}`),
  ],
);
