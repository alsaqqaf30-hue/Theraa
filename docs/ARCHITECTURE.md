# THARAA | ثراء — Architecture

Status: Phase 1, Checkpoint A (Architecture & Foundation). Synthetic data only. Not production-ready.

## 1. Shape of the system

A **modular monolith**: one Next.js application that serves the web/PWA UI and a versioned JSON API,
backed by one PostgreSQL database. No microservices, queues or third-party runtime services are used
in Checkpoint A.

```
Browser / future iOS & Android
        │  HTTPS (cookie session today; bearer tokens planned for native clients)
        ▼
┌───────────────────────── Next.js 16 (Node.js runtime) ──────────────────────────┐
│ proxy.ts           optimistic redirect to /login when no session cookie         │
│ app/(auth)/*       login, register, verify, reset (client → Better Auth)        │
│ app/app/*          authenticated shell (server components)                      │
│ app/api/auth/*     Better Auth handler (sign-up/in/out, verify, reset)          │
│ app/api/v1/*       versioned REST API (JSON)                                    │
│        │                                                                        │
│        ▼                                                                        │
│ server/api/handler.ts     request id, same-origin check, auth, errors, no-store │
│ server/authz/*            requireWorkspaceAccess → WorkspaceContext             │
│ server/services/*         domain services (workspaces, combined, profile, audit)│
│ server/audit/*            append-only audit writer                              │
│ server/db/*               Drizzle ORM schema + postgres.js client               │
│ lib/money, lib/ledger     pure exact-money and double-entry primitives          │
└──────────────────────────────────────────┬─────────────────────────────────────┘
                                           ▼
                         PostgreSQL 16 (constraints + integrity triggers)
```

Both the UI (server components) and the API call the **same service functions**, and both obtain a
`WorkspaceContext` only through `requireWorkspaceAccess` / `resolveWorkspaceAccess`. That is the
reuse point for future native apps (M25-F21): they will call `/api/v1` and hit identical rules.

## 2. Modules (directories)

| Path | Responsibility |
|---|---|
| `src/server/env.ts` | Validates server-only environment once; enforces dev/prod boundaries (`APP_ENV`). |
| `src/server/db/schema/*` | Drizzle table definitions (auth, tenancy, reference, finance, audit). |
| `drizzle/*.sql` | Versioned migrations (generated + hand-written integrity triggers). |
| `src/server/auth/*` | Better Auth configuration, session helpers for pages and API. |
| `src/server/authz/*` | Permission catalogue, role defaults, workspace access resolution. |
| `src/server/services/*` | Workspace creation/update, seeded templates, combined scope, profile, audit read. |
| `src/server/api/handler.ts` | Uniform API wrapper (auth, CSRF origin check, JSON limits, error mapping). |
| `src/server/mail/mailer.ts` | Email boundary. Only a local dev outbox exists (no paid provider approved). |
| `src/lib/money/*` | `Money` (BigInt minor units), decimal parsing/rounding, FX conversion, currencies. |
| `src/lib/ledger/balance.ts` | Pure double-entry balance check (mirrors DB trigger). |
| `src/lib/i18n/*` | Arabic (default, RTL) and English (LTR) dictionaries; locale/theme cookies. |
| `src/components/*` | Shell (header, switcher, mode tabs, side/bottom nav, drawer), forms, brand. |
| `src/config/brand.ts` | Provisional brand: name, colours, slogans (single place to change). |

## 3. Key decisions

