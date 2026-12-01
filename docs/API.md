# THARAA API v1 (Checkpoint A)

Base path `/api/v1`. JSON only. Every response carries `x-api-version: v1`, `x-request-id` and
`Cache-Control: no-store`.

- Success: `{ "data": … }`
- Error: `{ "error": { "code": "…", "message": "…" } }`

| Status | Code | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Malformed JSON, or body/query fails zod validation (unknown fields rejected) |
| 401 | `UNAUTHENTICATED` | No valid session |
| 403 | `EMAIL_NOT_VERIFIED`, `FORBIDDEN`, `CSRF_REJECTED` | Unverified user, missing permission, cross-origin state change |
| 404 | `NOT_FOUND` | Workspace does not exist **or** caller is not a member (indistinguishable by design) |
| 409 | `CONFLICT` | e.g. second personal workspace, stale `version` |
| 413 / 415 | `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` | Body > 64 KB, non-JSON body |

Authentication today is the Better Auth session cookie (`tharaa.session_token`), obtained via
`/api/auth/*` (sign-up/email, sign-in/email, sign-out, verify-email, request-password-reset,
reset-password). Mutating requests must send `Origin` equal to the app URL. Bearer tokens for native apps
are planned (Phase 6).

## Endpoints

| Method & path | Permission | Description |
|---|---|---|
| `GET /health` | public | Liveness + DB reachability |
| `GET /me` | session | Current user and profile |
| `PATCH /me/preferences` | session | `locale` (ar/en), `theme` (system/light/dark), `timezone`, `defaultCurrency`, `weekStartsOn` |
| `GET /workspaces` | session | Workspaces where the caller has an active membership, with role |
| `POST /workspaces/personal` | session | Create the caller's single personal workspace (`displayName`, `baseCurrency`, `timezone`, `fiscalYearStartMonth`) |
| `POST /workspaces/businesses` | session | Create a business entity workspace (legal name, trade name, licence, TRN, country, contacts, industry, currency, timezone, fiscal month) |
| `GET /workspaces/:id` | `workspace:read` | Workspace detail incl. business profile and `version` |
| `PATCH /workspaces/:id` | `workspace:update` | Update; requires current `version` (optimistic lock); audited with before/after |
| `GET /workspaces/:id/categories` | `categories:read` | Seeded category tree |
| `GET /workspaces/:id/ledger-accounts` | `accounts:read` | Seeded chart of accounts |
| `GET /workspaces/:id/audit-events` | `audit:read` | Recent audit events for the workspace |
| `GET /combined?scope=all\|businesses` | `reports:read` per workspace | Workspaces included in the combined view; `figures: null`, `status: "not_implemented"` until Checkpoint C |

Authorization for `:id` routes is resolved **before** the body is read, so a non-member gets 404 even with
an invalid body.

No transaction, account-register or report endpoints exist yet (Checkpoints B/C).
