/**
 * Financial core schema (checkpoint A: structure and integrity constraints
 * only; posting services arrive in checkpoint B).
 *
 * Money is stored as BIGINT minor units (fils for AED) plus an ISO currency.
 * Floating point is never used for authoritative amounts. Exchange rates are
 * NUMERIC and are only consumed through exact rational arithmetic.
 *
 * Every row has `tenant_id`; references between financial rows use composite
 * (id, tenant_id) foreign keys so cross-tenant links are impossible.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  boolean,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import {
  allocationScope,
  categoryKind,
  entryDirection,
  financialAccountKind,
  fxRateSource,
  journalEntryStatus,
  ledgerAccountClass,
  spendingClass,
  transactionKind,
  transactionSourceType,
  transactionStatus,
} from "./enums";
import { currencies } from "./reference";
import { tenants } from "./tenancy";

const money = (name: string) => bigint(name, { mode: "bigint" });
const ts = (name: string) => timestamp(name, { withTimezone: true });

/** Chart of accounts per tenant (M03-F03). System accounts carry a system_key. */
export const ledgerAccounts = pgTable(
  "ledger_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    nameAr: text("name_ar").notNull(),
    nameEn: text("name_en").notNull(),
    accountClass: ledgerAccountClass("account_class").notNull(),
    systemKey: text("system_key"),
    isControl: boolean("is_control").notNull().default(false),
    parentId: uuid("parent_id"),
    currency: char("currency", { length: 3 }).references(() => currencies.code),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("ledger_accounts_id_tenant_key").on(t.id, t.tenantId),
    unique("ledger_accounts_tenant_code_key").on(t.tenantId, t.code),
    uniqueIndex("ledger_accounts_tenant_system_key_idx")
      .on(t.tenantId, t.systemKey)
      .where(sql`${t.systemKey} is not null`),
    foreignKey({
      name: "ledger_accounts_parent_fk",
      columns: [t.parentId, t.tenantId],
      foreignColumns: [t.id, t.tenantId],
    }),
  ],
);

