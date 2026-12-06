/**
 * AI agent, push notifications and reminder calls.
 *
 * - ai_pending_actions: every write the AI agent proposes is stored here and
 *   does NOTHING until the signed-in user confirms it in the app. Confirming
 *   is a single atomic status change (pending → confirmed), so a repeated
 *   confirm cannot run the action twice. The payload is server-side: the
 *   browser only sends the action id and the decision.
 * - ai_usage_daily: per-user daily request/token counters for the usage limit.
 * - push_subscriptions: Web Push endpoints (VAPID). No message text is stored.
 * - call_sessions: one row per outbound reminder call (provider call id,
 *   status, outcome). No recording, no transcript, no amount.
 */
import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { reminderRuns } from "./capture";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const aiPendingActions = pgTable(
  "ai_pending_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"),
    result: jsonb("result"),
    errorCode: text("error_code"),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    decidedAt: ts("decided_at"),
  },
  (t) => [
    check("ai_pending_actions_status", sql`${t.status} in ('pending', 'confirmed', 'cancelled', 'expired', 'failed')`),
    check("ai_pending_actions_type", sql`${t.type} in ('create_drafts', 'post_drafts', 'set_budget', 'create_commitment', 'void_transaction', 'create_transfer')`),
    index("ai_pending_actions_user_idx").on(t.userId, t.createdAt),
  ],
);

export const aiUsageDaily = pgTable(
  "ai_usage_daily",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    requests: integer("requests").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    failures: integer("failures").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastSuccessAt: ts("last_success_at"),
    revokedAt: ts("revoked_at"),
  },
  (t) => [uniqueIndex("push_subscriptions_endpoint_idx").on(t.endpoint), index("push_subscriptions_user_idx").on(t.userId)],
);

export const callSessions = pgTable(
  "call_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reminderRunId: uuid("reminder_run_id").references(() => reminderRuns.id, { onDelete: "set null" }),
    provider: text("provider").notNull(),
    providerCallId: text("provider_call_id"),
    status: text("status").notNull().default("queued"),
    outcome: text("outcome"),
    draftCount: integer("draft_count").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("call_sessions_provider_call_idx").on(t.providerCallId), index("call_sessions_user_idx").on(t.userId, t.createdAt)],
);

/** Per-user alert and summary preferences (M11-F15, M11-F17). Everything off by default. */
export const notificationPrefs = pgTable("notification_prefs", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
  budgetAlerts: boolean("budget_alerts").notNull().default(false),
  summaryFrequency: text("summary_frequency").notNull().default("off"),
  channel: text("channel").notNull().default("push"),
  /** First alert threshold in percent; a second alert always fires at 100%. */
  budgetThreshold: integer("budget_threshold").notNull().default(80),
  /** Local hour (workspace timezone) for summaries. */
  summaryHour: integer("summary_hour").notNull().default(9),
  /** M11-F16: remind before a planned commitment (bill/subscription) is due; a paid/drafted/skipped one is never reminded. */
  billReminders: boolean("bill_reminders").notNull().default(false),
  billDaysBefore: integer("bill_days_before").notNull().default(1),
  /** Quiet hours in the workspace timezone (M13-F07): no reminders from quietStart until quietEnd (may wrap midnight). */
  quietStart: integer("quiet_start"),
  quietEnd: integer("quiet_end"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  check("notification_prefs_frequency", sql`${t.summaryFrequency} in ('off', 'daily', 'weekly', 'monthly')`),
  check("notification_prefs_channel", sql`${t.channel} in ('push', 'whatsapp')`),
  check("notification_prefs_threshold", sql`${t.budgetThreshold} between 50 and 95`),
  check("notification_prefs_hour", sql`${t.summaryHour} between 6 and 22`),
  check("notification_prefs_bill_days", sql`${t.billDaysBefore} between 0 and 7`),
  check("notification_prefs_quiet", sql`(${t.quietStart} is null) = (${t.quietEnd} is null) and (${t.quietStart} is null or (${t.quietStart} between 0 and 23 and ${t.quietEnd} between 0 and 23 and ${t.quietStart} <> ${t.quietEnd}))`),
]);

/** M14-F04: a recurring-payment suggestion the workspace declined. Declining changes no transaction. */
export const recurringDismissals = pgTable(
  "recurring_dismissals",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    dismissedBy: text("dismissed_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.key] })],
);

/** One row per alert/summary ever sent: the unique key makes every scheduler tick idempotent. No message text. */
export const notificationLog = pgTable(
  "notification_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    channel: text("channel").notNull(),
    status: text("status").notNull(),
    detail: text("detail"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("notification_log_key_idx").on(t.dedupeKey), index("notification_log_user_idx").on(t.userId, t.createdAt)],
);
