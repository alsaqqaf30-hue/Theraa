# Phase 3, first feature: monthly budget per category

Registry IDs: **M12-F01** (expense targets, monthly, per category and workspace) and the
used / remaining / over part of **M12-F08** (progress). Local development only, synthetic data only,
not merged, not deployed.

## What it does
- Page `/app/w/{workspaceId}/budgets` (nav item "الميزانية / Budget", also in the mobile bottom bar).
- Create a budget: expense category of **this** workspace, month (`YYYY-MM`), amount as a decimal string
  in the workspace base currency (Arabic digits and `٫` accepted; more decimals than the currency allows
  are rejected, not rounded).
- Edit amount, month or category of an existing budget (optimistic locking: stale version → 409).
- One budget per category per month (duplicate → 409 with a clear message).
- Mobile card: budget, actual spend, remaining. Over the limit the card shows **"over budget by X"** in
  red, never 0. Progress bar with % used. Arabic (RTL) and English (LTR).
- Audit events `budget.created` / `budget.updated`.

## How actual spend is computed (`src/server/services/budgets.ts`)
Journal lines that:
- belong to the selected workspace (tenant) only;
- sit on an **expense** ledger account and carry the budget's category **or one of its subcategories**;
- belong to a finalized entry with status `posted` that is not itself a reversal (reversed pairs net out);
- are linked to a transaction with status `posted` or `reconciled` (reconciled = posted and matched to a
  statement) and kind other than `transfer`;
- have an entry date inside the month.

Drafts, pending, void and transfers are excluded. Amounts are the stored `functional_amount_minor`
(base-currency amount fixed at posting with its historical FX snapshot). **No exchange rate is fetched.**
Refunds credited to the category reduce spend.

## Data
Table `category_budgets` (migration `0005_category_budgets`): `tenant_id`, `category_id` (composite FK,
same tenant), `month` (first day, CHECK), `amount_minor` BIGINT > 0, `currency`, `version`. A trigger
rejects a currency other than the workspace base currency and non-expense categories.
New permissions `budgets:read` (all read roles) and `budgets:write` (owner, admin, accountant).

API: `GET /api/v1/workspaces/{id}/budgets?month=YYYY-MM`, `POST …/budgets`, `PATCH …/budgets/{budgetId}`.

## Run locally
```bash
pnpm install --frozen-lockfile
pnpm db:migrate
SEED_DEMO_PASSWORD='choose-a-local-password' pnpm db:seed
pnpm db:seed:budget-demo   # synthetic: category "البيت", posted 180 + 320, a draft 999, business 700
pnpm dev                   # http://localhost:3000  → sign in as demo.owner@example.test
```
Open الميزانية, add a 3,000 budget for البيت in the current month → spent 500.00, remaining 2,500.00.

## Evidence
- `tests/unit/budget-status.test.ts` (6): 3,000 / 500 / 2,500; registry 125 vs 100 → 125%, 25 over; exact.
- `tests/integration/budgets.test.ts` (12): 180 + 320 = 500 and 2,500 remaining; draft, pending, void,
  transfer, other month, other workspace and reversed entry do not change it; reconciled counts;
  subcategory roll-up; USD line counted at its stored AED amount; refund; edit to 400 → over by 130;
  persistence; duplicates; validation; tenant isolation (404); DB trigger checks.
- Manual walkthrough in a real browser (Pixel 7 viewport, dev server): create, reload, edit to 400
  (over by 100.00), edit back, duplicate message, invalid amount message, English LTR, business workspace
  unaffected, no horizontal scroll. Screenshots `docs/screenshots/budget-0*.png`.

## Not done (deliberately out of scope)
Shared budgets, alerts, rollover between months, income targets, annual / weekly periods, budget delete,
budget-vs-actual reports, combined-view budgets. Budgets are not shown on the overview dashboard.
There is still **no transaction entry UI** (Checkpoint B is not authorised), so actual spend can only come
from the synthetic seed / tests until posting services exist. No Playwright E2E spec was added for this
page; it was verified by the scripted manual walkthrough above.
