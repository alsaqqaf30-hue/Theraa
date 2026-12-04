# THARAA | ثراء — Security (Checkpoint A)

Status: **foundation only, local development**. Not production-ready and not deployed. No real financial
data, bank credentials or personal data are used anywhere; seeds are synthetic (`*@example.test`).

## 1. Threat model (summary)

| Threat | Control in Checkpoint A | Evidence |
|---|---|---|
| Unauthenticated access to data | Every `/api/v1` route goes through `apiRoute` → session required (401); unverified email → 403. Pages under `/app` call `requirePageSession`. `src/proxy.ts` only does an optimistic redirect, it is **not** the security boundary. | `tests/integration/isolation.test.ts` "unauthenticated requests are denied"; e2e redirect test |
| User A reading/writing user B's workspace (direct API, guessed IDs) | `requireWorkspaceAccess(userId, workspaceId, permission)` before any read or body parsing; non-member and nonexistent IDs both return the **same 404** | isolation tests: direct ID, guessed/malformed UUIDs, PATCH with valid and invalid bodies, combined view |
| Cross-tenant references inside the DB | Composite `(id, tenant_id)` foreign keys on every child table | `tests/integration/schema.test.ts` |
| Privilege misuse inside a workspace | Permission catalogue (`resource:action`), role defaults, per-membership allow/deny grants (deny wins), 403 when missing | `tests/unit/permissions.test.ts`; shared-membership integration test |
| Tampering with financial history | Journal immutability, balance at COMMIT, append-only `audit_events` (UPDATE/DELETE/TRUNCATE rejected) | schema integration tests |
| CSRF | SameSite=Lax HttpOnly cookies; mutating API calls require `Origin` = app origin; Better Auth origin checks | "rejects state changes without a same-origin Origin" test |
| Injection / malformed input | Drizzle parameterised queries; zod `.strict()` validation; 64 KB JSON cap; `application/json` only | validation unit + integration tests |
| Credential theft | Better Auth (no hand-rolled crypto): scrypt hashes, min 10 / max 128 chars, email verification required, sessions revoked on password reset, DB sessions deleted on sign-out | `tests/integration/auth.test.ts` |
| Brute force | Better Auth rate limits: sign-in/sign-up 5/min, reset & verification email 3/5 min, 100/min default (disabled only when `APP_ENV=test`) | config `src/server/auth/auth.ts` |
| Account enumeration | Better Auth returns the same password-reset response for known and unknown emails | Library behaviour; **no dedicated test yet** (Checkpoint D) |
| Caching of private data | Cache Components off; API `Cache-Control: no-store`; pages dynamic | "marks API responses as non-cacheable" test |
| Clickjacking / sniffing | CSP `frame-ancestors 'none'`, X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy, COOP; HSTS in production | `next.config.ts` |
| Secret leakage | `.env` gitignored, `.env.example` placeholders only; `pnpm secrets:scan` checks tracked files for key patterns and the client bundle for server secret values; env validated server-side (`server-only`) | secrets:scan output in TESTING_REPORT.md |
| Dev shortcuts reaching production | `APP_ENV` boundary: production rejects `MAIL_TRANSPORT=dev-outbox`, non-https URLs, short secrets; seed refuses to run in production | `src/server/env.ts`, `scripts/seed.ts` |

## 2. Sessions (M25-F06 foundation)
- Database-backed sessions (`auth_sessions`), 7-day expiry, refreshed at most daily, cookie prefix `tharaa`,
  `Secure` in production, HttpOnly, SameSite=Lax.
- Sessions store IP and user agent so the device list (M25-F06) can be built in Checkpoint D.
- Sign-out deletes the session row; password reset revokes all sessions.

## 3. Audit (M25-F09 foundation)
`audit_events` records actor, tenant, action, entity, before/after, request id, IP and user agent for:
registration, session creation, workspace create/update, preference changes. It is append-only at the
database level and readable only by workspace members with `audit:read`.

## 4. Email
No email provider is approved (decision D09 open). Verification and reset emails are written as JSON files
to a local **dev outbox** (`.dev-outbox/`, gitignored) only when `APP_ENV` is development/test. Production
start-up fails with that transport, so there is no fake production email.

## 5. Known gaps (must be closed before any production use)

| Gap | Planned |
|---|---|
| Row-level security (PostgreSQL RLS) not enabled — isolation relies on service queries + composite FKs | Checkpoint D defence-in-depth |
| CSP still allows `'unsafe-inline'` scripts (Next.js inline bootstrap) | Nonce-based CSP, Checkpoint D |
| MFA (M25-F03) not implemented | Better Auth `twoFactor` plugin, Checkpoint D |
| Device/session management UI (M25-F06) | Checkpoint D |
| Rate-limit store is in-memory (per process) | DB/Redis store when hosting is chosen |
| Transport/storage encryption and backups (M25-F07, M25-F13) | **BLOCKED** on hosting decision D09 |
| No production email provider (verification/reset only work locally) | Owner decision |
| Data export / deletion (M25-F11, M25-F12) | Checkpoint D (delete path already allowed by triggers) |
| `pnpm audit`: 1 moderate advisory in esbuild ≤0.24.2 via `drizzle-kit → @esbuild-kit` (dev tooling only, dev-server CORS issue; not shipped in the app bundle) | Track upstream drizzle-kit |
| Non-owner roles exist in the schema but cannot be created via the product yet | Sharing features, later phase |

## 6. Rules for contributors
- Never commit `.env` or real data. Use `*@example.test` addresses for fixtures.
- Every new service function takes a `WorkspaceContext` from `requireWorkspaceAccess` and filters by
  `ctx.tenantId`. Add an isolation test for every new tenant-scoped route.
- Money only via `Money` / BigInt minor units.
