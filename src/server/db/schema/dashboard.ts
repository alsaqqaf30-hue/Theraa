/** Per-user dashboard layout and privacy (M01-F12). One row per user per workspace. */
import { boolean, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { tenants } from "./tenancy";

export const dashboardPrefs = pgTable(
  "dashboard_prefs",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Widget ids in display order. */
    widgetOrder: jsonb("widget_order").$type<string[]>().notNull(),
    hiddenWidgets: jsonb("hidden_widgets").$type<string[]>().notNull(),
    /** Mask every amount on the dashboard until turned off. */
    maskAmounts: boolean("mask_amounts").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userId] })],
);
