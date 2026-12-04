# THARAA | ثراء

**وعي اليوم، ثراء الغد — Manage Today. Prosper Tomorrow.** *(provisional slogan)*

Arabic-first personal and business financial management platform (web/PWA, mobile-first).

> **Status: Phase 1, Checkpoint A (Architecture & Foundation).** Local development only, synthetic data
> only, not production-ready, not deployed. There is no transaction entry, balance or report yet: those are
> Checkpoints B and C. See [`docs/HANDOVER_PHASE_1A.md`](docs/HANDOVER_PHASE_1A.md).

## What exists today
- Email + password registration with email verification, sign-in/out, password reset (Better Auth; emails go
  to a **local dev outbox**, no email provider is configured).
- Personal workspace onboarding, any number of business workspaces (legal entities), workspace switcher,
  read-only Combined view shell (no totals yet, stated honestly).
- Server-side workspace authorization and tenant isolation, audit log, versioned JSON API (`/api/v1`).
- Database schema and migrations for the financial core (double-entry journal, accounts, categories, FX
  snapshots, sources) with integrity triggers; exact-money primitives (BigInt minor units).
- Arabic (RTL, default) and English (LTR), light/dark theme, mobile navigation, PWA manifest.

## Requirements
- Node.js 22 LTS, pnpm 10 (`corepack enable`)
- PostgreSQL 16 running locally

## Setup
```bash
pnpm install --frozen-lockfile

# Local database role and databases (synthetic data only)
sudo -u postgres psql -c "CREATE ROLE tharaa LOGIN PASSWORD 'tharaa_local_dev' CREATEDB;"
sudo -u postgres createdb -O tharaa tharaa_dev

cp .env.example .env
# edit .env: DATABASE_URL=postgres://tharaa:tharaa_local_dev@localhost:5432/tharaa_dev
#            BETTER_AUTH_SECRET=$(openssl rand -base64 48)

pnpm db:migrate
SEED_DEMO_PASSWORD='choose-a-local-password' pnpm db:seed   # optional synthetic demo users
pnpm dev                                                    # http://localhost:3000
```

Seeded users: `demo.owner@example.test` (personal + "Synthetic Demo Trading LLC") and
`demo.other@example.test`. When you register a new user, open the newest JSON file in `.dev-outbox/` and
visit the verification link.

## Commands
| Command | Purpose |
|---|---|
| `pnpm lint` | ESLint, zero warnings allowed |
| `pnpm typecheck` | `tsc --noEmit` (strict) |
| `pnpm test:unit` | Money, FX, ledger balance, permissions, validation |
| `pnpm test:integration` | Real PostgreSQL (`tharaa_test`, dropped and recreated each run): auth, isolation, schema triggers |
| `pnpm build` | Production build |
| `pnpm test:e2e` | Playwright against `pnpm start` on port 3100 with `tharaa_test_e2e` (run `pnpm build` first) |
| `pnpm secrets:scan` | Secret patterns in tracked files and server secrets in the client bundle |
| `pnpm db:generate` | Generate a migration after editing `src/server/db/schema` |

Test databases default to `postgres://tharaa:tharaa_local_dev@localhost:5432/tharaa_test` and
`…/tharaa_test_e2e`; override with `TEST_DATABASE_URL` / `E2E_DATABASE_URL`. The role needs `CREATEDB`.

## Documentation
- [Architecture](docs/ARCHITECTURE.md) · [Database schema and ERD](docs/DATABASE_SCHEMA.md)
- [Financial rules](docs/FINANCIAL_RULES.md) · [Security](docs/SECURITY.md) · [API](docs/API.md)
- [Phase 1 feature matrix (90 IDs)](docs/PHASE1_FEATURE_MATRIX.md)
- [Development log](docs/DEVELOPMENT_LOG.md) · [Testing report](docs/TESTING_REPORT.md)
- [Checkpoint A handover](docs/HANDOVER_PHASE_1A.md) · Screenshots in `docs/screenshots/`

Brand name, colours and slogan are provisional and configured in `src/config/brand.ts`.