| # | Decision | Why | Alternatives considered |
|---|---|---|---|
| AD-1 | Next.js 16 App Router, TypeScript strict, Tailwind 4 | Requested stack; one deployable for UI + API | Separate API server (rejected: unnecessary for Phase 1) |
| AD-2 | **Cache Components disabled** (`cacheComponents: false`) | Every page renders private per-user financial data; nothing may be prerendered or shared-cached. Simpler, safer request-time rendering. | Cache Components with `use cache: private` (more moving parts, no benefit yet) |
| AD-3 | PostgreSQL 16 + **Drizzle ORM** + postgres.js | Type-safe, SQL-first, plain-SQL versioned migrations, no binary engine download | Prisma (heavier engine, less control over custom triggers) |
| AD-4 | **Better Auth 1.7** (email + password, DB sessions) | Maintained library; scrypt hashing, verification tokens, password reset, rate limits, future 2FA/passkey/bearer plugins | Auth.js (credentials flow discouraged), hand-rolled (forbidden) |
| AD-5 | **Tenant = workspace** | One personal workspace per user and one tenant per business entity gives each entity an independent data scope (M03-F01). Combined is a computed view, not a tenant. | Tenant = user with workspaces inside (weaker isolation between businesses) |
| AD-6 | Composite `(id, tenant_id)` foreign keys | The database itself makes cross-tenant references impossible, not only app code | App-level checks only |
| AD-7 | Integrity triggers in migration 0001 | Balanced, atomic, immutable journals and append-only audit hold even for direct SQL | Service-layer checks only |
| AD-8 | BigInt minor units + `numeric` FX rates | No binary floats for money (E01) | `numeric` amounts everywhere (fine in DB, but JS needs BigInt anyway) |
| AD-9 | Cookie locale/theme, persisted to profile when signed in | URLs stay locale-free; server renders correct `dir` with no flash | Locale-prefixed routes (`/ar`, `/en`) |
| AD-10 | 404 for both "does not exist" and "not a member" | Guessed IDs reveal nothing | 403 for non-members (leaks existence) |
| AD-11 | `APP_ENV` separate from `NODE_ENV` | `next start` always sets NODE_ENV=production; tests and local runs still need a non-production boundary | Rely on NODE_ENV |

## 4. Request flow (API example: `PATCH /api/v1/workspaces/:id`)

1. `apiRoute` assigns a request id, rejects cross-origin state changes (Origin must equal `BETTER_AUTH_URL`).
2. Session cookie → Better Auth `getSession`; missing → 401, unverified email → 403.
3. `requireWorkspaceAccess(userId, id, "workspace:update")`: UUID check, active membership + active tenant
   query, permission set (role defaults + grants). Not a member → 404; lacks permission → 403.
4. Only then is the JSON body read (64 KB cap, `application/json` only) and validated with zod (`.strict()`).
5. Service runs in a DB transaction with an optimistic `version` check, writes an audit event with
   before/after, returns the new state. Response is `Cache-Control: no-store`.

## 5. Multi-workspace model

- **Personal**: exactly one per user (`personal_workspaces.owner_user_id UNIQUE`), private by default.
- **Business**: any number per user; each has a `business_entities` profile and its own chart of accounts and categories.
- **Combined**: `GET /api/v1/combined?scope=all|businesses` lists workspaces where the user currently holds
  `reports:read`. Totals are deliberately `null` until checkpoint C builds the reporting engine with
  internal-flow elimination. The UI says so explicitly.
- **Future sharing** (family, accountant, manager, staff): `memberships.role` already supports
  `admin | accountant | manager | contributor | viewer` and `membership_permission_grants` supports per-user
  overrides. Nothing in Checkpoint A can create a non-owner membership; tests insert one directly to prove the
  authorization rules already work.

## 6. Future modules (documented, NOT implemented)

| Planned table / component | Phase | Purpose |
|---|---|---|
| `accounting_periods` | 1B/1D | Fiscal periods, closing dates, locks (M03-F16) |
| `reconciliations` | 1B | Statement reconciliation records (M05-F08) |
| `merchants`, `merchant_aliases`, `tags`, `transaction_tags` | 1B | M06-F13, M06-F14 |
| `attachments` + private object storage | 1D | M06-F15, M25-F10 (provider not chosen) |
| `import_batches`, `import_rows`, `jobs` | 2 | Statement/SMS/receipt capture with staging and quarantine (E05) |
| `budgets`, `recurring_schedules`, `goals`, `loans`, `cards` | 3 | Budgeting and commitments |
| `invoices`, `bills`, `projects`, `cost_centers`, `fixed_assets` | 4 | Business accounting |
| AI / WhatsApp adapters | 5 | Not started; no provider |
| Open Banking adapters, native apps, billing | 6 | Not started; no provider |

## 7. Mobile and native readiness

- Mobile-first responsive layout, bottom navigation and drawer below 1024 px, PWA manifest and icons.
- API is versioned (`/api/v1`, `x-api-version` header) and returns `{ data }` / `{ error: { code, message } }`.
- Native clients will need bearer-token sessions (Better Auth `bearer` plugin) and CSRF rules adjusted for
  non-browser clients. Planned for Phase 6; no change to the database is required.

## 8. Operating environment (local only in Checkpoint A)

Node.js 22 LTS, PostgreSQL 16, pnpm 10. No hosting, email, storage or monitoring provider is selected
(registry decision D09 is open). See `SECURITY.md` and the handover report for cost items.
