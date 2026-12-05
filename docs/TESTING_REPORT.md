# THARAA | ثراء — Testing Report (Checkpoint A)

Run date: 2026-12-01 (UTC). Environment: Linux container, Node.js 22.23.5, pnpm 10.28.0,
PostgreSQL 16.15 (local), Chromium (Playwright 1.63 prebuilt). All data synthetic.

## Results (actual exit codes)

| # | Command | Exit | Result |
|---|---|---|---|
| 1 | `rm -rf node_modules .next && pnpm install --frozen-lockfile` | 0 | Clean install from lockfile (pnpm store cache warm) |
| 2 | `pnpm db:migrate` on a **new empty database** (`tharaa_fresh`) | 0 | 3 migrations applied; 20 tables in `public` |
| 3 | `SEED_DEMO_PASSWORD=… pnpm db:seed` (fresh DB and dev DB, run twice) | 0 | 2 synthetic users, idempotent |
| 4 | `pnpm lint` | 0 | ESLint, 0 errors, 0 warnings (`--max-warnings=0`) |
| 5 | `pnpm typecheck` | 0 | `tsc --noEmit` strict, no errors |
| 6 | `pnpm test:unit` | 0 | **36 / 36 passed** (6 files) |
| 7 | `pnpm test:integration` | 0 | **53 / 53 passed** (3 files, real PostgreSQL, DB dropped/recreated and migrated each run) |
| 8 | `pnpm test` (after clean install) | 0 | 89 / 89 passed (9 files) |
| 9 | `pnpm build` | 0 | Next.js production build, all routes dynamic (ƒ) |
| 10 | `pnpm secrets:scan` | 0 | 158 tracked files, 18 client bundle files, no findings |
| 11 | `pnpm test:e2e` | 0 | **11 / 11 passed**: desktop-chromium 7, mobile-android (Pixel 7) 2, mobile-iphone-size (iPhone 13 viewport in Chromium) 2 |
| 12 | `pnpm audit` | 1 | 1 moderate: esbuild ≤0.24.2 via `drizzle-kit > @esbuild-kit/*` (dev tooling only; GHSA-67mh-4wv8-2f99). Documented in SECURITY.md |

## What the suites cover

### Unit (`tests/unit`)
- `money.test.ts` — minor-unit parsing (incl. Arabic digits), over-precision rejection, 3-decimal and
  0-decimal currencies, HALF_EVEN/HALF_UP/TRUNCATE, allocation sums exactly (fast-check property tests),
  currency mismatch errors, AR/EN formatting.
- `exchange.test.ts` — exact FX conversion and inverse, rounding, invalid rates.
- `ledger-balance.test.ts` — balanced/unbalanced/single-line/zero-amount journals.
- `permissions.test.ts` — role defaults, allow/deny grants (deny wins).
- `validation.test.ts` — workspace/business/preferences schemas (TRN format, timezone, currency, strict).
- `currencies.test.ts` — ISO minor units.

### Integration (`tests/integration`, real database)
- **Auth (8):** unverified user gets no session; single-use verification; scrypt hash stored, never the
  password; profile defaults AED / Asia/Dubai / Arabic + audit event; wrong/weak password errors; sign-out
  invalidates the session; forged cookie rejected; reset token single-use.
- **Isolation (23):** every protected endpoint returns 401 anonymously; user B sees only B's workspaces;
  B reading A's personal and business workspace by direct ID → 404 with no data; B PATCHing A's business → 404
  and A unchanged; invalid body still 404 (authz before validation); guessed and malformed UUIDs → same 404;
  combined view never includes A's workspaces; business profiles independent, optimistic lock; audit
  before/after readable only by members; one personal workspace per user; CSRF Origin check; strict body
  validation; no-store; shared membership: viewer gets 403 on write, revoked membership excluded immediately;
  all-businesses scope excludes personal.
