# THARAA — Phase 1A Technical Handover Report

Checkpoint: **Phase 1, Checkpoint A — Architecture & Foundation**. Date: 2026-12-01.
Prepared by Claude (lead execution engineer) for the founder and the ChatGPT architect/QA reviewer.

---

## 1. Executive summary
Checkpoint A is complete for its authorised scope and every automated check passes. THARAA now has a
running Next.js 16 / PostgreSQL 16 modular monolith with real email-and-password authentication (Better
Auth), persistent Personal and Business workspaces, a read-only Combined view shell, server-side workspace
authorization proven by cross-tenant tests, the full financial schema with database-enforced double-entry
integrity, exact-money primitives, an Arabic-first RTL app shell with English LTR, dark mode and mobile
navigation, and the documentation set including the 90-ID Phase 1 feature matrix.

No transaction entry, balance, or report exists (Checkpoints B and C). No data shown in the product is
fabricated: every financial tile shows "—" with an explanation. Nothing has been deployed, no paid service
has been used, and all data is synthetic. Checkpoint B has **not** been started.

**Recommendation: PASS for Checkpoint A**, with the blocked items in section 12 carried forward
(they depend on owner decisions, not on code).

## 2. Progress against Checkpoint A tasks
| Task | Status |
|---|---|
| A01 Project setup (stack, lockfile, `.env.example`, scripts, local DB instructions, deterministic fixtures) | Done |
| A02 Authentication (register, verify email, sign in/out, reset, DB sessions, rate limits) | Done (local email outbox only) |
| A03 Multi-workspace (personal onboarding, business entities, switcher, combined scope) | Done (combined totals intentionally null) |
| A04 Database foundation (20 tables, 3 migrations, constraints, indexes, isolation) | Done |
| A05 Financial architecture (schema, triggers, money primitives, foundational tests) | Done (no posting engine, by scope) |
| A06 Arabic-first app shell (RTL/LTR, light/dark, mobile nav, PWA manifest) | Done |
| A07 Security foundation (authz, CSRF, headers, validation, audit, secret scan) | Done; gaps listed in SECURITY.md |
| A08 Documentation and 90-ID feature matrix | Done |
| QA run and screenshots | Done, all green (section 10) |

## 3. Architecture
Modular monolith: one Next.js app serving the web/PWA UI and a versioned JSON API (`/api/v1`), one
PostgreSQL database. UI server components and API routes call the same domain services, and both obtain a
`WorkspaceContext` only through `requireWorkspaceAccess`. **Tenant = workspace**: every personal workspace
and every business entity is its own tenant; Combined is a computed view. Composite `(id, tenant_id)`
foreign keys make cross-tenant references impossible in the database itself; triggers enforce balanced,
atomic, immutable journals, FX snapshots, archived accounts, append-only audit and last-owner protection.
Details and decisions AD-1…AD-11: `docs/ARCHITECTURE.md`.

## 4. Versions and dependencies
Runtime: Node.js 22.23.5, pnpm 10.28.0, PostgreSQL 16.15.
App: next 16.4.6, react / react-dom 19.3.0, typescript 5.9.3 (strict), tailwindcss 4.3.3, better-auth 1.7.29,
drizzle-orm 0.45.4, drizzle-kit 0.31.11, postgres (postgres.js) 3.4.x, zod 4.x, lucide-react,
@fontsource/ibm-plex-sans-arabic, server-only.
Test/tooling: vitest 4.1.12, fast-check 4.11, @playwright/test 1.63.0, eslint (next config), prettier 3.10, tsx 4.23.
No paid or external runtime service.

## 5. Database schema and ERD
20 tables: users, auth_sessions, auth_identities, auth_verifications, currencies, tenants,
personal_workspaces, business_entities, memberships, membership_permission_grants, user_profiles,
ledger_accounts, financial_accounts, categories, exchange_rate_snapshots, transaction_sources, transactions,
journal_entries, journal_entry_lines, audit_events.
Migrations: `0000_initial_schema.sql` (generated, reviewed), `0001_ledger_integrity_and_audit_guards.sql`
(hand-written triggers), `0002_reference_currencies.sql` (14 currencies). Mermaid ERD and per-table
constraints: `docs/DATABASE_SCHEMA.md`. Opening balances and internal transfer representation:
`docs/FINANCIAL_RULES.md` §4–5.

## 6. Feature IDs
All 90 Phase 1 IDs are mapped in `docs/PHASE1_FEATURE_MATRIX.md` with checkpoint, acceptance criterion,
test evidence and notes.