/** User-facing money containers: bank accounts, cash, cards, wallets (M05). */
export const financialAccounts = pgTable(
  "financial_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    ledgerAccountId: uuid("ledger_account_id").notNull(),
    kind: financialAccountKind("kind").notNull(),
    name: text("name").notNull(),
    currency: char("currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    institutionName: text("institution_name"),
    /** Last four digits only; full account/card numbers are never stored (M05-F01). */
    maskedIdentifier: char("masked_identifier", { length: 4 }),
    /** Debit cards point at the bank account whose balance they move (M05-F03). */
    linkedAccountId: uuid("linked_account_id"),
    groupLabel: text("group_label"),
    displayOrder: integer("display_order").notNull().default(0),
    openedOn: date("opened_on"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("financial_accounts_id_tenant_key").on(t.id, t.tenantId),
    unique("financial_accounts_ledger_account_key").on(t.ledgerAccountId),
    check("financial_accounts_masked_identifier", sql`${t.maskedIdentifier} ~ '^[0-9]{4}$'`),
    check("financial_accounts_name_length", sql`char_length(${t.name}) between 1 and 120`),
    index("financial_accounts_tenant_idx").on(t.tenantId, t.archivedAt, t.displayOrder),
    foreignKey({
      name: "financial_accounts_ledger_account_fk",
      columns: [t.ledgerAccountId, t.tenantId],
      foreignColumns: [ledgerAccounts.id, ledgerAccounts.tenantId],
    }),
    foreignKey({
      name: "financial_accounts_linked_account_fk",
      columns: [t.linkedAccountId, t.tenantId],
      foreignColumns: [t.id, t.tenantId],
    }),
  ],
);

/** Income and expense categories with one level of subcategories (M02-F02, M06-F12). */
export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id"),
    kind: categoryKind("kind").notNull(),
    nameAr: text("name_ar").notNull(),
    nameEn: text("name_en").notNull(),
    systemKey: text("system_key"),
    spendingClass: spendingClass("spending_class"),
    /** Business P&L (M03-F07): 'direct' = cost of sales; null/'overhead' = operating overhead. */
    costClass: text("cost_class"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    unique("categories_id_tenant_key").on(t.id, t.tenantId),
    uniqueIndex("categories_tenant_system_key_idx")
      .on(t.tenantId, t.systemKey)
      .where(sql`${t.systemKey} is not null`),
    index("categories_tenant_kind_idx").on(t.tenantId, t.kind),
    check("categories_cost_class", sql`${t.costClass} is null or ${t.costClass} in ('direct', 'overhead')`),
    check("categories_not_own_parent", sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
    foreignKey({
      name: "categories_parent_fk",
      columns: [t.parentId, t.tenantId],
      foreignColumns: [t.id, t.tenantId],
    }),
  ],
);

/**
 * Historical exchange-rate snapshots (M04-F07, M25-F15). `rate` means
 * 1 unit of base_currency = rate units of quote_currency. tenant_id NULL is a
 * shared reference rate; otherwise a tenant-entered manual rate.
 */
export const exchangeRateSnapshots = pgTable(
  "exchange_rate_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    baseCurrency: char("base_currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    quoteCurrency: char("quote_currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    rate: numeric("rate", { precision: 28, scale: 12 }).notNull(),
    effectiveAt: ts("effective_at").notNull(),
    source: fxRateSource("source").notNull(),
    sourceReference: text("source_reference"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("exchange_rate_positive", sql`${t.rate} > 0`),
    check("exchange_rate_distinct_currencies", sql`${t.baseCurrency} <> ${t.quoteCurrency}`),
    unique("exchange_rate_snapshots_key")
      .on(t.tenantId, t.baseCurrency, t.quoteCurrency, t.effectiveAt, t.source)
      .nullsNotDistinct(),
    index("exchange_rate_lookup_idx").on(t.baseCurrency, t.quoteCurrency, t.effectiveAt),
  ],
);

/**
 * Where a financial record came from (traceable source for every record).
 * Provider/statement references and idempotency keys are unique per tenant so
 * a retried capture cannot create a second financial effect (E04).
 */
export const transactionSources = pgTable(
  "transaction_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    sourceType: transactionSourceType("source_type").notNull(),
    externalReference: text("external_reference"),
    idempotencyKey: text("idempotency_key"),
    /** SHA-256 hex of normalised source content, for duplicate review (M06-F17). */
    fingerprint: char("fingerprint", { length: 64 }),
    capturedAt: ts("captured_at").notNull().defaultNow(),
    capturedByUserId: text("captured_by_user_id").references(() => users.id, { onDelete: "set null" }),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("transaction_sources_id_tenant_key").on(t.id, t.tenantId),
    uniqueIndex("transaction_sources_external_ref_idx")
      .on(t.tenantId, t.sourceType, t.externalReference)
      .where(sql`${t.externalReference} is not null`),
    uniqueIndex("transaction_sources_idempotency_idx")
      .on(t.tenantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    index("transaction_sources_fingerprint_idx").on(t.tenantId, t.fingerprint),
  ],
);

/**
 * Business-level financial events as the user sees them. The authoritative
 * accounting effect is the linked journal entry; `amount_minor` is the
 * user-entered gross amount in `currency`, kept for display and audit.
 */
export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    kind: transactionKind("kind").notNull(),
    status: transactionStatus("status").notNull().default("draft"),
    occurredAt: ts("occurred_at").notNull(),
    description: text("description"),
    notes: text("notes"),
    amountMinor: money("amount_minor").notNull(),
    currency: char("currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    sourceId: uuid("source_id").notNull(),
    idempotencyKey: text("idempotency_key"),
    /**
     * Links the two sides of a flow between workspaces (personal -> business
     * capital, distributions, cross-entity transfers) so combined views can
     * eliminate only matched internal flows (M04-F03/F05/F06).
     */
    internalFlowId: uuid("internal_flow_id"),
    allocationScope: allocationScope("allocation_scope"),
    reversesTransactionId: uuid("reverses_transaction_id"),
    voidReason: text("void_reason"),
    voidedAt: ts("voided_at"),
    /** M05-F07: posted but not yet cleared by the bank. Clearing flips this flag; nothing is posted again. */
    pending: boolean("pending").notNull().default(false),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => users.id),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("transactions_id_tenant_key").on(t.id, t.tenantId),
    check("transactions_amount_positive", sql`${t.amountMinor} > 0`),
    check(
      "transactions_void_consistency",
      sql`(${t.status} = 'void') = (${t.voidedAt} is not null)`,
    ),
    uniqueIndex("transactions_idempotency_idx")
      .on(t.tenantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    index("transactions_tenant_occurred_idx").on(t.tenantId, t.occurredAt),
    index("transactions_tenant_status_idx").on(t.tenantId, t.status),
    index("transactions_internal_flow_idx")
      .on(t.internalFlowId)
      .where(sql`${t.internalFlowId} is not null`),
    foreignKey({
      name: "transactions_source_fk",
      columns: [t.sourceId, t.tenantId],
      foreignColumns: [transactionSources.id, transactionSources.tenantId],
    }),
    foreignKey({
      name: "transactions_reverses_fk",
      columns: [t.reversesTransactionId, t.tenantId],
      foreignColumns: [t.id, t.tenantId],
    }),
  ],
);

/**
 * Double-entry journal header (M03-F04). Posted entries are immutable; a
 * correction is a new reversing entry (reversal_of_entry_id), enforced by
 * database triggers in migration 0001.
 */
export const journalEntries = pgTable(
  "journal_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    transactionId: uuid("transaction_id"),
    sourceId: uuid("source_id").notNull(),
    entryDate: date("entry_date").notNull(),
    status: journalEntryStatus("status").notNull().default("posted"),
    description: text("description"),
    reversalOfEntryId: uuid("reversal_of_entry_id"),
    postedByUserId: text("posted_by_user_id")
      .notNull()
      .references(() => users.id),
    postedAt: ts("posted_at").notNull().defaultNow(),
    /**
     * Set exactly once, atomically, by the deferred balance-check trigger at
     * COMMIT (migration 0003). NULL means the entry's line set is still open
     * within the posting transaction; once set, no new lines may be inserted
     * for this entry (see journal_entry_lines_seal_guard).
     */
    finalizedAt: ts("finalized_at"),
  },
  (t) => [
    unique("journal_entries_id_tenant_key").on(t.id, t.tenantId),
    uniqueIndex("journal_entries_reversal_once_idx")
      .on(t.reversalOfEntryId)
      .where(sql`${t.reversalOfEntryId} is not null`),
    index("journal_entries_tenant_date_idx").on(t.tenantId, t.entryDate),
    index("journal_entries_transaction_idx").on(t.transactionId),
    foreignKey({
      name: "journal_entries_transaction_fk",
      columns: [t.transactionId, t.tenantId],
      foreignColumns: [transactions.id, transactions.tenantId],
    }),
    foreignKey({
      name: "journal_entries_source_fk",
      columns: [t.sourceId, t.tenantId],
      foreignColumns: [transactionSources.id, transactionSources.tenantId],
    }),
    foreignKey({
      name: "journal_entries_reversal_fk",
      columns: [t.reversalOfEntryId, t.tenantId],
      foreignColumns: [t.id, t.tenantId],
    }),
  ],
);

