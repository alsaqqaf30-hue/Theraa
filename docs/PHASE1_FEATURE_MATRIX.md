# Phase 1 Feature Matrix

Source of truth for IDs, names, priorities and acceptance criteria: `Master_Feature_Registry_v1.0.md`
(owner-supplied, not modified). Phase assignment: `Financial_Platform_Execution_Plan_v1.0.md`.
This matrix covers all **90 Phase 1 baseline IDs**. Checkpoint column: where the remaining work sits
(A = Architecture & Foundation, B = Financial Calculation Engine, C = Dashboard & UX, D = Testing,
Security & Phase Completion). "A + B" means the foundation exists now and the feature completes in B.

Status rules: no ID is `VERIFIED` at this point, because VERIFIED requires both a linked passing test and
independent review evidence (ChatGPT/owner). `IMPLEMENTED_UNVERIFIED` = built and covered by passing
automated tests for the Checkpoint A scope, awaiting review. `IN_PROGRESS` = foundation built, acceptance
criterion not yet achievable. `BLOCKED` = depends on an owner decision.

Last updated: 2026-12-01 (Checkpoint A handover).

## Summary

| Status | Count |
|---|---|
| VERIFIED | 0 |
| IMPLEMENTED_UNVERIFIED | 6 |
| IN_PROGRESS | 19 |
| NOT_STARTED | 63 |
| BLOCKED | 2 |
| DEFERRED | 0 |
| **Total** | **90** |

Checkpoint involvement (an ID can touch two checkpoints): A 23, B 46, C 21, D 17.

## Matrix