| Status | Count | IDs |
|---|---|---|
| VERIFIED | 0 | Requires independent review evidence |
| IMPLEMENTED_UNVERIFIED | 6 | M03-F01, M03-F02, M04-F01, M24-F02, M25-F01, M25-F05 |
| IN_PROGRESS | 19 | Foundation built; acceptance needs B/C/D (e.g. M01-F01, M02-F01, M02-F02, M03-F03, M03-F04, M03-F16, M04-F02, M04-F07, M24-F08, M25-F02, M25-F06, M25-F08, M25-F09, M25-F14–F18, M25-F21) |
| BLOCKED | 2 | M25-F07, M25-F13 (hosting decision D09) |
| NOT_STARTED | 63 | Checkpoints B/C/D |

## 7. Created / modified files
162 files changed versus the create-next-app commit (`e85bc54`). Main groups:
- `drizzle/` migrations and snapshots; `drizzle.config.ts`
- `src/server/` env, db schema/client, auth, authz, services, api handler, audit, mail, validation, errors
- `src/app/` auth pages, app shell routes (`/app`, `/app/w/[workspaceId]/*`, combined, profile, settings,
  onboarding, businesses/new), API routes (`/api/auth/*`, `/api/v1/*`), layout, globals.css, manifest, icons,
  `src/proxy.ts`
- `src/components/` brand, shell, forms, ui; `src/lib/` money, ledger, i18n (ar/en), clients; `src/config/brand.ts`
- `scripts/` migrate, seed, secret-scan, generate-icons
- `tests/` unit, integration, helpers; `e2e/`; `vitest.config.mts`, `playwright.config.ts`
- `docs/` ARCHITECTURE, DATABASE_SCHEMA, FINANCIAL_RULES, SECURITY, API, PHASE1_FEATURE_MATRIX,
  DEVELOPMENT_LOG, TESTING_REPORT, this report, screenshots; `README.md`, `.env.example`, `.gitignore`
Full list: `git diff --stat e85bc54..phase-1a/foundation`.

## 8. Screenshots (desktop)
`docs/screenshots/`: 01-login-ar-desktop, 02-check-email-ar, 03-onboarding-personal-ar,
04-personal-overview-ar-desktop, 05-workspace-switcher-ar-desktop, 06-combined-view-ar-desktop,
07-business-overview-en-ltr-desktop, 08-business-overview-en-dark, 09-login-en-ltr-desktop.

## 9. Mobile, desktop and RTL screenshots
Mobile (Arabic RTL): `mobile-android-01…05` (Pixel 7) and `mobile-iphone-size-01…05` (iPhone 13 viewport,
rendered in Chromium): login, personal overview, drawer, business form, workspace switcher.
RTL/LTR and dark: desktop 01–06 (AR RTL), 07 and 09 (EN LTR), 08 (EN dark).

## 10. Test commands and actual results
| Command | Exit | Result |
|---|---|---|
| `pnpm install --frozen-lockfile` (after `rm -rf node_modules .next`) | 0 | clean install |
| `pnpm db:migrate` (new empty DB) | 0 | 3 migrations, 20 tables |
| `pnpm db:seed` | 0 | 2 synthetic users, idempotent |
| `pnpm lint` | 0 | 0 warnings |
| `pnpm typecheck` | 0 | no errors |
| `pnpm test:unit` | 0 | 36/36 |
| `pnpm test:integration` | 0 | 53/53 (auth 8, isolation 23, schema 22) |
| `pnpm build` | 0 | production build OK |
| `pnpm secrets:scan` | 0 | no findings |
| `pnpm test:e2e` | 0 | 11/11 (desktop 7, Android 2, iPhone-size 2) |
| `pnpm audit` | 1 | 1 moderate, dev-only (esbuild via drizzle-kit) |
Details: `docs/TESTING_REPORT.md`.

## 11. Security verification
- **Unauthenticated requests:** all `/api/v1` data routes → 401 (integration + E2E); `/app` pages redirect.
- **Cross-tenant (User A vs User B):** B gets 404 with no data for A's personal and business workspaces by
  direct ID, guessed and malformed IDs, PATCH with valid and invalid bodies; A's data unchanged; combined view
  excludes A; E2E repeats this through UI and direct API.
- **Database isolation:** composite FKs reject cross-tenant links (tested).
- **Permissions:** viewer membership gets 403 on write; revoked membership excluded immediately.
- **Sessions:** unverified users get no session; sign-out invalidates; forged cookie rejected; password reset
  revokes sessions; reset tokens single-use.
- **Passwords:** Better Auth scrypt hashes only; plain password never stored (tested).
- **CSRF / input:** cross-origin state changes rejected; strict zod validation; 64 KB cap; no-store.
- **Audit:** append-only enforced by triggers (UPDATE/DELETE/TRUNCATE rejected).
- **Secrets:** `.env` gitignored; scan of 158 tracked files and the client bundle is clean.
- **Money precision:** BigInt minor units, HALF_EVEN, exact FX, allocation property tests, DB balance trigger.
Gaps: `docs/SECURITY.md` §5.