/**
 * Journal lines. `amount_minor` is in the line currency; `functional_amount_minor`
 * is the same value in the tenant base currency, using the referenced
 * historical FX snapshot when the currencies differ. Entries must balance on
 * functional amounts (deferred constraint trigger).
 */
export const journalEntryLines = pgTable(
  "journal_entry_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    journalEntryId: uuid("journal_entry_id").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    lineNo: smallint("line_no").notNull(),
    ledgerAccountId: uuid("ledger_account_id").notNull(),
    direction: entryDirection("direction").notNull(),
    amountMinor: money("amount_minor").notNull(),
    currency: char("currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    functionalAmountMinor: money("functional_amount_minor").notNull(),
    exchangeRateSnapshotId: uuid("exchange_rate_snapshot_id").references(
      () => exchangeRateSnapshots.id,
    ),
    categoryId: uuid("category_id"),
    allocationScope: allocationScope("allocation_scope"),
    memo: text("memo"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("journal_entry_lines_entry_line_key").on(t.journalEntryId, t.lineNo),
    check("journal_entry_lines_amount_positive", sql`${t.amountMinor} > 0`),
    check("journal_entry_lines_functional_positive", sql`${t.functionalAmountMinor} > 0`),
    index("journal_entry_lines_account_idx").on(t.tenantId, t.ledgerAccountId),
    index("journal_entry_lines_category_idx").on(t.tenantId, t.categoryId),
    foreignKey({
      name: "journal_entry_lines_entry_fk",
      columns: [t.journalEntryId, t.tenantId],
      foreignColumns: [journalEntries.id, journalEntries.tenantId],
    }),
    foreignKey({
      name: "journal_entry_lines_ledger_account_fk",
      columns: [t.ledgerAccountId, t.tenantId],
      foreignColumns: [ledgerAccounts.id, ledgerAccounts.tenantId],
    }),
    foreignKey({
      name: "journal_entry_lines_category_fk",
      columns: [t.categoryId, t.tenantId],
      foreignColumns: [categories.id, categories.tenantId],
    }),
  ],
);

/**
 * Monthly expense budget per category (Phase 3: M12-F01 expense targets,
 * M12-F08 progress). A budget is a plan, not a financial event: it never
 * posts to the journal. `month` is the first day of the calendar month;
 * the amount is in the workspace base currency (trigger-enforced in
 * migration 0005). Actual spend is always derived from posted journal lines.
 */
export const categoryBudgets = pgTable(
  "category_budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").notNull(),
    month: date("month").notNull(),
    amountMinor: money("amount_minor").notNull(),
    currency: char("currency", { length: 3 })
      .notNull()
      .references(() => currencies.code),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("category_budgets_id_tenant_key").on(t.id, t.tenantId),
    unique("category_budgets_tenant_category_month_key").on(t.tenantId, t.categoryId, t.month),
    check("category_budgets_amount_positive", sql`${t.amountMinor} > 0`),
    check("category_budgets_month_first_day", sql`extract(day from ${t.month}) = 1`),
    index("category_budgets_tenant_month_idx").on(t.tenantId, t.month),
    foreignKey({
      name: "category_budgets_category_fk",
      columns: [t.categoryId, t.tenantId],
      foreignColumns: [categories.id, categories.tenantId],
    }).onDelete("cascade"),
  ],
);