- **Schema (22):** migrations and currencies; seeded categories; balanced entry commits atomically;
  unbalanced rejected at commit with no partial rows; single-line rejected; zero/negative rejected; posted
  lines immutable, entries undeletable, only posted→reversed; one reversal per entry; composite FKs block
  cross-tenant links (ledger accounts, categories, accounts, transactions); source required; idempotency
  unique per tenant; masked identifier last-4 only; archived account rejected; FX snapshot required, wrong
  tenant/pair rejected, non-positive rate rejected; audit UPDATE/DELETE/TRUNCATE rejected; last owner
  protected; business tenant cannot become a personal workspace; random UUIDs resolve to nothing.

### End-to-end (`e2e/`, production build on port 3100)
1. Protected routes redirect anonymous visitors to sign-in.
2. Unverified account cannot sign in; verification link activates it.
3. Wrong password shows a clear error.
4. Full journey: register → verify → personal onboarding → create business → switcher → mode tabs →
   combined view → language switch (RTL↔LTR) → dark theme persists → sign out.
5. User B cannot see or change user A's workspace via UI, direct API or guessed IDs.
6. Anonymous API requests → 401.
7. English sign-in renders LTR.
8–11. Mobile (Android and iPhone-size): bottom nav, drawer, mode tabs, no horizontal scroll; forms usable at
   360 px and by keyboard.

Screenshots produced by the E2E run: `docs/screenshots/` (9 desktop, 5 Android, 5 iPhone-size).

## Not run / blocked
| Item | Status | Reason |
|---|---|---|
| Real Safari/WebKit | BLOCKED | WebKit browser not installable in this environment; iPhone size emulated in Chromium |
| Real email delivery | BLOCKED | No provider approved (D09); dev outbox used |
| TLS, backups/restore drill | BLOCKED | No hosting selected (D09) |
| Load/performance, penetration test, full accessibility audit (axe/screen reader) | NOT RUN | Checkpoint D scope |
| Coverage percentage | NOT MEASURED | `@vitest/coverage-v8` installed; threshold to be agreed for D |

## Addendum — Phase 1 entry + Phase 5 voice / chat / WhatsApp / reminders (2026-12-05)

Run on branch `claude/project-thread-yp4t6p`, local PostgreSQL 16, synthetic data only.

| Check | Result |
|---|---|
| `pnpm lint` | pass (0 warnings) |
| `pnpm typecheck` | pass |
| `pnpm test` (unit + integration) | **167 / 167 passed** (14 files) |
| `pnpm build` | pass |
| `pnpm test:e2e` (desktop + Pixel 7 + iPhone-size) | **20 / 20 passed** |
| `pnpm secrets:scan` | no findings |

New suites: `tests/unit/capture-parse.test.ts`, `tests/integration/capture.test.ts`,
`tests/integration/channels.test.ts`, `e2e/phase5.spec.ts`, `e2e/p5.mobile.spec.ts`. One Phase 1A E2E
assertion changed: the Transactions link used to show the "Checkpoint B" placeholder and now opens the
capture screen. `schema.test.ts` now expects 7 migrations.

Not covered by automated tests (see docs/PHASE5_VOICE_WHATSAPP_REMINDERS.md §8): real microphone audio
(browser speech is scripted in E2E), the spoken reply, any live WhatsApp or telephony provider.

## Addendum — Phase 1 operations, Phase 3 commitments, Phase 4 members (2026-12-05, evening)

| Check | Result |
|---|---|
| `pnpm lint` | pass (0 warnings) |
| `pnpm typecheck` | pass |
| `pnpm test` (unit + integration) | **213 / 213 passed** (17 files) |
| `pnpm build` | pass |
| `pnpm test:e2e` (desktop + Pixel 7 + iPhone-size) | **26 / 26 passed** |
| `pnpm secrets:scan` | no findings |

New suites: `tests/integration/ledger-ops.test.ts`, `tests/integration/members.test.ts`,
`tests/unit/commitment-schedule.test.ts`, `e2e/phase134.spec.ts`. `schema.test.ts` now expects 8 migrations.
Changed behaviour: posting a draft needs `transactions:post` (was `transactions:write`); account balances are
hidden without `reports:read`. Details and the not-done list: docs/PHASE1_3_4_OPERATIONS_COMMITMENTS_MEMBERS.md.
