import { index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";

export const deletionStatus = pgEnum("account_deletion_status", ["pending", "cancelled", "completed"]);

/**
 * M25-F11: account deletion requests. A request waits a grace period (7 days) and can be cancelled;
 * the runner then purges the user's own workspaces, removes sign-in and contact data and anonymises
 * the user row. `summary` records what was removed and what was kept under a retention exception.
 */
export const accountDeletionRequests = pgTable(
  "account_deletion_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: deletionStatus("status").notNull().default("pending"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /** When copies in backups age out (backup retention window after completion). */
    backupExpiryAt: timestamp("backup_expiry_at", { withTimezone: true }),
    summary: jsonb("summary").notNull().default({}),
  },
  (t) => [index("account_deletion_requests_user_idx").on(t.userId, t.status), index("account_deletion_requests_due_idx").on(t.status, t.scheduledFor)],
);
