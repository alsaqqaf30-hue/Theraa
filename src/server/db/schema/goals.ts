/**
 * Savings and financial goals (M18). A goal is an EARMARK, not money: its
 * allocations record how much of the user's savings is set aside for it.
 * Nothing here posts to the ledger; a real move of money (e.g. to a savings
 * account) is a normal transfer, which is never an expense (M18-F03).
 */
import { sql } from "drizzle-orm";
import { bigint, char, check, date, foreignKey, index, integer, pgEnum, pgTable, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { financialAccounts, transactions } from "./finance";
import { currencies } from "./reference";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const goalKind = pgEnum("goal_kind", ["target", "emergency"]);
export const goalStatus = pgEnum("goal_status", ["active", "completed", "archived"]);

export const goals = pgTable(
  "goals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    kind: goalKind("kind").notNull().default("target"),
    name: text("name").notNull(),
    targetMinor: bigint("target_minor", { mode: "bigint" }).notNull(),
    currency: char("currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    dueDate: date("due_date"),
    /** 1 = high, 2 = normal, 3 = low (auto-funding order, M18-F08). */
    priority: smallint("priority").notNull().default(2),
    /** Emergency fund (M18-F02): target = months × essential monthly spending. */
    emergencyMonths: smallint("emergency_months"),
    essentialMonthlyMinor: bigint("essential_monthly_minor", { mode: "bigint" }),
    /** Where the money is kept (optional). Used for the over-allocation check (M18-F07). */
    linkedAccountId: uuid("linked_account_id"),
    status: goalStatus("status").notNull().default("active"),
    completedAt: ts("completed_at"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("goals_id_tenant_key").on(t.id, t.tenantId),
    check("goals_target_positive", sql`${t.targetMinor} > 0`),
    check("goals_priority", sql`${t.priority} between 1 and 3`),
    check("goals_name_length", sql`char_length(${t.name}) between 1 and 120`),
    foreignKey({ name: "goals_account_fk", columns: [t.linkedAccountId, t.tenantId], foreignColumns: [financialAccounts.id, financialAccounts.tenantId] }),
  ],
);

/** + contribution / − withdrawal, in the goal currency. Append-only history. */
export const goalAllocations = pgTable(
  "goal_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    goalId: uuid("goal_id").notNull(),
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    allocatedOn: date("allocated_on").notNull(),
    note: text("note"),
    /** Set when the contribution also moved money with a real transfer. */
    transferTransactionId: uuid("transfer_transaction_id"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("goal_allocations_nonzero", sql`${t.amountMinor} <> 0`),
    foreignKey({ name: "goal_allocations_goal_fk", columns: [t.goalId, t.tenantId], foreignColumns: [goals.id, goals.tenantId] }).onDelete("cascade"),
    foreignKey({ name: "goal_allocations_transfer_fk", columns: [t.transferTransactionId, t.tenantId], foreignColumns: [transactions.id, transactions.tenantId] }),
    index("goal_allocations_goal_idx").on(t.goalId),
  ],
);
