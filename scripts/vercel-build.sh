#!/usr/bin/env bash
# Build command for the hosted TEST deployment (Vercel). Demo data only.
#   1. apply migrations to DATABASE_URL
#   2. if SEED_DEMO_PASSWORD is set and ALLOW_DEMO_SEED=true, (re)seed synthetic demo users and data (idempotent)
#   3. next build (NEXT_PUBLIC_BASE_PATH, e.g. /thraa, is baked in here)
set -euo pipefail
pnpm db:migrate
if [[ "${ALLOW_DEMO_SEED:-}" == "true" && -n "${SEED_DEMO_PASSWORD:-}" ]]; then
  pnpm db:seed
  pnpm db:seed:budget-demo
fi
pnpm build
