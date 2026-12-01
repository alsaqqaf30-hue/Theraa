# Database Schema (Checkpoint A)

PostgreSQL 16. Defined in `src/server/db/schema/*.ts` (Drizzle) and applied by versioned SQL migrations:

| Migration | Content |
|---|---|
| `drizzle/0000_initial_schema.sql` | 20 tables, enums, primary/foreign/composite keys, CHECK constraints, indexes |
| `drizzle/0001_ledger_integrity_and_audit_guards.sql` | Integrity triggers (balance, immutability, FX, archived accounts, append-only audit, last owner) |
| `drizzle/0002_reference_currencies.sql` | 14 ISO 4217 currencies with minor-unit exponents |

Apply with `pnpm db:migrate` (records applied files in `drizzle.__drizzle_migrations`). New migrations:
edit schema → `pnpm db:generate` → review SQL → commit. Strategy for rollback: forward-fix migrations plus
database restore (see SECURITY.md); down-migrations are not generated.

## Entity relationship diagram

```mermaid
erDiagram
  users ||--o{ auth_sessions : has
  users ||--o{ auth_identities : "signs in with"
  users ||--|| user_profiles : has
  users ||--o| personal_workspaces : owns
  users ||--o{ memberships : "member of"
  tenants ||--o| personal_workspaces : "is (kind=personal)"
  tenants ||--o| business_entities : "is (kind=business)"
  tenants ||--o{ memberships : has
  memberships ||--o{ membership_permission_grants : overrides
  currencies ||--o{ tenants : "base currency"
  tenants ||--o{ ledger_accounts : "chart of accounts"
  ledger_accounts ||--o{ ledger_accounts : parent
  tenants ||--o{ financial_accounts : owns
  ledger_accounts ||--|| financial_accounts : "backs"
  financial_accounts ||--o{ financial_accounts : "debit card -> bank"
  tenants ||--o{ categories : owns
  categories ||--o{ categories : subcategory
  tenants ||--o{ transaction_sources : "captures"
  tenants ||--o{ transactions : owns
  transaction_sources ||--o{ transactions : "source of"
  transactions ||--o{ transactions : reverses
  transactions ||--o{ journal_entries : "posted as"
  transaction_sources ||--o{ journal_entries : "source of"
  journal_entries ||--o{ journal_entry_lines : contains
  journal_entries ||--o| journal_entries : "reversal of"
  ledger_accounts ||--o{ journal_entry_lines : "debited/credited"
  categories ||--o{ journal_entry_lines : classifies
  exchange_rate_snapshots ||--o{ journal_entry_lines : "converts"
  currencies ||--o{ exchange_rate_snapshots : pair
  tenants ||--o{ audit_events : "audited"
```

All arrows between financial tables inside one tenant use **composite `(id, tenant_id)` foreign keys**.

## Tables

### Authentication (managed by Better Auth)
| Table | Key columns | Notes |
|---|---|---|
| `users` | id, email (unique), email_verified | Unverified users cannot sign in or use the API |
| `auth_sessions` | token (unique), expires_at, user_id, ip_address, user_agent | DB-backed sessions; deleted on sign-out; revoked on password reset |
| `auth_identities` | provider_id, account_id, user_id, password | "Authentication identities". `password` is a salted scrypt hash for `credential` provider. Future OAuth providers add rows here |
| `auth_verifications` | identifier, value, expires_at | Email verification and reset tokens (short-lived, single-use) |

### Tenancy and access
| Table | Key columns | Constraints |
|---|---|---|
| `tenants` | id, kind (personal/business), status, display_name, base_currency, timezone (default Asia/Dubai), fiscal_year_start_month, version | UNIQUE(id, kind); fiscal month 1–12; base currency FK |
| `personal_workspaces` | tenant_id PK, tenant_kind = 'personal', owner_user_id UNIQUE | FK (tenant_id, tenant_kind) → tenants(id, kind): a business tenant can never become a personal workspace |
| `business_entities` | tenant_id PK, tenant_kind = 'business', legal_name, trade_name, trade_license_number, tax_registration_number, country_code, contact_email/phone, industry | Same kind-locking FK |
| `memberships` | tenant_id, user_id, role, status, invited_by_user_id, revoked_at | UNIQUE(tenant_id, user_id); index (user_id, status); trigger protects last active owner |
| `membership_permission_grants` | membership_id, tenant_id, permission, effect (allow/deny) | Composite FK to memberships; permission format `resource:action` |
| `user_profiles` | user_id PK, display_name, locale (ar/en), theme, timezone, default_currency, week_starts_on | CHECKs on allowed values |