| ID | Feature | Pri | Checkpoint | Status | Registry acceptance criterion | Evidence (tests) | Notes |
|---|---|---|---|---|---|---|---|
| M01-F01 | Workspace switcher | P0 | A + C | IN_PROGRESS | Switch from Personal to Business A; no Personal values appear. | e2e/phase1a.spec.ts (switcher, modes) | Switcher covers Personal, each business, All businesses, Combined. Widgets that must follow the scope arrive in C. |
| M01-F02 | Date range presets | P0 | C | NOT_STARTED | Choosing YTD includes only dates from Jan 1 through the selected as-of date. | — | — |
| M01-F03 | Custom date range | P0 | C | NOT_STARTED | A transaction on either boundary is included; invalid ranges are rejected. | — | — |
| M01-F04 | Income summary | P0 | C | NOT_STARTED | AED 500 revenue plus AED 100 borrowed produces AED 500 income. | — | Classification rules documented in FINANCIAL_RULES.md. |
| M01-F05 | Expense summary | P0 | C | NOT_STARTED | AED 120 groceries plus AED 50 account transfer produces AED 120 expenses. | — | — |
| M01-F06 | Savings and rates | P0 | C | NOT_STARTED | Income 1000 and expense 600 returns 400, 60%, 40%; zero income shows N/A. | — | — |
| M01-F07 | Cash balance summary | P0 | C | NOT_STARTED | A cleared 2000 and pending debit 100 shows 2000 cleared and 1900 projected. | — | `transaction_status` enum includes pending/posted; projected is computed. |
| M01-F09 | Trend charts | P0 | C | NOT_STARTED | A six-month selection plots six time buckets, including months with no activity. | — | — |
| M01-F10 | Category drill-down | P0 | C | NOT_STARTED | Tapping groceries filters the ledger to groceries and the same period. | — | — |
| M01-F12 | Custom dashboard and privacy | P1 | C | NOT_STARTED | A hidden balance remains masked after reload; layout persists. | — | P1. |
| M02-F01 | Personal workspace onboarding | P0 | A + B | IN_PROGRESS | A new user can record a personal expense without creating a business. | tests/integration/isolation.test.ts (one personal workspace per user), e2e/phase1a.spec.ts | Private personal workspace with owner, base currency, timezone and fiscal start is built. Acceptance (record an expense) needs B. |
| M02-F02 | Personal categories | P0 | A + B | IN_PROGRESS | Renaming a category preserves the original transaction links. | tests/integration/schema.test.ts (seeded categories) | Per-workspace editable copy seeded incl. family, charity, transport, childcare, housing. Rename/edit UI in B. |
| M02-F03 | Personal income sources | P0 | B | NOT_STARTED | Salary and side-project earnings display under distinct sources. | — | Income categories salary/freelance/rental/project seeded. |
| M02-F04 | Family support tracking | P0 | B | NOT_STARTED | A family support report can filter two recipients independently. | — | — |
| M02-F05 | Personal discretionary spending | P0 | B | NOT_STARTED | Totals for these flags sum to the displayed expense total. | — | `spending_class` (essential/discretionary) column seeded. |
| M02-F07 | Personal reimbursements | P0 | B | NOT_STARTED | A repayment reduces the receivable without recording duplicate salary income. | — | `reimbursement_receivable` system account seeded. |
| M02-F08 | Charity and giving | P0 | B | NOT_STARTED | A donation is included in spending and the giving target progress. | — | Charity category seeded. |
| M03-F01 | Create business entities | P0 | A | IMPLEMENTED_UNVERIFIED | Two companies have distinct identifiers and cannot share transactions implicitly. | tests/integration/isolation.test.ts, tests/integration/schema.test.ts (composite FK cross-tenant tests), e2e/phase1a.spec.ts | Each business is its own tenant; composite (id, tenant_id) FKs make implicit sharing impossible. |
| M03-F02 | Business profile | P0 | A | IMPLEMENTED_UNVERIFIED | Updating Business A profile leaves Business B unchanged. | tests/integration/isolation.test.ts (update A leaves B unchanged, optimistic lock), e2e/phase1a.spec.ts | Legal name, trade name, licence, TRN (15-digit), contact, industry. |
| M03-F03 | Business chart of accounts | P0 | A + B | IN_PROGRESS | A journal entry cannot reference an archived account for new activity. | tests/integration/schema.test.ts (archived account rejected) | Default chart with control and system accounts seeded per workspace; DB rejects lines on archived accounts. Editing UI in B. |
| M03-F04 | Double-entry journal | P0 | A + B | IN_PROGRESS | Reject an unbalanced journal; balanced entry posts atomically. | tests/integration/schema.test.ts, tests/unit/ledger-balance.test.ts | DB enforces balanced, atomic (deferred), immutable entries. Posting service and forms in B. |
| M03-F05 | Business income categories | P0 | B | NOT_STARTED | Revenue by category ties to the same-period P&L. | — | Business income categories seeded. |
| M03-F06 | Business operating costs | P0 | B | NOT_STARTED | Selecting a category filters expense totals to that category. | — | Business operating cost categories seeded. |
| M03-F11 | Owner capital contributions | P0 | B | NOT_STARTED | Owner deposit 1000 increases cash and equity by 1000 with no revenue. | — | `owner_capital` and `owner_loan` system accounts seeded. |
| M03-F12 | Owner withdrawals | P0 | B | NOT_STARTED | Owner draw 200 decreases cash and equity without changing operating profit. | — | `owner_drawings` system account seeded. |
| M03-F13 | Business expense reimbursement | P0 | B | NOT_STARTED | Reimbursing a 300 cost clears the payable without a second expense. | — | `reimbursement_payable` system account seeded. |
| M03-F16 | Business fiscal periods | P0 | B | IN_PROGRESS | An ordinary member cannot post into a locked accounting period. | — | Fiscal year start month stored per workspace. Closing dates and period locks not built. |
| M04-F01 | Combined scope selection | P0 | A | IMPLEMENTED_UNVERIFIED | A revoked workspace is excluded immediately. | tests/integration/isolation.test.ts (revoked workspace excluded immediately), e2e/phase1a.spec.ts | Membership re-checked per request. Totals are not computed (C). |
| M04-F02 | All-business view | P0 | A + C | IN_PROGRESS | A personal expense does not change the all-business expense total. | tests/integration/isolation.test.ts (businesses scope excludes personal), e2e/phase1a.spec.ts | Scope listing only; aggregate data in C. |
| M04-F03 | Internal transfer elimination | P0 | C | NOT_STARTED | A 1000 transfer from Personal to Business A creates zero combined external flow. | — | `transactions.internal_flow_id` prepared for matching. |
| M04-F05 | Owner contribution reconciliation | P0 | C | NOT_STARTED | Combined external income remains zero for linked owner funding. | — | Linking via internal_flow_id planned. |
| M04-F06 | Owner distribution reconciliation | P0 | C | NOT_STARTED | A distribution of 500 remains visible separately but not as external consolidated revenue. | — | — |
| M04-F07 | Currency normalization | P0 | A + C | IN_PROGRESS | USD transaction preserves original currency and converted AED value; missing rates are flagged. | tests/unit/exchange.test.ts, tests/integration/schema.test.ts (FX snapshot required) | Exact conversion primitive and historical FX snapshot enforcement exist; normalisation in reports is C. |
| M05-F01 | Bank account register | P0 | B | NOT_STARTED | A new account can store last four digits without full account numbers. | — | Schema stores last four digits only (CHECK constraint tested in schema.test.ts). |
| M05-F02 | Cash wallets | P0 | B | NOT_STARTED | ATM withdrawal is a transfer into cash, not spending. | — | — |
| M05-F03 | Debit cards | P0 | B | NOT_STARTED | A debit card purchase changes the linked bank balance only once. | — | `financial_accounts.linked_account_id` prepared. |
| M05-F04 | Digital wallets | P0 | B | NOT_STARTED | Topping up a wallet is a transfer rather than income. | — | — |
| M05-F05 | Opening balances | P0 | B | NOT_STARTED | Starting balance is excluded from income and expense reports. | — | `opening_balance_equity` account seeded; representation documented. |
| M05-F06 | Account currency | P0 | B | NOT_STARTED | A USD account displays USD even if workspace reporting uses AED. | — | Account currency column exists. |
| M05-F07 | Cleared and pending status | P0 | B | NOT_STARTED | Pending debit moves to cleared without a duplicate posting. | — | — |
| M05-F08 | Account reconciliation | P0 | B | NOT_STARTED | A matching statement closes with difference zero and records the reconciliation date. | — | — |
| M05-F09 | Balance history | P0 | B | NOT_STARTED | Historical balance before a new transaction remains unchanged. | — | — |
| M05-F10 | Account archiving | P0 | B | NOT_STARTED | Archived accounts disappear from new-entry selectors but historical reports remain intact. | — | `archived_at` columns exist. |
| M05-F11 | Account grouping and ordering | P1 | D | NOT_STARTED | Dragging accounts updates order without changing balances. | — | P1. |
| M06-F01 | Manual expense entry | P0 | B | NOT_STARTED | Saving a valid expense creates one posted transaction with required fields. | — | — |
| M06-F02 | Manual income entry | P0 | B | NOT_STARTED | A valid income increases account balance once. | — | — |
| M06-F03 | Quick add templates | P1 | D | NOT_STARTED | Selecting a coffee template pre-fills fields but requires save. | — | P1. |
| M06-F04 | Transfer entry | P0 | B | NOT_STARTED | A same-currency transfer preserves total cash and excludes income/expense. | — | Transfer representation documented. |
| M06-F05 | Split transactions | P0 | B | NOT_STARTED | A 100 expense split 60/40 posts once and totals 100. | — | Exact allocation primitive tested in money.test.ts. |
| M06-F06 | Refunds and reversals | P0 | B | NOT_STARTED | A 30 refund against a 100 purchase reduces net expense to 70. | — | Reversal-once constraint exists. |
| M06-F07 | Transaction edit | P0 | B | NOT_STARTED | After changing category, totals update and prior values remain in history. | — | — |
| M06-F08 | Void and restore | P0 | B | NOT_STARTED | Voiding a posted 100 expense reverses it once; unauthorized void fails. | — | — |
| M06-F09 | Search | P0 | B | NOT_STARTED | Searching a unique merchant returns only authorized matches. | — | — |
| M06-F10 | Advanced filters | P0 | B | NOT_STARTED | Combining amount and account filters returns their intersection. | — | — |
| M06-F11 | Sorting and pagination | P0 | B | NOT_STARTED | Paging a sorted set does not skip or duplicate records. | — | — |
| M06-F12 | Category and subcategory management | P0 | B | NOT_STARTED | Merging categories moves historical references without loss of totals. | — | — |
| M06-F13 | Merchant directory | P0 | B | NOT_STARTED | Two spelling variants can map to one merchant without erasing raw text. | — | — |
| M06-F14 | Tags and notes | P0 | B | NOT_STARTED | A single transaction tagged travel and client remains one transaction. | — | — |
| M06-F15 | Attachment management | P0 | D | NOT_STARTED | A user without workspace access cannot download an attachment. | — | Depends on M25-F10 private storage. |
| M06-F17 | Duplicate review | P0 | B | NOT_STARTED | Two different legitimate purchases of equal amount can be retained with confirmation. | — | Per-tenant unique external reference / idempotency key / fingerprint index exist. |
| M06-F18 | Transaction status lifecycle | P0 | B | NOT_STARTED | Drafts do not affect posted balances; invalid state changes are rejected. | — | Status enum (draft/pending/posted/reconciled/void) exists. |
| M06-F19 | Cross-currency transactions | P0 | B | NOT_STARTED | A transfer with a fee separates FX movement from fee expense. | — | FX snapshot enforcement on journal lines exists. |
| M06-F20 | Mixed personal/business expense allocation | P0 | B | NOT_STARTED | A 100 payment allocated 60 personal and 40 business yields 100 combined spending, not 200. | — | `allocation_scope` columns exist. |
| M22-F01 | Income report | P0 | C | NOT_STARTED | Report totals match posted income for selected workspace and period. | — | — |
| M22-F02 | Expense report | P0 | C | NOT_STARTED | Category subtotals reconcile to net expenses after refunds. | — | — |
| M22-F03 | Savings report | P0 | C | NOT_STARTED | Income 1000 and expense 800 reports 200 surplus; own savings transfer is not expense. | — | — |
| M22-F04 | Expense ratio report | P0 | C | NOT_STARTED | At 800/1000 displays 80%; zero income displays N/A. | — | — |
| M22-F08 | Monthly comparison charts | P0 | C | NOT_STARTED | A zero-activity month still renders a zero point. | — | — |
| M22-F10 | Category breakdown charts | P0 | C | NOT_STARTED | Selecting category links to same filtered report. | — | — |
| M24-F02 | Owner role | P1 | A | IMPLEMENTED_UNVERIFIED | Last owner cannot remove themselves without transfer of ownership. | tests/integration/schema.test.ts (last owner protected), tests/unit/permissions.test.ts | Creator is owner; DB trigger blocks removing/demoting the last owner. Ownership transfer flow is Phase 4 (M24-F11). |
| M24-F08 | Granular permission controls | P0 | A + D | IN_PROGRESS | Direct API request without permission returns denial, even if UI is bypassed. | tests/integration/isolation.test.ts (viewer gets 403 on write), tests/unit/permissions.test.ts | Backend permission checks on every API route plus per-membership grant table. No UI to manage grants yet. |
| M25-F01 | Registration and sign-in | P0 | A | IMPLEMENTED_UNVERIFIED | Unverified user cannot access financial data. | tests/integration/auth.test.ts, e2e/phase1a.spec.ts | Email+password with mandatory verification. Email delivery is a LOCAL dev outbox only; production email provider not approved. |
| M25-F02 | Password reset and recovery | P0 | D | IN_PROGRESS | Reusing or expiring reset token fails. | tests/integration/auth.test.ts (reset token single-use, sessions revoked) | Pages and tokens work locally; needs approved email provider before production. |
| M25-F03 | Multi-factor authentication | P0 | D | NOT_STARTED | Sensitive export or ownership change requires valid step-up where configured. | — | Better Auth two-factor plugin planned; session freshAge set for step-up. |
| M25-F05 | Tenant and workspace isolation | P0 | A | IMPLEMENTED_UNVERIFIED | Cross-tenant identifier manipulation returns denial and no data. | tests/integration/isolation.test.ts, tests/integration/schema.test.ts, e2e/phase1a.spec.ts | Deny-by-default for all current queries; re-verify at D when files and jobs exist. |
| M25-F06 | Session and device management | P0 | A + D | IN_PROGRESS | Revoking session invalidates its subsequent requests. | tests/integration/auth.test.ts (sign-out invalidates, forged cookie rejected) | Device list and per-session revoke UI in D. |
| M25-F07 | Transport and storage encryption | P0 | D | BLOCKED | Non-TLS access blocked and encrypted file storage verified. | — | Blocked on hosting decision D09 (TLS termination, encrypted storage/backups, KMS). HSTS header ready for production. |
| M25-F08 | Secrets and service credentials | P0 | A + D | IN_PROGRESS | Client bundle and logs contain no live credentials. | scripts/secret-scan.ts | Validated server-only env; repo and client bundle scan clean. Managed secret storage depends on hosting (D09). |
| M25-F09 | Financial audit log | P0 | A + B | IN_PROGRESS | Changing amount produces immutable event; ordinary users cannot modify logs. | tests/integration/schema.test.ts (append-only), tests/integration/isolation.test.ts (events recorded) | Append-only table enforced by triggers; workspace/profile/auth events recorded. Amount-change events need B. |
| M25-F10 | Private file controls | P0 | D | NOT_STARTED | Unauthorized or expired attachment URL fails; invalid file quarantined. | — | Needs an approved private object storage provider. |
| M25-F11 | Data retention and account deletion | P0 | D | NOT_STARTED | Deletion request removes eligible data and schedules backup expiry; exceptions explained. | — | — |
| M25-F12 | Data export and portability | P0 | D | NOT_STARTED | Export includes selected scope and never another tenant's data. | — | — |
| M25-F13 | Backup and restore | P0 | D | BLOCKED | Restore drill recovers known test data without cross-tenant exposure. | — | Blocked on hosting decision D09 and agreed RPO/RTO. |
| M25-F14 | Arabic and English localization | P0 | A + D | IN_PROGRESS | Switching language mirrors navigation correctly and preserves data. | e2e/phase1a.spec.ts (RTL/LTR switch), tests/unit/money.test.ts (formatting) | Complete AR/EN dictionaries for built screens; completeness audit at D. |
| M25-F15 | Currency and exchange-rate settings | P0 | A + B | IN_PROGRESS | Currency change does not overwrite original amounts or historical rates. | tests/unit/exchange.test.ts, tests/integration/schema.test.ts, tests/unit/validation.test.ts | AED default, 14 currencies with minor units, FX snapshot table, base currency immutable after creation. |
| M25-F16 | Timezone and fiscal preferences | P0 | A + B | IN_PROGRESS | Midnight transaction is grouped by chosen timezone. | tests/unit/validation.test.ts | Asia/Dubai default, timezone/week start/fiscal start stored. Timezone-aware grouping in C. |
| M25-F17 | Theme and accessibility | P0 | A + D | IN_PROGRESS | Core forms work at 360px width and via keyboard without clipped fields. | e2e/phase1a.spec.ts (dark persists), e2e/mobile.spec.ts (360px, keyboard) | Light/dark/system theme, keyboard focus styles. Full accessibility audit at D. |
| M25-F18 | Mobile-first PWA | P0 | A + D | IN_PROGRESS | Supported phone can install; offline draft syncs once or stays safely queued. | e2e/mobile.spec.ts | Manifest, icons and responsive navigation. Service worker and offline drafts in D. |
| M25-F19 | Cross-device synchronization | P0 | D | NOT_STARTED | Concurrent conflicting edits trigger resolution and audit. | — | Optimistic `version` columns prepared on tenants, accounts, transactions. |
| M25-F21 | Versioned API and mobile readiness | P0 | A + B | IN_PROGRESS | A contract test proves same validated transaction result from web and API. | tests/integration/isolation.test.ts (direct API) | Versioned /api/v1 with shared domain services. Web-vs-API contract test needs transactions (B). |

