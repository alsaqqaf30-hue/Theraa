/**
 * Phase 5 capture, channels and follow-up (voice, in-app chat, WhatsApp,
 * reminders). Nothing here is a financial record: a capture draft only
 * becomes money when the user posts it explicitly, which creates a normal
 * transaction + balanced journal entry. Raw audio is never stored, and
 * channel logs keep status codes only, never message text.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  smallint,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { categories, financialAccounts, transactions } from "./finance";
import { currencies } from "./reference";
import { membershipRole } from "./enums";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const captureChannel = pgEnum("capture_channel", ["manual", "voice", "chat", "whatsapp_text", "whatsapp_voice", "call", "sms", "screenshot", "receipt"]);
export const captureDraftStatus = pgEnum("capture_draft_status", ["draft", "posted", "discarded"]);
export const captureKind = pgEnum("capture_kind", ["expense", "income"]);
export const integrationMode = pgEnum("integration_mode", ["simulation", "live"]);
export const outboundStatus = pgEnum("outbound_status", ["simulated", "sent", "delivered", "read", "failed", "blocked"]);
export const reminderChannel = pgEnum("reminder_channel", ["in_app", "whatsapp", "call", "push"]);
export const reminderOutcome = pgEnum("reminder_outcome", ["sent", "answered", "snoozed", "no_answer", "failed"]);

/**
 * One reviewed-but-not-posted expense or income, from any channel. Fields may
 * be NULL while incomplete; posting requires all of them. A channel event id
 * (WhatsApp message id, client request id) is unique per workspace so a
 * redelivered event cannot create a second draft.
 */
