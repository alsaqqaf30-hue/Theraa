/**
 * M08 bank alerts read from pasted SMS text or a screenshot. Only the REDACTED snippet is stored
 * (no OTP codes, full numbers or balances), and it is deleted after the workspace retention period.
 * OTP messages keep no text and no hash at all.
 */
import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { captureDrafts } from "./capture";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export interface SmsFields {
  amount: string | null;
  currency: string | null;
  merchant: string | null;
  last4: string | null;
  date: string | null;
  reference: string | null;
  confidence: { amount: "high" | "medium" | "low" | null; date: "high" | "medium" | "low" | null; merchant: "high" | "medium" | "low" | null };
}

export const smsExtractions = pgTable(
  "sms_extractions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    source: text("source").notNull(),
    /** sha256 of the normalised message, for "same alert pasted twice"; null for OTP messages. */
    messageHash: text("message_hash"),
    snippet: text("snippet"),
    kind: text("kind").notNull(),
    fields: jsonb("fields").$type<SmsFields>().notNull(),
    status: text("status").notNull(),
    candidateAccountIds: jsonb("candidate_account_ids").$type<string[]>().notNull().default([]),
    draftId: uuid("draft_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [
    index("sms_extractions_tenant_idx").on(t.tenantId, t.createdAt),
    index("sms_extractions_expiry_idx").on(t.expiresAt),
    uniqueIndex("sms_extractions_hash_idx").on(t.tenantId, t.messageHash).where(sql`${t.messageHash} is not null`),
    check("sms_extractions_source", sql`${t.source} in ('paste', 'screenshot')`),
    check("sms_extractions_status", sql`${t.status} in ('draft', 'needs_account', 'needs_review', 'no_transaction', 'dismissed')`),
    check("sms_extractions_snippet_len", sql`${t.snippet} is null or char_length(${t.snippet}) <= 400`),
    foreignKey({ name: "sms_extractions_draft_fk", columns: [t.draftId, t.tenantId], foreignColumns: [captureDrafts.id, captureDrafts.tenantId] }).onDelete("set null"),
  ],
);

export const smsSettings = pgTable(
  "sms_settings",
  {
    tenantId: uuid("tenant_id")
      .primaryKey()
      .references(() => tenants.id, { onDelete: "cascade" }),
    retentionDays: integer("retention_days").notNull().default(30),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [check("sms_settings_retention", sql`${t.retentionDays} between 1 and 365`)],
);