## 12. Known defects and limitations
- No production email: verification/reset emails go to a local dev outbox (`.dev-outbox/`).
- WebKit/Safari not tested (not installable here); iPhone layout emulated in Chromium.
- RLS not enabled; CSP allows inline scripts; MFA, device management, export/deletion not built (D).
- Rate-limit store is in memory (single process).
- `pnpm audit` moderate advisory in dev-only esbuild (drizzle-kit dependency).
- Non-owner roles exist in schema/authorization but cannot be created via the product.
- No OpenAPI file yet (`docs/API.md` is the contract for now).
No known functional defects in the delivered scope.

## 13. Assumptions and deviations
- **Cache Components disabled** (private per-user financial data; nothing prerendered).
- **Email via local dev outbox** as the "clearly labelled local test setup" the prompt allows; production
  refuses this transport.
- **Tenant = workspace** (strongest isolation between legal entities).
- Base currency fixed at workspace creation (changing it would rewrite history; M25-F15).
- `projected` balances are computed, not stored as a transaction status.
- Password reset pages built in A as foundation, although M25-F02 belongs to D.
- Next.js 16 `proxy.ts` used only as an optimistic redirect; server checks are the boundary.
- Cleared balance = posted + reconciled (*assumption*, to confirm in B).

**Ambiguities found in the inputs (recommended resolutions, for owner/architect confirmation):**
| # | Ambiguity | Recommendation |
|---|---|---|
| Q1 | Checkpoint names differ: execution plan (B Financial Calculation Engine, C Dashboard & UX, D Testing/Security) vs Phase 1A prompt (B financial core, C dashboard/reports, D remaining IDs + hardening) | Treat as the same four checkpoints; matrix uses the plan's names |
| Q2 | M25-F02 (password reset) is mapped to D, but the A02 instructions require reset in A | Built and tested locally in A; production completion in D once email is approved |
| Q3 | M24-F02 acceptance ("last owner cannot remove themselves without transfer of ownership") needs ownership transfer, which is M24-F11 (later phase) | Enforce the block now (done, DB trigger); transfer flow stays with M24-F11 |
| Q4 | M01-F07 example shows "1900 projected" from cleared 2000 and pending −100, i.e. pending counts toward projected, not cleared | Cleared = posted + reconciled; projected = cleared + pending (+ Phase 3 schedules) |
| Q5 | Base currency change (M25-F15) could imply restating history | Base currency fixed at workspace creation; a change means a new workspace or a future migration tool |
| Q6 | Prompt asks for iOS screenshots; no WebKit available here | iPhone viewport in Chromium now; real Safari check in D |

## 14. Operating costs and external dependencies
Current cost: **zero**. Everything runs locally from open-source packages. Decisions needed before
production (each may carry cost): hosting and managed PostgreSQL with backups (D09), transactional email
provider, object storage for attachments (D), error monitoring, domain and TLS. None purchased.

## 15. Repository, branch and commit
- Repository: `github.com/alsaqqaf30-hue/theraa` (private)
- Branch: `phase-1a/foundation`, pull request into `main`
- Commits: `3a347e1` (schema, migrations, money, auth, authz, API), `737f4e8` (app shell, onboarding,
  businesses, combined, seed, secret scan, E2E), plus the documentation/handover commit at the PR head.

## 16. Local install instructions
```bash
git clone https://github.com/alsaqqaf30-hue/theraa.git && cd theraa && git checkout phase-1a/foundation
corepack enable && pnpm install --frozen-lockfile
sudo -u postgres psql -c "CREATE ROLE tharaa LOGIN PASSWORD 'tharaa_local_dev' CREATEDB;"
sudo -u postgres createdb -O tharaa tharaa_dev
cp .env.example .env   # set DATABASE_URL and a random BETTER_AUTH_SECRET
pnpm db:migrate
SEED_DEMO_PASSWORD='choose-a-local-password' pnpm db:seed
pnpm dev               # http://localhost:3000
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm test:e2e
```
New registrations: open the newest file in `.dev-outbox/` and follow the verification link.

## 17. Remaining requirements
- **Checkpoint B (financial core):** accounts register, opening balances, categories management, manual
  income/expense, transfers, refunds, splits, edit/void/reversal, reconciliation, duplicate review,
  idempotent posting service, merchants, tags.
- **Checkpoint C:** dashboard and reports for personal/business/combined scope with date filters, internal
  flow elimination, FX normalisation, charts and drill-down.
- **Checkpoint D:** MFA, session/device management, export, deletion, backup/restore, RLS, nonce CSP, PWA
  offline, accessibility audit, full regression, evidence for every Phase 1 ID.
- **Owner decisions:** D09 hosting/email/storage; approve provisional brand and slogan.

## 18. Final status
**PASS — Checkpoint A** (recommended). All authorised tasks are implemented and every automated check
ran and passed. Items that cannot be done without owner decisions are reported as BLOCKED, not passed.
Awaiting founder approval before starting Checkpoint B.
