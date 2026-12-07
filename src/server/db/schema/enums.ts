import { pgEnum } from "drizzle-orm/pg-core";

export const tenantKind = pgEnum("tenant_kind", ["personal", "business", "household"]);
export const tenantStatus = pgEnum("tenant_status", ["active", "archived"]);

/**
 * Roles. Only `owner` is assignable in Phase 1 (M24-F02). The remaining roles
 * are reserved so the schema does not need to change when Phase 4 adds
 * invitations, accountants, staff and viewers (M24-F03..F06).
 */
export const membershipRole = pgEnum("membership_role", [
  "owner",
  "admin",
  "accountant",
  "manager",
  "contributor",
  "viewer",
]);
export const membershipStatus = pgEnum("membership_status", ["active", "invited", "revoked"]);
export const permissionEffect = pgEnum("permission_effect", ["allow", "deny"]);

export const financialAccountKind = pgEnum("financial_account_kind", [
  "bank_current",
  "bank_savings",
  "cash_wallet",
  "debit_card",
  "digital_wallet",
  "credit_card",
  "loan",
  "investment",
  "other",
]);

export const ledgerAccountClass = pgEnum("ledger_account_class", [
  "asset",
  "liability",
  "equity",
  "income",
  "expense",
]);

export const categoryKind = pgEnum("category_kind", ["income", "expense"]);
export const spendingClass = pgEnum("spending_class", ["essential", "discretionary"]);

export const transactionKind = pgEnum("transaction_kind", [
  "expense",
  "income",
  "transfer",
  "refund",
  "opening_balance",
  "owner_contribution",
  "owner_withdrawal",
  "loan_disbursement",
  "loan_repayment",
  "credit_card_payment",
  "reimbursement",
  "adjustment",
]);

/** M06-F18 lifecycle. `projected` balances are computed, not stored. */
export const transactionStatus = pgEnum("transaction_status", [
  "draft",
  "pending",
  "posted",
  "reconciled",
  "void",
]);

export const journalEntryStatus = pgEnum("journal_entry_status", ["posted", "reversed"]);
export const entryDirection = pgEnum("entry_direction", ["debit", "credit"]);
export const allocationScope = pgEnum("allocation_scope", ["personal", "business"]);

export const transactionSourceType = pgEnum("transaction_source_type", [
  "manual",
  "opening_balance",
  "system",
  "api",
  "import_file",
  "sms_text",
  "screenshot",
  "receipt",
  "bank_feed",
  "whatsapp",
]);

export const fxRateSource = pgEnum("fx_rate_source", ["manual", "provider", "system"]);