export const captureDrafts = pgTable(
  "capture_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    channel: captureChannel("channel").notNull(),
    sourceEventKey: text("source_event_key"),
    status: captureDraftStatus("status").notNull().default("draft"),
    kind: captureKind("kind").notNull().default("expense"),
    amountMinor: bigint("amount_minor", { mode: "bigint" }),
    currency: char("currency", { length: 3 }).references(() => currencies.code),
    occurredOn: date("occurred_on"),
    categoryId: uuid("category_id"),
    financialAccountId: uuid("financial_account_id"),
    description: text("description"),
    /** Units of base currency per 1 unit of `currency`; required to post a foreign-currency draft. */
    fxRate: numeric("fx_rate", { precision: 28, scale: 12 }),
    /** Optional split across categories: [{categoryId, amount}] (decimal strings), sums to the draft amount (M06-F05). */
    splits: jsonb("splits").$type<{ categoryId: string; amount: string }[]>(),
    /** Set when the draft pays a planned commitment occurrence (M14-F09). */
    commitmentId: uuid("commitment_id"),
    commitmentDueDate: date("commitment_due_date"),
    transactionId: uuid("transaction_id"),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("capture_drafts_id_tenant_key").on(t.id, t.tenantId),
    uniqueIndex("capture_drafts_event_idx")
      .on(t.tenantId, t.channel, t.sourceEventKey)
      .where(sql`${t.sourceEventKey} is not null`),
    index("capture_drafts_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
    check("capture_drafts_amount_positive", sql`${t.amountMinor} is null or ${t.amountMinor} > 0`),
    check("capture_drafts_fx_positive", sql`${t.fxRate} is null or ${t.fxRate} > 0`),
    check("capture_drafts_description_length", sql`${t.description} is null or char_length(${t.description}) <= 200`),
    check("capture_drafts_posted_has_txn", sql`(${t.status} = 'posted') = (${t.transactionId} is not null)`),
    foreignKey({ name: "capture_drafts_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }),
    foreignKey({
      name: "capture_drafts_account_fk",
      columns: [t.financialAccountId, t.tenantId],
      foreignColumns: [financialAccounts.id, financialAccounts.tenantId],
    }),
    foreignKey({ name: "capture_drafts_transaction_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);

/** "I didn't spend anything today" answers to a follow-up (chat, reminder, WhatsApp). */
export const spendCheckins = pgTable(
  "spend_checkins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    localDate: date("local_date").notNull(),
    channel: captureChannel("channel").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [unique("spend_checkins_once_key").on(t.userId, t.tenantId, t.localDate)],
);

/**
 * A WhatsApp number bound to a THARAA user after an in-app challenge. Only an
 * active (not revoked) identity is used; the default workspace is chosen by
 * the user in the app and re-authorised on every message.
 */
export const whatsappIdentities = pgTable(
  "whatsapp_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    phoneE164: text("phone_e164").notNull(),
    verifiedAt: ts("verified_at").notNull(),
    defaultTenantId: uuid("default_tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    allowPreviews: boolean("allow_previews").notNull().default(true),
    allowReminders: boolean("allow_reminders").notNull().default(false),
    /** Opt-in: answer "how much did I spend" with minimal totals over WhatsApp (M11-F14). Off by default. */
    allowSummaries: boolean("allow_summaries").notNull().default(false),
    /** Last inbound message: opens Meta's 24-hour customer-service window for free-form replies. */
    lastInboundAt: ts("last_inbound_at"),
    revokedAt: ts("revoked_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("whatsapp_identities_active_phone_idx").on(t.phoneE164).where(sql`${t.revokedAt} is null`),
    uniqueIndex("whatsapp_identities_active_user_idx").on(t.userId).where(sql`${t.revokedAt} is null`),
    check("whatsapp_identities_e164", sql`${t.phoneE164} ~ '^\\+[1-9][0-9]{7,14}$'`),
  ],
);

/** Pending link codes. Only a SHA-256 of the code is stored; codes expire and lock after 5 tries. */
export const whatsappLinkChallenges = pgTable(
  "whatsapp_link_challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    phoneE164: text("phone_e164").notNull(),
    codeHash: char("code_hash", { length: 64 }).notNull(),
    expiresAt: ts("expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    consumedAt: ts("consumed_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("whatsapp_link_challenges_phone_idx").on(t.phoneE164, t.consumedAt)],
);

/**
 * Every accepted inbound webhook message, keyed by the provider message id so
 * redelivery is a no-op. Stores the outcome code and a hash of the sender,
 * never the message body or the raw phone number.
 */
export const whatsappInboundEvents = pgTable("whatsapp_inbound_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  providerMessageId: text("provider_message_id").notNull().unique("whatsapp_inbound_provider_id_key"),
  senderHash: char("sender_hash", { length: 64 }).notNull(),
  identityId: uuid("identity_id").references(() => whatsappIdentities.id, { onDelete: "set null" }),
  messageType: text("message_type").notNull(),
  outcome: text("outcome").notNull(),
  draftCount: integer("draft_count").notNull().default(0),
  mode: integrationMode("mode").notNull(),
  receivedAt: ts("received_at").notNull().defaultNow(),
});

/** Outbound message log: purpose + delivery status only, no message text. */
export const whatsappOutboundMessages = pgTable(
  "whatsapp_outbound_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    identityId: uuid("identity_id").references(() => whatsappIdentities.id, { onDelete: "set null" }),
    purpose: text("purpose").notNull(),
    dedupeKey: text("dedupe_key").unique("whatsapp_outbound_dedupe_key"),
    mode: integrationMode("mode").notNull(),
    status: outboundStatus("status").notNull(),
    providerMessageId: text("provider_message_id"),
    errorCode: text("error_code"),
    /** M11-F19: provider attempts made (transient failures are retried with backoff). */
    attempts: integer("attempts").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("whatsapp_outbound_provider_idx").on(t.providerMessageId)],
);

/** Per-user follow-up settings (optional; all slots start disabled). */
export const reminderSettings = pgTable("reminder_settings", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
  timezone: text("timezone").notNull().default("Asia/Dubai"),
  paused: boolean("paused").notNull().default(false),
  snoozedUntil: ts("snoozed_until"),
  /** Calls are never retried unless the user turns this on. */
  callRetry: boolean("call_retry").notNull().default(false),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const reminderSlots = pgTable(
  "reminder_slots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slot: text("slot").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    channel: reminderChannel("channel").notNull().default("in_app"),
  },
  (t) => [
    unique("reminder_slots_user_slot_key").on(t.userId, t.slot),
    check("reminder_slots_slot", sql`${t.slot} in ('10:00', '15:00', '22:00')`),
  ],
);

/** Exactly one row (one outcome) per user, slot and local day. */
export const reminderRuns = pgTable(
  "reminder_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slot: text("slot").notNull(),
    localDate: date("local_date").notNull(),
    scheduledFor: ts("scheduled_for").notNull(),
    channel: reminderChannel("channel").notNull(),
    mode: integrationMode("mode").notNull(),
    outcome: reminderOutcome("outcome").notNull(),
    detail: text("detail"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("reminder_runs_once_key").on(t.userId, t.slot, t.localDate),
    index("reminder_runs_user_idx").on(t.userId, t.localDate),
  ],
);

// ------------------------------------------------------------ Phase 3: commitments

export const commitmentFrequency = pgEnum("commitment_frequency", ["once", "weekly", "monthly", "yearly"]);
export const commitmentStatus = pgEnum("commitment_status", ["active", "paused", "cancelled"]);
export const monthEndRule = pgEnum("month_end_rule", ["last_day", "skip"]);
export const occurrenceStatus = pgEnum("occurrence_status", ["drafted", "paid", "skipped"]);

/**
 * A planned recurring (or one-off) bill or income: rent, school fees, salary
 * (M02-F06, M14-F01/F02). Planned occurrences are COMPUTED, never stored as
 * transactions; they only become money when a real transaction is posted and
 * matched (M14-F09), so actual reports never double count.
 */
export const commitments = pgTable(
  "commitments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    kind: captureKind("kind").notNull().default("expense"),
    name: text("name").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    currency: char("currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    categoryId: uuid("category_id"),
    financialAccountId: uuid("financial_account_id"),
    frequency: commitmentFrequency("frequency").notNull(),
    interval: smallint("interval").notNull().default(1),
    startDate: date("start_date").notNull(),
    endDate: date("end_date"),
    monthEndRule: monthEndRule("month_end_rule").notNull().default("last_day"),
    /** M14-F05: free-trial end and the last day to cancel before renewal (optional). */
    trialEndsOn: date("trial_ends_on"),
    cancelBy: date("cancel_by"),
    status: commitmentStatus("status").notNull().default("active"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("commitments_id_tenant_key").on(t.id, t.tenantId),
    check("commitments_amount_positive", sql`${t.amountMinor} > 0`),
    check("commitments_interval", sql`${t.interval} between 1 and 24`),
    check("commitments_name_length", sql`char_length(${t.name}) between 1 and 120`),
    check("commitments_end_after_start", sql`${t.endDate} is null or ${t.endDate} >= ${t.startDate}`),
    foreignKey({ name: "commitments_category_fk", columns: [t.categoryId, t.tenantId], foreignColumns: [categories.id, categories.tenantId] }),
    foreignKey({ name: "commitments_account_fk", columns: [t.financialAccountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }),
  ],
);

/**
 * M14-F07: one occurrence moved to another date. Keyed by the ORIGINAL due date,
 * so every later date of the schedule stays unchanged and all actions keep
 * using the original key.
 */
export const commitmentReschedules = pgTable(
  "commitment_reschedules",
  {
    tenantId: uuid("tenant_id").notNull(),
    commitmentId: uuid("commitment_id").notNull(),
    originalDate: date("original_date").notNull(),
    newDate: date("new_date").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.commitmentId, t.originalDate] }),
    foreignKey({ name: "commitment_reschedules_commitment_fk", columns: [t.commitmentId, t.tenantId], foreignColumns: [commitments.id, commitments.tenantId] }).onDelete("cascade"),
    check("commitment_reschedules_changed", sql`${t.newDate} <> ${t.originalDate}`),
  ],
);

/** Only RESOLVED occurrences are stored (drafted / paid / skipped), one per commitment and due date. */
export const commitmentOccurrences = pgTable(
  "commitment_occurrences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    commitmentId: uuid("commitment_id").notNull(),
    dueDate: date("due_date").notNull(),
    status: occurrenceStatus("status").notNull(),
    draftId: uuid("draft_id"),
    transactionId: uuid("transaction_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("commitment_occurrences_once_key").on(t.commitmentId, t.dueDate),
    unique("commitment_occurrences_transaction_key").on(t.transactionId),
    check("commitment_occurrences_paid_has_txn", sql`(${t.status} = 'paid') = (${t.transactionId} is not null)`),
    foreignKey({ name: "commitment_occurrences_commitment_fk", columns: [t.commitmentId, t.tenantId], foreignColumns: [commitments.id, commitments.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "commitment_occurrences_transaction_fk", columns: [t.transactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
  ],
);

// ------------------------------------------------------------ Phase 4: invitations

/** Workspace invitation (M24-F01). Only a SHA-256 of the token is stored; it expires and is single-use. */
export const workspaceInvitations = pgTable(
  "workspace_invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: membershipRole("role").notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull().unique("workspace_invitations_token_key"),
    invitedByUserId: text("invited_by_user_id").references(() => users.id, { onDelete: "set null" }),
    expiresAt: ts("expires_at").notNull(),
    acceptedAt: ts("accepted_at"),
    acceptedByUserId: text("accepted_by_user_id").references(() => users.id, { onDelete: "set null" }),
    revokedAt: ts("revoked_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("workspace_invitations_tenant_idx").on(t.tenantId, t.createdAt),
    check("workspace_invitations_not_owner", sql`${t.role} <> 'owner'`),
  ],
);
