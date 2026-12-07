/**
 * Financial forecasting (M23). Scenarios hold named assumptions only; nothing
 * here ever posts. Snapshots keep what a forecast said so it can be compared
 * with what actually happened (M23-F14).
 */
import { sql } from "drizzle-orm";
import { bigint, check, date, index, jsonb, pgEnum, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { tenants } from "./tenancy";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const forecastVariant = pgEnum("forecast_variant", ["base", "best", "worst", "custom"]);

export interface ForecastAssumptions {
  /** Estimated monthly income / spending not already scheduled (decimal strings in the base currency). */
  monthlyIncome?: string | null;
  monthlyExpense?: string | null;
  /** Monthly compounding growth of estimated and recurring income, percent (may be negative). */
  incomeGrowthPct?: string | null;
  /** Change applied to estimated and recurring expenses, percent (10 → 100 becomes 110). */
  expenseChangePct?: string | null;
  /** 12 multipliers in percent for Jan..Dec applied to estimated income (100 = unchanged). */
  seasonality?: number[] | null;
  /** Weight open invoices by confidence: high/medium/low percent. Off = full amounts. */
  weightReceivables?: boolean;
  confidencePct?: { high: number; medium: number; low: number } | null;
  /** Cash below this triggers a shortfall flag. */
  reserve?: string | null;
  /** What-if items (M23-F13): never posted. */
  whatIf?: { type: "purchase" | "expense" | "income" | "loan"; label: string; date: string; amount: string; months?: number | null; ratePct?: string | null }[];
}

export const forecastScenarios = pgTable(
  "forecast_scenarios",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    variant: forecastVariant("variant").notNull().default("custom"),
    assumptions: jsonb("assumptions").$type<ForecastAssumptions>().notNull(),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [unique("forecast_scenarios_name_key").on(t.tenantId, t.name), index("forecast_scenarios_tenant_idx").on(t.tenantId)],
);

export const forecastSnapshots = pgTable(
  "forecast_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    scenarioId: uuid("scenario_id").references(() => forecastScenarios.id, { onDelete: "set null" }),
    scenarioName: text("scenario_name").notNull(),
    takenOn: date("taken_on").notNull(),
    endDate: date("end_date").notNull(),
    openingMinor: bigint("opening_minor", { mode: "bigint" }).notNull(),
    projectedInMinor: bigint("projected_in_minor", { mode: "bigint" }).notNull(),
    projectedOutMinor: bigint("projected_out_minor", { mode: "bigint" }).notNull(),
    projectedClosingMinor: bigint("projected_closing_minor", { mode: "bigint" }).notNull(),
    currency: text("currency").notNull(),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("forecast_snapshots_tenant_idx").on(t.tenantId), check("forecast_snapshots_dates", sql`${t.endDate} >= ${t.takenOn}`)],
);
