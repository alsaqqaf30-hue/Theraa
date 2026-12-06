# THARAA — Phase 1 operations, Phase 3 commitments, Phase 4 members (local build)

Branch `claude/project-thread-yp4t6p` (draft PR #3, not merged, not deployed). Synthetic data only.
Status words: **BUILT + TESTED** (automated test evidence named), **PARTIAL** (what is missing is named),
**NOT BUILT**.

## 1. Phase 1 money operations (M06)

| ID | Feature | Status | How it works | Evidence |
|---|---|---|---|---|
| M06-F04 | Transfer | BUILT + TESTED | DR destination / CR source in one balanced entry, kind `transfer`, excluded from income, expense and budgets. Optional fee is a **separate expense** (so it is counted). Cross-currency: one side must be the base currency; user enters the amount received and the rate; the rounding gap goes to FX gain/loss explicitly. Repeat submission (same `eventKey`) returns the same transfer. | `ledger-ops.test.ts` (5 tests), `e2e/phase134` transfer |
| M06-F05 | Split | BUILT + TESTED | One draft, up to 20 lines; lines must add up exactly (server re-checks). Posts once, one journal line per category. UI shows "left to allocate". | 60/40 = 100 test, mismatch test, E2E split |
| M06-F06 | Refund | BUILT + TESTED (expenses) | Linked to the original (`reverses_transaction_id`), DR original account / CR original category at the **original FX snapshot**. Total refunds can never exceed the purchase. Original cannot be voided while a refund is live. | 100 − 30 → 70 test, over-refund test, E2E refund |
| M06-F07 | Edit posted | BUILT + TESTED (expense/income) | Reverses the live entry on its own date and posts a corrected entry on the same transaction; audit keeps before/after and the reason; optimistic version check. Needs `transactions:post` + `transactions:void`. | category-change totals test, period-move test, stale-version 409, E2E edit |
| M06-F08 | Void | BUILT + TESTED (from earlier) · restore NOT BUILT | — | `capture.test.ts` |
| M06-F09 | Search | BUILT + TESTED | Description, notes, tags, category name, account name (case-insensitive). | unique-merchant test, tag/notes search test |
| M06-F10 | Filters | BUILT + TESTED | Date, account, category (incl. subcategories), type, status, min/max amount, **tag** (added 2026-12-06). Amount compares in each transaction's own currency. Workspace = the open workspace. | intersection test, tag filter test, E2E chip → filter |
| M06-F14 | Tags and notes | BUILT + TESTED (2026-12-06) | «وسوم وملاحظات» on each transaction: up to 10 tags (trimmed, `#` dropped, lower-cased, de-duplicated) + a note. Labels only: the journal and every total stay the same, a transaction tagged travel and client stays one transaction. Tag chips link to the tag filter. Needs `transactions:write`; audited (`transaction.meta_updated`). Table `transaction_tags` (migration 0011). | `tags-duplicates.test.ts` (4), E2E tags |
| M06-F16 | Bulk classification | BUILT + TESTED (2026-12-06) | Tick rows → «تعديل جماعي»: add/remove tags and/or change category for the ticked rows only. Category change = the normal edit per row (reversal + corrected entry, needs post+void); transfers, refunds, splits and wrong-kind categories are skipped and reported, never forced. One batch audit event (`transaction.bulk_updated`) lists every row and outcome. No "project" dimension exists yet. | `bulk-retry.test.ts` (3), E2E bulk |
| M06-F17 | Duplicate review | BUILT + TESTED (2026-12-06) | Transactions page shows «عمليات قد تكون مكررة» when 2+ posted expense/income entries in the last 90 days share kind, account, date, amount and currency. «كلها صحيحة، الإبقاء عليها» records the pairs in `duplicate_exceptions` (no ledger change, audited); a new equal entry reopens the group; a real duplicate is removed with the normal Void. No reference field exists yet, so reference is not part of the match. | `tags-duplicates.test.ts` (4) |
| M06-F11 | Sort + paging | BUILT + TESTED | Date, amount, description (stand-in for merchant), always tie-broken by created_at + id. | no-skip/no-repeat paging test, E2E paging |

## 2. Phase 3 commitments (M14)

Planned occurrences are **computed**, never stored as money. Only a resolution is stored (drafted / paid /
skipped, one per commitment per date). Actual reports read the ledger only, so a paid rent appears once.

| ID | Status | Notes |
|---|---|---|
| M14-F01/F02 recurring expense/income | BUILT + TESTED | once / weekly / monthly / yearly with interval 1–24, start/end. **No daily or custom pattern.** |
| M14-F03 subscription inventory | BUILT + TESTED (2026-12-06) | List with amount, interval, account, next due, status, annualised cost, trial end and cancel-by date |
| M14-F05 trial / renewal alerts | BUILT + TESTED (2026-12-06) | Optional «نهاية الفترة التجريبية» and «آخر موعد للإلغاء» per expense commitment (set at creation or later). With «تذكير قبل موعد الالتزامات» on, one reminder per date at least one day ahead (push or WhatsApp); cancelled subscriptions are silent. Chips on the commitments list. `commitments-m14.test.ts` |
| M14-F06 pause / cancel | BUILT + TESTED | Cancelled produces no planned payment; history kept; cancelled cannot be resumed |
| M14-F07 exceptions | BUILT + TESTED (2026-12-06) | Skip one occurrence, or «تغيير الموعد» to move ONE occurrence (within a year); later dates are unchanged, all actions keep the original key, moving back removes the exception, paid/skipped cannot be moved. Bill reminders follow the new date. Table `commitment_reschedules` (migration 0012). "Edit all future occurrences" = cancel and create a new commitment (no in-place edit yet). |
| M14-F08 month-end rule | BUILT + TESTED | Day 31 → last day of February, or skip (unit tests) |
| M14-F09 matching and posting | BUILT + TESTED | "Prepare payment" makes a normal draft (still needs explicit posting); posting marks the occurrence paid. "Match" links an existing posted transaction; one transaction can match only once. **Auto-post not built (deliberately).** |
| M14-F10 analytics | PARTIAL | Annualised cost per currency (50 monthly + 120 yearly = 720 tested); no upcoming increases or recurring share |
| M14-F04 detection, M14-F05 trial alerts | NOT BUILT | |

## 2b. Financial calendar (M13, added 2026-12-06)

Page «التقويم» (`/app/w/<id>/calendar`, API `GET /api/v1/workspaces/<id>/calendar?month=|day=`). Day totals use the
**report rule** (posted/reconciled, live entries, functional amounts, no transfers, drafts never count), so a day
reconciles with its drill-down list and with Reports. Planned commitments and trial/cancel dates are events, never money.

| ID | Status | Notes |
|---|---|---|
| M13-F01 monthly calendar | BUILT + TESTED | Month grid (Monday first), spent/income per day, a dot for days with due dates; two expenses on a day show their sum |
| M13-F02 week / day | BUILT + TESTED | Week view (7 local dates, Monday–Sunday) with events listed; day = drill-down below |
| M13-F03 day drill-down | BUILT + TESTED | Click a day: its posted entries (sum = day total) and its due items, link to commitments |
| M13-F04 due-date calendar | PARTIAL | Bills/subscriptions/expected income with planned/overdue/drafted/paid/skipped; paid updates on match/post. **Loan instalments and card dues not shown (no loans/cards modules yet).** |
| M13-F05 filters | BUILT + TESTED | Workspace = the open one (business never shows personal), account, show (all / transactions / due dates), due status (unpaid / paid) |
| M13-F06 create / reschedule | PARTIAL | Move one occurrence (M14-F07) from the commitments page; **reminder-only calendar events not built** |
| M13-F07 reminder scheduling | PARTIAL | Lead time (0–7 days), workspace timezone, channel (push/WhatsApp); **quiet hours not built** |
| M13-F08 ICS export | NOT BUILT | |

Tests: `tests/integration/calendar.test.ts` (6), E2E calendar in `e2e/agent.spec.ts`.

## 2c. Savings and goals (M18, added 2026-12-06)

Page «الأهداف» (`/app/w/<id>/goals`; API under `/api/v1/workspaces/<id>/goals`). A goal is an **earmark**: allocations
never post to the ledger, so saving is never spending. "Real transfer from" posts a normal transfer to the linked
savings account (kind `transfer`, excluded from spending). Tables `goals`, `goal_allocations` (migration 0014).

| ID | Status | Notes |
|---|---|---|
| M18-F01 create goals | BUILT + TESTED | Target, due date, currency (workspace base in the UI), priority, optional linked savings account |
| M18-F02 emergency fund | BUILT + TESTED | Months × essential monthly spending (3 × 5000 = 15000); «متوسط آخر ٣ أشهر» fills the average of the last 3 full months |
| M18-F03 contributions | BUILT + TESTED | Set aside only, or with a real transfer; 500 to savings raises progress, spending unchanged |
| M18-F04 withdrawals | BUILT + TESTED | 200 out of 500 leaves 300; cannot take out more than set aside |
| M18-F05 progress | BUILT + TESTED | 4000 of 10000 = 40%, 6000 remaining; progress bar |
| M18-F06 calculator | BUILT + TESTED | Monthly and weekly amount needed by the date, no assumed return (6000 over 6 months = 1000) |
| M18-F07 multiple goals per account | BUILT + TESTED | Warning when goals linked to one account claim more than its balance (warn, not block) |
| M18-F08 priority / auto-funding | BUILT + TESTED | «توزيع مبلغ على الأهداف»: suggestion by priority then nearest date; nothing saved until «اعتماد» |
| M18-F09 milestones / completion | PARTIAL | Crossing 100% completes the goal and notifies **once** (also after dipping below and crossing again); archive. **Configurable milestones (e.g. 50%) not built.** |
| M18-F10 scenario | BUILT + TESTED | «ماذا لو؟»: monthly amount → projected date; API also compares new amount/date; live goal unchanged |
| M18-F11 جمعية, M18-F12 challenges | NOT BUILT | |

Tests: `tests/integration/goals.test.ts` (10), E2E goals in `e2e/agent.spec.ts`.

## 3. Phase 4 members and permissions (M24)

| ID | Status | Notes |
|---|---|---|
| M24-F01 invitation | BUILT + TESTED | Business workspaces only (personal refuses, 403). 32-byte token, only SHA-256 stored, 7-day expiry, single use, bound to the invited email, grants exactly one workspace. Email goes to the **dev outbox** only (no provider, D09). |
| M24-F02 owner / last owner | BUILT + TESTED | Owner cannot be removed or demoted through member management; DB trigger keeps one owner |
| M24-F03..F06 roles | BUILT + TESTED | admin (all but members/archive), accountant (entries, post, void, reports, export, audit), manager (approve + read), staff contributor (drafts only: no balances, reports, transaction list, posting), viewer (read only; writes 403) |
| M24-F08 granular permissions | PARTIAL | Per-member allow/deny exceptions on top of the role, enforced by every API route. Owner-only permissions cannot be granted. **No per-account or per-category scoping.** |
| M24-F09 approval | BUILT + TESTED | Staff drafts stay unposted until someone with `transactions:post` approves. **No amount thresholds or selected-category rules.** |
| M24-F10 activity | BUILT + TESTED | Who created / approved / edited / voided, with time, on the Members page (audit:read) |
| M24-F11 revoke | BUILT + TESTED (revoke) · ownership transfer NOT BUILT | A removed member gets 404 on the next request with the same session |
| M24-F07 family workspace, M24-F12 shared-budget concurrency | NOT BUILT | |

## 4. Not done, by name

- Phase 1: void **restore**; editing transfers/refunds (void and re-enter instead); refunds of income; transfer between two non-base currencies; merchant directory (M06-F13); attachments (M06-F15).
- Phase 2: Excel import and statement OCR (unchanged: not built).
- Phase 3: daily/custom recurrence; reschedule one occurrence; recurring detection; trial/renewal alerts; auto-post; recurring analytics beyond annualised cost; commitments are not shown inside the budget screen.
- Phase 4: ownership transfer with re-authentication; family shared workspace; per-account/category permission scoping; approval thresholds; real invitation email (needs D09); after signing in, the invite link must be opened again (no automatic return).
- Phase 5 open decisions are unchanged (Meta WhatsApp account and paid sending, speech-to-text provider for WhatsApp voice notes, telephony provider).

## 5. Tests in this round

`tests/integration/ledger-ops.test.ts` (23), `tests/integration/members.test.ts` (18),
`tests/unit/commitment-schedule.test.ts` (5), `e2e/phase134.spec.ts` (6). Screenshots `docs/screenshots/p1-*`, `p3-*`, `p4-*`.