### Reference
| Table | Notes |
|---|---|
| `currencies` | code (ISO 4217), minor_unit 0–4 (AED 2, KWD/BHD/OMR/JOD 3, JPY 0), names AR/EN, symbol |
| `exchange_rate_snapshots` | base/quote currency, `rate numeric(28,12) > 0`, effective_at, source (manual/provider/system), source_reference, tenant_id NULL = shared. UNIQUE NULLS NOT DISTINCT (tenant, base, quote, effective_at, source) |

### Finance (schema only in Checkpoint A; services in Checkpoint B)
| Table | Purpose | Notable constraints |
|---|---|---|
| `ledger_accounts` | Chart of accounts per workspace (asset, liability, equity, income, expense; control accounts; system keys) | UNIQUE(tenant, code); UNIQUE(tenant, system_key) where set; parent composite FK; `archived_at` blocks new lines |
| `financial_accounts` | Bank, cash, cards, wallets, loans, investments as the user sees them | Exactly one ledger account each; `masked_identifier` must be exactly 4 digits; debit cards link to a bank account in the same tenant |
| `categories` | Income/expense categories, one level of subcategories, spending_class (essential/discretionary) | Parent composite FK; not own parent; system_key unique per tenant |
| `transaction_sources` | Traceable origin of every record (manual, opening_balance, system, api, import_file, sms_text, screenshot, receipt, bank_feed, whatsapp) | UNIQUE(tenant, source_type, external_reference); UNIQUE(tenant, idempotency_key); fingerprint index for duplicate review |
| `transactions` | User-level events (expense, income, transfer, refund, opening_balance, owner_contribution, owner_withdrawal, loan_disbursement, loan_repayment, credit_card_payment, reimbursement, adjustment) with status draft/pending/posted/reconciled/void | `amount_minor > 0`; `source_id NOT NULL` (composite FK); void ⇔ voided_at; idempotency unique per tenant; `internal_flow_id` links cross-workspace counterparts; optimistic `version` |
| `journal_entries` | Double-entry header | Composite FKs to transaction/source/reversed entry; an entry can be reversed at most once; immutable except posted→reversed; ≥2 lines and balanced at COMMIT |
| `journal_entry_lines` | Debit/credit lines | `amount_minor > 0`, `functional_amount_minor > 0`; composite FKs to entry, ledger account, category; immutable; foreign currency requires a matching FX snapshot from the same tenant or shared |

### Audit
| Table | Notes |
|---|---|
| `audit_events` | id (identity), tenant_id, actor_user_id (no FK so history survives user deletion), action, entity_type/id, before, after, metadata, request_id, ip, user_agent, occurred_at. UPDATE/DELETE/TRUNCATE rejected by triggers |

## Indexes worth knowing
- `memberships (user_id, status)` — workspace list and access checks.
- `transactions (tenant_id, occurred_at)`, `(tenant_id, status)` — ledger lists and filters (B/C).
- `journal_entries (tenant_id, entry_date)`, `journal_entry_lines (tenant_id, ledger_account_id)` — balances and reports.
- `audit_events (tenant_id, occurred_at)` — audit trail per workspace.

## Data isolation summary
1. Every financial row carries `tenant_id`.
2. Child → parent references include `tenant_id` (composite FK), so a row cannot point into another tenant.
3. Every service query filters by `ctx.tenantId` from an authorised `WorkspaceContext`.
4. Row-level security is **not** enabled yet; it is recommended defence-in-depth for Checkpoint D (see SECURITY.md).
