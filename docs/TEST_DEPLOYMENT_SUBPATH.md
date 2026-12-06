# Test deployment under a sub-path (https://www.alhejreslaundry.ae/thraa)

Status: prepared and verified locally on 2026-12-05; NOT deployed yet.
Scope: a password-protected TEST copy with synthetic demo data only. Email,
WhatsApp sending and calls stay off. Not production.

## What the code supports

| Setting | Where | Value for the test |
|---|---|---|
| `NEXT_PUBLIC_BASE_PATH` | Vercel env (build time) | `/thraa` |
| `APP_ENV` | Vercel env | `production` |
| `BETTER_AUTH_URL` | Vercel env | the public origin only: `https://www.alhejreslaundry.ae` |
| `BETTER_AUTH_SECRET` | Vercel env | random, 32+ chars (`openssl rand -base64 48`) |
| `DATABASE_URL` | Vercel env (from Neon) | Neon pooled connection string |
| `EXTRA_TRUSTED_ORIGINS` | Vercel env | `https://alhejreslaundry.ae` (the other hostname) |
| `MAIL_TRANSPORT` | Vercel env | `disabled` |
| `WHATSAPP_MODE` / `CALLS_ENABLED` | Vercel env | `simulation` / `false` |
| `SITE_PASSWORD` | Vercel env | password testers type in the browser prompt (any username) |
| `ALLOW_DEMO_SEED` | Vercel env | `true` (demo-only database) |
| `SEED_DEMO_PASSWORD` | Vercel env | password of `demo.owner@example.test` and `demo.other@example.test` |

`vercel.json` makes Vercel run `scripts/vercel-build.sh`: migrations, the
idempotent synthetic demo seed (only when `ALLOW_DEMO_SEED=true` and
`SEED_DEMO_PASSWORD` is set), then `next build`.

Code changes for sub-path support: Next `basePath`; Better Auth `basePath`
`${BASE_PATH}/api/auth` (the auth route re-adds the base path, because Next
route handlers see URLs without it); auth client and `/api/v1` client prefix
the base path; manifest start_url/scope/icons; invite links; proxy keeps the
base path on the login redirect and enforces `SITE_PASSWORD` (HTTP Basic) on
every route except the signed WhatsApp webhook.

## Putting it under the laundry domain

The app runs on its own Vercel project (e.g. `tharaa-test.vercel.app`, which
serves `/thraa/...`). The laundry site must forward `/thraa` and `/thraa/*`
there without changing the URL. How depends on where the laundry site is hosted:

- The laundry site (repo al-hejres-laundry) is on Vercel. Its `next.config.ts`
  has env-gated `beforeFiles` rewrites (multi-zone): set `THARAA_TEST_ORIGIN`
  (e.g. `https://tharaa-test.vercel.app`) in the laundry Vercel project and
  redeploy. `beforeFiles` is needed because its `[locale]` route would catch
  `/thraa`. Matching is case-insensitive, so `/Thraa` works too.
- Domain DNS on Cloudflare (proxied): a Worker on route `alhejras.com/thraa*`
  that `fetch`es the same path on `<tharaa-project>.vercel.app`.
- Website builders (Wix, Squarespace, Shopify, Salla, Zid, ...) cannot proxy a
  path. Use a subdomain instead (`thraa.alhejras.com` -> CNAME to Vercel) and
  build with `NEXT_PUBLIC_BASE_PATH` empty, or keep `/thraa` and accept the URL
  `thraa.alhejras.com/thraa`.

Paths are case-sensitive: the app answers on `/thraa`. A redirect from
`/Thraa` can be added in the laundry site's rewrites if wanted.

## Verified locally (2026-12-05)

Built with `NEXT_PUBLIC_BASE_PATH=/thraa SITE_PASSWORD=... ALLOW_DEMO_SEED=true`
through `scripts/vercel-build.sh` (migrate + seed + build) against a fresh
Postgres 16 database, then `next start`:

- no password -> 401; with password `/thraa/login` -> 200
- `/thraa/app` without session -> 307 to `/thraa/login?next=%2Fapp`
- sign in as demo.owner in Chromium -> `/thraa/app/w/<id>`; budgets page loads
- `/thraa/api/auth/get-session`, `/thraa/api/v1/me` 200; sign-out 200
- POST to `/thraa/api/v1/...` from the page passes the origin (CSRF) check
- manifest start_url `/thraa/app`, scope `/thraa/`
- lint, typecheck and all 213 unit/integration tests pass without base path

- Through the laundry site locally (laundry `next dev` on :3000 with
  `THARAA_TEST_ORIGIN=http://localhost:3001`, THARAA on :3001,
  `BETTER_AUTH_URL=http://localhost:3000`): `/thraa/login` 401 without password,
  `/Thraa` served, sign-in -> `/thraa/app/w/<id>`, API POST passes origin
  check, sign-out 200; laundry `/ar` still 200.

Not verified: the real Vercel/Neon deployment (needs the founder's accounts).
- `EXTRA_TRUSTED_ORIGINS`: sign-in through an origin listed there works; the
  same origin without it is refused with INVALID_ORIGIN (403).
