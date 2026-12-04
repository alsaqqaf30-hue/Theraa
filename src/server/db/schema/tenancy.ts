import { sql } from "drizzle-orm";
import {
  char,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import {
  membershipRole,
  membershipStatus,
  permissionEffect,
  tenantKind,
  tenantStatus,
} from "./enums";
import { currencies } from "./reference";

/**
 * A tenant is the unit of financial data isolation. Every workspace (the
 * user's personal finances, or one business entity) is exactly one tenant.
 * All financial rows carry `tenant_id`, and child rows reference parents via
 * composite (id, tenant_id) foreign keys so a row can never point at data in
 * another tenant, even if application code had a bug.
 */
export const tenants = pgTable(
  "tenants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: tenantKind("kind").notNull(),
    status: tenantStatus("status").notNull().default("active"),
    displayName: text("display_name").notNull(),
    baseCurrency: char("base_currency", { length: 3 })
      .notNull()
      .default("AED")
      .references(() => currencies.code),
    timezone: text("timezone").notNull().default("Asia/Dubai"),
    fiscalYearStartMonth: smallint("fiscal_year_start_month").notNull().default(1),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    unique("tenants_id_kind_key").on(t.id, t.kind),
    check("tenants_fiscal_month_range", sql`${t.fiscalYearStartMonth} between 1 and 12`),
    check("tenants_display_name_length", sql`char_length(${t.displayName}) between 1 and 120`),
  ],
);

/** One private personal workspace per user (M02-F01). */
export const personalWorkspaces = pgTable(
  "personal_workspaces",
  {
    tenantId: uuid("tenant_id").primaryKey(),
    tenantKind: tenantKind("tenant_kind").notNull().default("personal"),
    ownerUserId: text("owner_user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("personal_workspaces_kind", sql`${t.tenantKind} = 'personal'`),
    foreignKey({
      name: "personal_workspaces_tenant_fk",
      columns: [t.tenantId, t.tenantKind],
      foreignColumns: [tenants.id, tenants.kind],
    }).onDelete("cascade"),
  ],
);

/** Independent business legal entities (M03-F01, M03-F02). */
export const businessEntities = pgTable(
  "business_entities",
  {
    tenantId: uuid("tenant_id").primaryKey(),
    tenantKind: tenantKind("tenant_kind").notNull().default("business"),
    legalName: text("legal_name").notNull(),
    tradeName: text("trade_name"),
    tradeLicenseNumber: text("trade_license_number"),
    taxRegistrationNumber: text("tax_registration_number"),
    countryCode: char("country_code", { length: 2 }).notNull().default("AE"),
    contactEmail: text("contact_email"),
    contactPhone: text("contact_phone"),
    industry: text("industry"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("business_entities_kind", sql`${t.tenantKind} = 'business'`),
    check("business_entities_country_format", sql`${t.countryCode} ~ '^[A-Z]{2}$'`),
    foreignKey({
      name: "business_entities_tenant_fk",
      columns: [t.tenantId, t.tenantKind],
      foreignColumns: [tenants.id, tenants.kind],
    }).onDelete("cascade"),
  ],
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: membershipRole("role").notNull(),
    status: membershipStatus("status").notNull().default("active"),
    invitedByUserId: text("invited_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    unique("memberships_tenant_user_key").on(t.tenantId, t.userId),
    unique("memberships_id_tenant_key").on(t.id, t.tenantId),
    index("memberships_user_status_idx").on(t.userId, t.status),
  ],
);

/**
 * Per-membership permission overrides on top of the role's default set
 * (M24-F08). Not editable through the UI in checkpoint A.
 */
export const membershipPermissionGrants = pgTable(
  "membership_permission_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    membershipId: uuid("membership_id").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    permission: text("permission").notNull(),
    effect: permissionEffect("effect").notNull(),
    grantedByUserId: text("granted_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("membership_permission_grants_key").on(t.membershipId, t.permission),
    check("membership_permission_format", sql`${t.permission} ~ '^[a-z_]+:[a-z_]+$'`),
    foreignKey({
      name: "membership_permission_grants_membership_fk",
      columns: [t.membershipId, t.tenantId],
      foreignColumns: [memberships.id, memberships.tenantId],
    }).onDelete("cascade"),
  ],
);

/** Per-user preferences (M25-F14, M25-F16, M25-F17). */
export const userProfiles = pgTable(
  "user_profiles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    displayName: text("display_name").notNull(),
    locale: text("locale").notNull().default("ar"),
    theme: text("theme").notNull().default("system"),
    timezone: text("timezone").notNull().default("Asia/Dubai"),
    defaultCurrency: char("default_currency", { length: 3 })
      .notNull()
      .default("AED")
      .references(() => currencies.code),
    weekStartsOn: smallint("week_starts_on").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("user_profiles_locale", sql`${t.locale} in ('ar', 'en')`),
    check("user_profiles_theme", sql`${t.theme} in ('system', 'light', 'dark')`),
    check("user_profiles_week_start", sql`${t.weekStartsOn} between 0 and 6`),
  ],
);