## Engineering release gates touched in Checkpoint A

| Gate | Checkpoint A evidence | Status |
|---|---|---|
| E01 Money precision | BigInt minor units, exact FX, property tests (`tests/unit/money.test.ts`, `exchange.test.ts`, `ledger-balance.test.ts`), DB balance trigger | IN_PROGRESS |
| E02 Database & migrations | 3 versioned migrations, fresh install tested on every run; rollback strategy documented (forward-fix + restore), not yet rehearsed | IN_PROGRESS |
| E03 API contracts & authorization | `/api/v1`, zod validation, authz on every route, cross-tenant tests; `docs/API.md` (no OpenAPI file yet) | IN_PROGRESS |
| E04 Posting & concurrency | Deferred balance constraint, per-tenant idempotency/external-ref uniqueness, optimistic `version` | IN_PROGRESS |
| E10 Security verification | Threat notes in SECURITY.md, secret scan, rate limits, headers; dependency audit run (see TESTING_REPORT.md); no pen test | IN_PROGRESS |
| E12 Testing coverage | Unit, integration, E2E linked to IDs above | IN_PROGRESS |
| E15 Environment separation | `APP_ENV` boundary, production rejects dev mail transport and non-HTTPS URL | IN_PROGRESS |
| E18 Traceability | This matrix | IN_PROGRESS |
