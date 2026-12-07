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
| M18-F09 milestones / completion | BUILT + TESTED | Up to 5 milestones per goal (e.g. 25, 50, 75%), each notified once; crossing 100% completes the goal and notifies once (also after dipping below and crossing again); archive |
| M18-F10 scenario | BUILT + TESTED | «ماذا لو؟»: monthly amount → projected date; API also compares new amount/date; live goal unchanged |
| M18-F11 جمعية | BUILT + TESTED | Members × monthly amount, your turn, expected receipt and remaining payments. Each payment moves cash into a claim account (not an expense); your payout comes out of it (not income); after your turn the balance is negative (what you still owe); 0 at the end. Each round and the payout are recorded once (409 again) |
| M18-F12 challenges | BUILT + TESTED | Weekly or monthly target on a goal; streak and best streak from real contributions; a missed period only breaks the streak, nothing is posted |

Quiet hours (M13-F07, BUILT + TESTED): in «التذكيرات» settings, a from/to range in workspace time (may cross midnight).
Scheduled reminders are held during quiet hours and sent on the chosen channel at the first run after they end;
one-off event notices (goal milestones) that happen during quiet hours are logged as skipped, not sent.

Tests: `tests/integration/goals.test.ts` (10), `tests/integration/goals-extra.test.ts` (10), E2E goals in `e2e/agent.spec.ts`
(migration 0018: quiet hours, milestones, `goal_challenges`, `savings_groups`, `savings_group_events`).

## 2d. Debts and loans (M15, added 2026-12-06)

Page «القروض» (`/app/w/<id>/loans`; API under `/api/v1/workspaces/<id>/loans`, `.../loans/<loanId>` POST
`{action: pay|writeoff|reminders}`, `.../loans/payoff`, `.../loans/metrics`). Each loan gets its **own ledger
account** (liability under 2200 for money borrowed, receivable asset 17xx for money lent), so the outstanding
principal is the ledger balance. Tables `loans`, `loan_payments` (migration 0015). Viewing needs `reports:read`;
creating needs `accounts:write` + `transactions:post`; payments need `transactions:post`.

| ID | Status | Notes |
|---|---|---|
| M15-F01 borrowed register | BUILT + TESTED | Borrowing 5000: cash +5000, liability +5000, income unchanged (`loan_disbursement`). "Existing loan" posts against opening balance equity, no cash |
| M15-F02 lent register | BUILT + TESTED | Lending 500: receivable +500, cash −500, expense unchanged |
| M15-F03 schedule | BUILT + TESTED | From terms (equal monthly payments; interest-free splits evenly): 1200/12 at 0% = 12 × 100. Manual custom schedules NOT built |
| M15-F04 principal / interest | BUILT + TESTED | 110 = 100 principal + 10 interest: liability −100, expense +10 under «فوائد القروض» (lent: interest is income) |
| M15-F05 partial / early | BUILT + TESTED | Extra 200 lowers principal by 200; unpaid installments re-forecast, posted payments unchanged |
| M15-F06 payoff strategies | BUILT + TESTED | Snowball vs highest-rate-first from the same starting balances, with dates, projected interest and stated assumptions; budget below the minimums is refused |
| M15-F07 reminders | BUILT + TESTED | Uses «تذكير الدفعات» preference (days before); unpaid installments only, once each; a paid installment is never reminded |
| M15-F08 status / aging | BUILT + TESTED | Active / settled / written off; past-due unpaid = overdue; flags >30 and >90 days, labelled informational, not legal |
| M15-F09 history | BUILT + TESTED | Start, installments, extra payments, write-offs with running balance; the last balance equals the ledger outstanding. Voiding a payment (normal void) puts it back |
| M15-F10 documents | NOT BUILT | Needs file storage (open decision D09) |
| M15-F11 debt burden | BUILT + TESTED | Payments-to-income and debt-to-annual-income with formulas and scope (this workspace, posted income, last 3 full months); zero income = N/A |
| M15-F12 write-off / forgiveness | BUILT + TESTED | Lent: loss «ديون معدومة», receivable down, no cash; borrowed: forgiveness is income «ديون مُعفاة». Reason required, audited. Other corrections = void the payment and re-enter |

Limits: loans are in the workspace base currency only; changing a loan's terms after creation is not built.
Tests: `tests/integration/loans.test.ts` (11), E2E loans in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m15-01-loans-ar.png`.

## 2e. Installments and BNPL (M16, added 2026-12-06)

Page «التقسيط» (`/app/w/<id>/installments`; API `/api/v1/workspaces/<id>/installments`, `.../installments/<planId>` POST
`{action: pay|late_fee|move|settle}`, `.../installments/exposure`). Manual register (e.g. Tabby, Tamara): nothing is read
from or sent to a provider. Each plan has its own liability ledger account (23xx). Tables `bnpl_plans`,
`bnpl_installments`, `bnpl_charges` (migration 0016).

| ID | Status | Notes |
|---|---|---|
| M16-F01 plan | BUILT + TESTED | Provider, merchant, price, currency (workspace base), category; 4 equal installments by default (4 × 100 for 400) |
| M16-F02 purchase recognition | BUILT + TESTED | Expense once on the purchase date (full price, its category); unpaid part is a liability. 400 stays 400 after all installments, not 800 |
| M16-F03 payment matching | BUILT + TESTED | One payment per installment; paying it twice is refused (409); voiding the payment makes it unpaid again |
| M16-F04 custom schedule | BUILT + TESTED | Unequal amounts and provider dates, down payment; installments must add up to price − down payment; fees entered separately |
| M16-F05 timeline | BUILT + TESTED | Unpaid installments by date then provider (next 90 days on the page); each appears once in the calendar day list (calendar also shows loan installments) |
| M16-F06 late fees / changes | PARTIAL | Late fee = its own expense «رسوم تأخير», principal unchanged; move an unpaid due date (audited). **Refunds of BNPL purchases not built** |
| M16-F07 early settlement | BUILT + TESTED | Needs «تأكدت من مبلغ السداد مع الجهة»; pays the rest, closes every unpaid installment; a lower confirmed amount books the difference as «خصم سداد مبكر» income |
| M16-F08 exposure | BUILT + TESTED | Outstanding by provider and due within 30/60/90 days (plus overdue); totals equal the unpaid schedules |

Reminders: unpaid installments use the same «تذكير الدفعات» preference as bills and loans; a paid one is never reminded.
Tests: `tests/integration/bnpl.test.ts` (9), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m16-01-installments-ar.png`.

## 2f. Credit cards (M17, added 2026-12-06)

Page «البطاقات» (`/app/w/<id>/cards`; API `/api/v1/workspaces/<id>/cards` GET summary / POST new card,
`.../cards/<accountId>` POST `{action: profile|statement|pay|charge|points|cashback}`). A card is a `credit_card`
financial account (liability). Tables `card_profiles`, `card_statements`, `card_charges`, `card_rewards` (migration 0017).
Only the last four digits are stored (longer input is cut to the last four).

| ID | Status | Notes |
|---|---|---|
| M17-F01 card account | BUILT + TESTED | Issuer, masked number, currency; an opening balance is a liability against equity and does not change cash |
| M17-F02 limit / available | BUILT + TESTED | Limit 10000, owed 3000 → 7000 available, kept apart from cash |
| M17-F03 statements | BUILT + TESTED | Statement date, due date (default = statement + "days to due"), statement balance and minimum entered from the bank's statement; spending after the statement date shown separately. No automatic cycle generation |
| M17-F04 purchases | BUILT + TESTED | Normal expense on the card account: card +200, bank unchanged until repayment |
| M17-F05 repayments | BUILT + TESTED | «سدّد» = transfer bank → card; not a second expense |
| M17-F06 minimum / full | BUILT + TESTED | Paid since the statement (transfers in after the statement date) vs minimum and full balance: 100 against 150 leaves 50 |
| M17-F07 interest / fees | BUILT + TESTED | 25 interest: card +25, expense +25 under «فوائد البطاقة»; fees under «رسوم البطاقة» |
| M17-F08 utilization | BUILT + TESTED | 500 / 2000 = 25%; unknown limit = N/A and left out of the overall figure (listed) |
| M17-F09 due reminders | BUILT + TESTED | Same «تذكير الدفعات» preference; once per statement; a fully paid statement is not reminded |
| M17-F10 rewards | BUILT + TESTED | Points are a count only (no ledger, no net worth); actual cashback credited to the card as income «استرداد نقدي» or as a reduction of a chosen expense category |

Limits: interest/fees/cashback on base-currency cards only. Tests: `tests/integration/cards.test.ts` (9), E2E in
`e2e/agent.spec.ts`; screenshot `docs/screenshots/m17-01-cards-ar.png`.

## 2g. Business receivables and payables (M20, M21, added 2026-12-06)

Page «العملاء والموردون» (`/app/w/<id>/business`, business workspaces only; printable invoice at
`.../business/print/<docId>`). API under `/api/v1/workspaces/<id>/business/`: `parties` (GET ?kind, POST),
`docs` (GET ?kind=invoice|bill, POST), `docs/<docId>` (GET, POST `{action: issue|submit|approve|reject|void|credit_note|write_off|forecast}`),
`payments` (POST, one movement allocated to several documents), `reports?report=aging_receivables|aging_payables|forecast|profitability|vendors`,
`settings` (GET/PUT bill approval). Tables `parties`, `biz_docs`, `biz_doc_lines`, `biz_doc_events`, `business_settings` (migration 0019).
Accrual basis only. Control accounts created on first use: 1200 receivables, 1300 VAT recoverable, 2500 payables, 2600 VAT payable.
Every movement (issue, approval, receipt, payment, credit note, write-off) is its own posted entry, so the normal void reopens the balance.
Documents are in the workspace base currency. **Nothing is ever sent to a client or supplier.**

| ID | Status | Notes |
|---|---|---|
| M20-F01 client directory | BUILT + TESTED | Name, email, phone, tax ID, payment terms; another workspace cannot see or use them |
| M20-F02 invoices | PARTIAL | Number, dates, currency, tax %, lines; duplicate number in the workspace → 409. **Import not built**; one line per invoice in the UI (API accepts up to 50) |
| M20-F03 invoice PDF | PARTIAL | Printable HTML page (browser Print / Save as PDF) from stored totals. No server PDF, no branding settings, no sending |
| M20-F04 receivable ledger | BUILT + TESTED | Issuing an unpaid 1000 invoice: receivables +1000, income +1000, cash unchanged |
| M20-F05 partial receipts | BUILT + TESTED | 400 against 1000 leaves 600; one receipt can settle two invoices; over-receipt refused |
| M20-F06 credit notes / write-off | BUILT + TESTED | 100 credit note reduces the open balance and the income by 100 (tax share pro rata); write-off needs a reason, posts bad debt, never cash |
| M20-F07 aging | BUILT + TESTED | Current, 1-30, 31-60, 61-90, 90+; 45 days → 31-60, 65 days → 61-90 |
| M20-F08 collection reminders | PARTIAL | Internal reminders only (same «تذكير الدفعات» preference, once per due date); a paid invoice is not reminded. Reminders to clients **not built** (needs consent design + WhatsApp/email sending) |
| M20-F09 expected collection | BUILT + TESTED | Expected date + confidence per invoice; changing it moves the forecast month and posts nothing |
| M20-F10 client profitability | PARTIAL | Accrued (net of tax and credits) and collected revenue minus supplier bills attributed to the client. Accrual only; no projects |
| M21-F01 supplier directory | BUILT + TESTED | Workspace-scoped like clients |
| M21-F02 bill capture | PARTIAL | Reference, dates, tax, lines; repeated reference from the same supplier → 409 unless «حفظ رغم التكرار» is ticked (audited). **Import/OCR not built** |
| M21-F03 payable recognition | BUILT + TESTED | Approving a 1000 bill: payables +1000, expense +1000, cash unchanged |
| M21-F04 bill payments | BUILT + TESTED | 300 against 1000 leaves 700 |
| M21-F05 supplier credit | BUILT + TESTED | 100 credit reduces the payable and the expense by 100; cash unchanged |
| M21-F06 payables aging | BUILT + TESTED | Same buckets as receivables |
| M21-F07 approval | BUILT + TESTED | Optional setting; when on, a bill must be submitted and the creator/submitter cannot approve it (another member with post rights must) |
| M21-F08 upcoming obligations | BUILT + TESTED | Unpaid bills by expected/due month in the cash forecast; a settled bill drops out |
| M21-F09 vendor spend | PARTIAL | By supplier and category for a period, net of tax and credits. No projects |
| M21-F10 evidence and reminders | PARTIAL | Internal due reminders; a paid bill is not reminded. **Attachments not built** (need storage, D09) |

Tests: `tests/integration/business.test.ts` (15), E2E in `e2e/agent.spec.ts`; screenshots `docs/screenshots/m20-01-business-ar.png`,
`m20-02-invoice-print-ar.png`.

## 2h. Investments and assets (M19, added 2026-12-06)

Page «الأصول والاستثمارات» (`/app/w/<id>/assets`; API `/api/v1/workspaces/<id>/assets` GET ?asOf / POST,
`.../assets/<assetId>` GET ?asOf / POST `{action: trade|valuation}`, `.../assets/net-worth` GET ?asOf). Tables `assets`,
`asset_trades`, `asset_valuations` (migration 0020). Each asset has its own ledger account (14xx) holding its **cost basis**;
valuations are dated, kept, and never post (not income, not cash). Realized results use **average cost**. Base currency only.
A new account kind «استثمار» (investment / broker account) was added to the account form.

| ID | Status | Notes |
|---|---|---|
| M19-F01 investment accounts | BUILT + TESTED | Account kind «استثمار»; its cash and the holdings are shown apart from available cash in net worth |
| M19-F02 holdings | BUILT + TESTED | 10 units at 50 → cost 500; a separate fee of 2 is an expense «رسوم استثمار», not cost |
| M19-F03 property | BUILT + TESTED | Linked borrowed loan shows net equity (1,000,000 − 600,000 = 400,000); the loan is counted once, under liabilities |
| M19-F04 vehicles / other | BUILT + TESTED | New valuation changes the value only: no income, no cash |
| M19-F05 gold | BUILT + TESTED | grams × purity (22k or 0.916) × price per gram of pure gold; quote date shown. 10 g × 0.916 × 300 = 2748 |
| M19-F06 business stakes | BUILT + TESTED | 30% of a 1,000,000 company = 300,000, labelled «تقييم وتعرّض، وليس نقدًا متاحًا» |
| M19-F07 buys / sells | BUILT + TESTED | Sell 4 of 10 (cost 50) at 70: units 6, cost 300, realized 80, cash +280; overselling refused; selling a non-unit asset disposes of it |
| M19-F08 dividends | BUILT + TESTED | 100 dividend is income «توزيعات ودخل استثمار», never disposal proceeds |
| M19-F09 valuation history | BUILT + TESTED | One per day (same day replaces); as-of uses the latest valuation on or before the date; earlier values kept |
| M19-F10 market price feed | NOT BUILT | Needs a licensed quote provider (paid, founder decision). Manual prices only; a valuation older than 30 days is flagged «تقييم قديم»; no price is ever invented |
| M19-F11 returns | BUILT + TESTED | Bought at 100, valued 120 → 20 unrealized before fees; total return = unrealized + realized + dividends − buy fees |
| M19-F12 net worth | BUILT + TESTED | Cash, investment-account cash, investments, other assets, receivables, liabilities; reconciles to book net assets + revaluation |

Note: an asset entered as already owned with no cost shows its whole value as unrealized gain (cost 0). Tests:
`tests/integration/assets.test.ts` (11), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m19-01-assets-ar.png`.

## 2i. Reports and analytics (M22, added 2026-12-06)

The Reports page (`/app/w/<id>/reports`) gained an «تحليلات» section. API: `/api/v1/workspaces/<id>/reports/{analytics|compare|budget-variance|tags|cash-flow|net-worth-history|balance-sheet|export}`
(query `from`, `to`, `compareFrom`, `compareTo`, `month`, `a`, `b`) and `/report-views` (GET/POST, DELETE `/<viewId>`). Table `report_views` (migration 0021).
Same counting rule as the main report (posted/reconciled, finalized, no reversals, transfers excluded, base-currency amounts).
Definitions: monthly average = total ÷ months the range touches; % change N/A when the baseline ≤ 0 (absolute change still shown);
ratio N/A at zero income; daily average = total ÷ days (inclusive), weekend = Saturday + Sunday.

| ID | Status | Notes |
|---|---|---|
| M22-F01 income report | BUILT + TESTED | Totals, monthly average, share and count by category |
| M22-F02 expense report | BUILT + TESTED | Same; refunds net into their category |
| M22-F03 savings report | BUILT + TESTED | 1000 − 800 = 200 surplus; a savings transfer is not an expense; goal contributions shown apart |
| M22-F04 expense ratio | BUILT + TESTED | 800/1000 = 80%; zero income = N/A |
| M22-F05 period comparison | BUILT + TESTED | Any two ranges: totals, category totals, monthly averages, change |
| M22-F06 % change | BUILT + TESTED | 100 → 120 = +20%; 0 → 120 = N/A with +120 |
| M22-F07 budget variance | BUILT + TESTED | Target 96, actual 120 → +24, +25%, 125% (same arithmetic as 80/100) |
| M22-F08 monthly comparison | BUILT + TESTED | Every month in the range, zero months included, income/expense/savings bars |
| M22-F09 waterfall | PARTIAL | Income → each expense category → surplus as a table with running totals (data accessible); no graphical waterfall chart |
| M22-F10 category breakdown | BUILT + TESTED | Each category links to the transaction list filtered to that category and period |
| M22-F11 merchant report | BUILT + TESTED | See §2u |
| M22-F12 daily patterns | BUILT + TESTED | 800 over Mon–Sun = 114.29/day over 7 days; weekday/weekend averages with their day counts |
| M22-F13 cash flow statement | BUILT + TESTED | Opening + operating + investing + financing (+ opening balances typed in) = closing |
| M22-F14 net worth history | PARTIAL | Month-end values with stale-valuation counts (list); no line chart |
| M22-F15 job / cost-centre | BUILT + TESTED | By transaction tag; untagged row; totals reconcile. A transaction with several tags counts under its first tag |
| M22-F16 balance sheet comparison | BUILT + TESTED | Assets, liabilities, equity (incl. accumulated earnings) at two dates; change = closing − opening; balances |
| M22-F17 exports | PARTIAL | CSV with workspace, period, currency and basis lines (needs `data:export`); spreadsheet formula injection guarded. No XLSX/PDF |
| M22-F18 saved views | PARTIAL | Per-user filter presets (dates only) that reload live figures; layouts not configurable |
| M22-F19 scheduled delivery | (unchanged) | Daily/weekly/monthly summaries from M11-F17 |
| M22-F20 legacy parity | NOT BUILT | Needs Excel import (not built) |

Tests: `tests/integration/reports.test.ts` (13), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m22-01-analytics-ar.png`.

## 2j. Financial forecasting (M23, added 2026-12-06)

Page «التنبؤ المالي» (`/app/w/<id>/forecast`). API: `/api/v1/workspaces/<id>/forecast` GET (`horizon=d7|d30|d90|m12` or `endDate`, `scenarioId`;
or `tool=runway&cash&burn`, `tool=break-even&fixed&margin`, `tool=goal&goalId&monthly`), `/forecast/scenarios` GET/POST, `/forecast/scenarios/<id>` PUT/DELETE,
`/forecast/snapshots` GET (accuracy) / POST. Tables `forecast_scenarios`, `forecast_snapshots` (migration 0022). **Nothing in a forecast ever posts.**

Opening = liquid cash today (bank, savings, cash, digital wallet, debit card; not investment accounts, not cards). Scheduled items come from
the records that hold them, each once: commitments (planned/overdue/drafted occurrences; paid or skipped drop out), loan installments,
unpaid BNPL installments, the unpaid balance of each card's latest statement, open invoices (at expected date, else due date) and bills.
Overdue items are placed on today. Items in other currencies are listed as excluded. Buckets: daily ≤ 31 days, weekly ≤ 92, then monthly.

| ID | Status | Notes |
|---|---|---|
| M23-F01 cash-flow forecast | BUILT + TESTED | 1000 + 500 invoice − 300 bill = 1200 |
| M23-F02 horizons | BUILT + TESTED | 7 / 30 / 90 days, 12 months, custom end date (≤ 2 years); buckets follow |
| M23-F03 planned vs posted | BUILT + TESTED | Items labelled scheduled / estimate / what-if; a paid bill disappears from the projection |
| M23-F04 recurring once | BUILT + TESTED | Monthly rent appears once per month |
| M23-F05 receivable probability | BUILT + TESTED | Per-invoice expected date + confidence; weighted scenario uses high/medium/low %, 50% of 1000 = 500 only there |
| M23-F06 revenue assumptions | PARTIAL | Estimated monthly income, monthly growth %, seasonality (12 multipliers, API only). No project-level assumptions |
| M23-F07 expense assumptions | PARTIAL | Estimated monthly spending and % change (10% on 100 → 110) applied to estimates and recurring expenses; no separate fixed/variable/inflation fields |
| M23-F08 best/base/worst | BUILT + TESTED | Named scenarios with variant; editing worst leaves base unchanged |
| M23-F09 shortfall alerts | BUILT + TESTED | Minimum balance and date; first date below the reserve with balance and deficit (on the page; no push alert) |
| M23-F10 runway | BUILT + TESTED | 10000 / 2000 = 5 months; burn ≤ 0 = N/A; default burn = last 3 full months (expense − income) |
| M23-F11 break-even | BUILT + TESTED | 1000 fixed at 40% = 2500; margin ≤ 0 or > 100 flagged |
| M23-F12 goal feasibility | BUILT + TESTED | Expected date at a planned monthly amount and capped by the actual average surplus; the goal is not changed |
| M23-F13 what-if | BUILT + TESTED | Purchase, monthly expense, income or loan (amortized) as scenario items only; cash unchanged |
| M23-F14 accuracy | BUILT + TESTED | Snapshot stores the projected closing; once its date passes it is compared with actual liquid cash (difference and %) |

Tests: `tests/integration/forecast.test.ts` (12), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m23-01-forecast-ar.png`.

## 2k. Main dashboard (M01, added 2026-12-07)

The workspace overview (`/app/w/<id>`) is now the dashboard; the old empty tiles are gone. API: `/api/v1/workspaces/<id>/dashboard` GET
(`preset=today|week|month|quarter|year|ytd|all` + optional `asOf`, or `from`+`to` inclusive), `/dashboard/prefs` GET/PUT `{order, hidden, mask}`.
Table `dashboard_prefs` (migration 0023), one row per user per workspace. Needs `reports:read`; budget tiles also need `budgets:read`.
Figures use the Reports rule (posted/reconciled, live entries, base-currency amounts, transfers excluded) for the open workspace only.

| ID | Status | Notes |
|---|---|---|
| M01-F01 scope | PARTIAL | Every widget uses the open workspace (business never shows personal). Combined / all-businesses figures are still not computed (M04) |
| M01-F02 presets | BUILT + TESTED | Today, week (Mon–Sun), month, quarter, year (whole period), YTD (1 Jan → as-of date), all time (first entry → as-of, ≤ 20 years) |
| M01-F03 custom range | BUILT + TESTED | Inclusive start/end in the workspace timezone; both boundaries counted; reversed, half or impossible dates → 400 |
| M01-F04 income | BUILT + TESTED | 1000 income + 100 borrowed = 1000 income (loans, owner capital and transfers are not income-class) |
| M01-F05 expenses | BUILT + TESTED | 600 spending + 50 transfer = 600 (transfers and debt principal excluded) |
| M01-F06 savings and rates | BUILT + TESTED | 1000 − 600 = 400, expense ratio 60%, savings rate 40%; zero income → «غير متاح» |
| M01-F07 cash | BUILT + TESTED | Per cash account (bank, savings, cash, wallet): cleared = posted balance; pending = saved unposted drafts on that account; 2000 with a 100 draft → 1900 projected. Other-currency accounts listed but not added to the total |
| M01-F08 upcoming | BUILT + TESTED | Unpaid commitment bills, borrowed-loan and BNPL installments due within 14 days plus overdue; a bill appears once and disappears when matched to its payment |
| M01-F09 trend | BUILT + TESTED | Monthly income / expense / savings; at least 6 buckets including empty months; bars have hover/focus titles plus a data table for screen readers |
| M01-F10 category drill-down | BUILT + TESTED | Share, total, monthly average, count; the name opens Transactions filtered to that category and the same dates |
| M01-F11 budget tiles | BUILT + TESTED | Average monthly budget vs average monthly actual over the budgeted months in range (last 12 at most): 500 vs 600 → «تجاوز بـ 100» |
| M01-F12 layout and privacy | BUILT + TESTED | Reorder (↑/↓), hide/show widgets, «إخفاء المبالغ» masks every amount; saved per user and still applied after reload |

Tests: `tests/integration/dashboard.test.ts` (13), E2E in `e2e/agent.spec.ts` (Phase 1A journey updated for the real zero tiles);
screenshot `docs/screenshots/m01-01-dashboard-ar.png`.

## 2l. Business finance (M03, added 2026-12-07)

Page «المالية التجارية» (`/app/w/<id>/finance`, business workspaces only). API under `/api/v1/workspaces/<id>/business/`:
`statements?report=pnl&from&to&basis=accrual|cash&by=project|cost_center` · `report=balance-sheet&asOf` · `report=vat&from&to`;
`owner` POST (contribution as equity|loan, withdrawal); `reimbursements` GET/POST, `reimbursements/<id>` POST (pay back);
`cost-classes` GET/PUT; `dimensions` GET/POST, `dimensions/assign` PUT; `fixed-assets` GET/POST, `fixed-assets/depreciation` POST `{month}`;
`finance-settings` GET/PUT `{lockedThrough, ownerDrawAs}`. Migration 0024: `biz_dimensions`, `transaction_dimensions`, `biz_reimbursements`,
`fixed_assets`, `fixed_asset_depreciation`, `categories.cost_class`, `business_settings.locked_through/owner_draw_as`.
New permission `periods:manage` (owner and admin by default; grantable).

| ID | Status | Notes |
|---|---|---|
| M03-F01/F02 entities, profile | BUILT + TESTED | Unchanged (Checkpoint A) |
| M03-F03 chart of accounts | PARTIAL | Seeded chart, control accounts created on first use, archived accounts refused; **no chart-editing screen** |
| M03-F04 double entry | BUILT + TESTED | DB enforces balanced, atomic entries; every form posts through it |
| M03-F05/F06 income and cost categories | BUILT + TESTED | Seeded business categories; P&L revenue by category ties to the journal (reconciliation flag) |
| M03-F07 direct vs overhead | BUILT + TESTED | Mark an expense category «تكلفة مباشرة»; 1000 − 400 direct = 600 gross, − 100 overhead = 500 operating |
| M03-F08 projects | BUILT + TESTED | One project per transaction; project A and B totals independent; unassigned shown separately |
| M03-F09 cost centres | BUILT + TESTED | One cost centre per transaction; subtotals + unassigned = business total |
| M03-F10 cash vs accrual | BUILT + TESTED | Labelled basis. Unpaid issued invoice: accrual 500, cash 0; a 200 receipt → cash 200. Cash basis spreads receipts/payments over invoice lines (VAT share excluded), counts reimbursements when paid back, excludes depreciation |
| M03-F11 owner contribution | BUILT + TESTED | 1000 → cash +1000, equity 3200 +1000, no revenue; or as loan from owner (2300) |
| M03-F12 owner withdrawal | BUILT + TESTED | 200 → cash −200, drawings 3300 (or dividends 3400 per setting); operating profit unchanged |
| M03-F13 reimbursement | BUILT + TESTED | 300 cost → payable 2400; paying back clears it with no second expense; paying twice refused |
| M03-F14 VAT | PARTIAL | Line tax rates on invoices/bills (M20/M21) and a VAT summary (output, input, net). **No tax-code list, no inclusive pricing, no exceptions** |
| M03-F15 fixed assets | BUILT + TESTED | Purchase is capital (DR 1500), not expense; straight line 1200/12 = 100 per month, posted once per month (re-run posts nothing), last month absorbs rounding; book value shown |
| M03-F16 fiscal periods | BUILT + TESTED | Lock date: accountant/manager posting on or before it → 409 (every journal entry, reversals included); owner/admin can; only `periods:manage` can lock. Fiscal year start month unchanged |
| M03-F17 balance sheet | BUILT + TESTED | As-of date, assets = liabilities + equity (incl. unclosed earnings) checked |
| M03-F18 P&L | BUILT + TESTED | Revenue, cost of sales, gross profit, overhead (incl. fees, FX, depreciation), net profit; reconciles to journal lines |

Also: the compact `input` style used by the module forms (loans, cards, BNPL, assets, business, forecast…) was never defined, so those
fields had no border. It is now defined in `globals.css`; screenshots of those pages were refreshed.

Tests: `tests/integration/bizfinance.test.ts` (9), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m03-01-business-finance-ar.png`.

## 2m. Consolidated view (M04, added 2026-12-07)

Page `/app/combined` now shows real figures (labelled «تقرير إداري مجمّع — ليس قوائم مالية نظامية»). Service `src/server/services/group.ts`,
tables `group_settings`, `group_fx_rates`, `group_ownership`, `group_links` (migration 0025), API under `/api/v1/combined/` (report, settings,
rates, ownership, links). Scope = every workspace where the user has `reports:read`, re-checked on every request.

| ID | Status | Notes |
|---|---|---|
| M04-F01 scope selection | BUILT + TESTED | All workspaces or businesses only; a revoked workspace drops out at once |
| M04-F02 all-business view | BUILT + TESTED | A personal expense does not change the all-business totals |
| M04-F03 transfer elimination | BUILT + TESTED | Link two posted transactions in different workspaces; a linked 1000 personal→business gives zero external flow, no group income; a link can be used once |
| M04-F04 intercompany | BUILT + TESTED | Matched 500 between two businesses eliminated once |
| M04-F05 owner contribution | BUILT + TESTED | Shown under owner flows, eliminated from group income/expense |
| M04-F06 owner distribution | BUILT + TESTED | 500 distribution visible, not group income |
| M04-F07 currency | BUILT + TESTED | Reporting currency setting; manual dated rates (direct or inverse, latest ≤ date). Missing rate → workspace flagged and excluded, report marked incomplete; original currency kept. **No live rate feed** |
| M04-F08 ownership | BUILT + TESTED | Ownership % per business; "by ownership" view scales figures; a stake asset mapped to the business is excluded so it is not counted twice (40% of 10000 = 4000) |
| M04-F09 net worth | BUILT + TESTED | Assets − liabilities per workspace, converted, summed |
| M04-F10 reconciliation | BUILT + TESTED | Per-entity rows − eliminations = combined, with a check flag |

Tests: `tests/integration/group.test.ts` (8), E2E `e2e/phase1a.spec.ts` (combined figures + scopes); screenshot `docs/screenshots/m04-01-combined-ar.png`.

## 2n. Personal finance (M02, added 2026-12-07)

Page `/app/w/{id}/personal` (personal workspace only; nav «المالية الشخصية»). Service `src/server/services/personal.ts`; tables
`personal_recipients`, `transaction_recipients`, `personal_receivables`, `personal_receivable_payments`, `giving_targets` (migration 0026);
API `/api/v1/workspaces/{id}/personal` (GET `report=summary|family|giving|health`), `personal/recipients` (+`/assign`, `/{id}` DELETE),
`personal/receivables` (+`/{id}` repayment), `personal/giving-target` (PUT), and `categories/{id}` (PATCH rename/spending type).

| ID | Status | Notes |
|---|---|---|
| M02-F01 onboarding | BUILT + TESTED | Personal workspace records an expense with no business (existing E2E) |
| M02-F02 categories | BUILT + TESTED | Rename (Arabic/English) on the Categories page; the renamed category keeps its 300 of transactions (links are by id) |
| M02-F03 income sources | BUILT + TESTED | Income grouped by top-level income category: salary 12000 and project 3000 shown apart, with share |
| M02-F04 family support | BUILT + TESTED | Recipients by name (optional relation, no contact details); one recipient per expense; report filters each recipient alone (1500 vs 1200) |
| M02-F05 essential/discretionary | BUILT + TESTED | Class from the category, else its parent, else «غير مصنّف»; the three add up to the expense total; changeable per category |
| M02-F06 commitments | BUILT + TESTED | Already covered by M14 commitments (a paid occurrence is no longer overdue) |
| M02-F07 paid for someone | BUILT + TESTED | DR 1900 / CR bank; repayments DR bank / CR 1900; partial allowed, over-repayment 400, no income or expense recorded |
| M02-F08 giving | BUILT + TESTED | Charity category (and sub-categories) for the calendar year vs an optional target; a voided donation drops out |
| M02-F09 household budget | NOT BUILT | Needs category-level visibility for household members (shared vs private categories) |
| M02-F10 health snapshot | BUILT + TESTED | Formulas shown on the page; emergency coverage N/A without a spending baseline; debt burden N/A without income |

Tests: `tests/integration/personal.test.ts` (10), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m02-01-personal-finance-ar.png`.

## 2o. Accounts (M05, added 2026-12-07)

Service `src/server/services/accounts.ts`; table `account_reconciliations` and column `transactions.pending` (migration 0027).
Pages: `/app/w/{id}/accounts` (groups, last four, debit cards, order, archive/restore) and `/app/w/{id}/accounts/{accountId}`
(cleared/pending/projected, balance history, reconciliation, edit). API under `accounts/` (`debit-cards`, `order`, `{id}` PATCH,
`{id}/move`, `{id}/balances`, `{id}/history`, `{id}/reconciliations`) and `transactions/{id}/pending`.

| ID | Status | Notes |
|---|---|---|
| M05-F01 bank register | BUILT + TESTED | Current/savings (business workspaces too) with institution and last four digits only; a full number is refused (400) |
| M05-F02 cash | BUILT + TESTED | ATM withdrawal = transfer bank → cash; no expense |
| M05-F03 debit cards | BUILT + TESTED | Card linked to a bank account; a 50 card purchase lowers the bank once; the card shows no balance; bank↔card transfer refused |
| M05-F04 digital wallets | BUILT + TESTED | Top-up = transfer; no income |
| M05-F05 opening balances | BUILT + TESTED | Opening equity; excluded from income/expense |
| M05-F06 account currency | BUILT + TESTED | Per-account currency (existing FX tests) |
| M05-F07 cleared/pending | BUILT + TESTED | Mark a posted entry pending, then clear: balances move from pending to cleared, entry count unchanged |
| M05-F08 reconciliation | BUILT + TESTED | Matching statement closes with difference 0 and a date; covered entries become reconciled (no void/edit) and still count in reports; a difference stays open or is booked as a labelled adjustment |
| M05-F09 balance history | BUILT + TESTED | Opening + dated changes + running balance; a later entry leaves earlier balances unchanged |
| M05-F10 archive | BUILT + TESTED | Hidden from pickers (posting refused), history/reports intact, restore; cards follow their bank |
| M05-F11 grouping/order | BUILT + TESTED | Group label per account; Up/Down buttons (not drag) change order only, balances unchanged |
| M05-F12 open banking | NOT BUILT | Needs a regulated provider and founder decision; no credentials collected |

Tests: `tests/integration/accounts.test.ts` (8), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m05-01-account-reconcile-ar.png`.

## 2p. Budget planning (M12, added 2026-12-07)

Page `/app/w/{id}/budgets/plan` (tabs: month, year, envelopes, other periods, averages, templates, savings scenario; linked from
the Budgets page). Service `src/server/services/budgetplan.ts`; tables `category_targets`, `period_budgets`, `envelope_allocations`,
`envelope_policies`, `envelope_rollovers`, `budget_templates` (migration 0028). API `/api/v1/workspaces/{id}/budget-plan`
(GET `view=month|year|averages|periods|envelopes|suggest|templates|scenario`), `targets` (PUT), `periods` (+`/{id}` DELETE),
`envelopes` (+`/move`, `/apply`, `/policy`, `/rollover`), `templates` (+`/{id}` preview/apply).

| ID | Status | Notes |
|---|---|---|
| M12-F01 expense targets | BUILT + TESTED | Monthly budget per category (Budgets page) plus standing monthly targets; 1000 groceries shows in its month only |
| M12-F02 income targets | BUILT + TESTED | Target 12000 vs actual 11000 shown apart (variance −1000) |
| M12-F03 annual | BUILT + TESTED | 500 standing → 6000; with a seasonal 900 and a snoozed month → 5900 |
| M12-F04 periods | BUILT + TESTED | Weekly/annual/custom budgets use their own dates; never added to the month |
| M12-F05 averages | BUILT + TESTED | 100 + 0 + 200 over three months → average 100 |
| M12-F06 actual vs target | BUILT + TESTED | 120 vs 100 → +20, +20%, 120% |
| M12-F07 hierarchy | BUILT + TESTED | Children 100 + 200 → parent 300 (labelled "sum of sub-categories"); totals add top-level only |
| M12-F08 progress | BUILT + TESTED | Existing Budgets page (125 vs 100 → 125%, 25 over) |
| M12-F09 zero-based | BUILT + TESTED | Cash 1000, assigned 700 → 300 unassigned; no transaction created; over-assigning refused |
| M12-F10 auto-allocation | BUILT + TESTED | Suggest (preview) then apply; second apply adds nothing |
| M12-F11 move | BUILT + TESTED | Move 50 between envelopes; bank cash unchanged |
| M12-F12 rollover | BUILT + TESTED | Carry: 100 − 80 = 20 into next month, once; refill sets next month to the refill amount; reset does nothing |
| M12-F13 alerts | BUILT + TESTED | Existing M11-F15 budget alerts (80/100%, no duplicates) |
| M12-F14 templates | BUILT + TESTED | Save a month's targets; preview then apply to another month or another workspace (match by id, system key, then name); no transactions copied |
| M12-F15 snooze/seasonal | BUILT + TESTED | Snoozing July leaves August intact; a December override changes December only |
| M12-F16 savings scenario | BUILT + TESTED | Prorated by covered days ÷ days in month: 15–28 Feb 2027 = 14/28; rule shown on the page |

Tests: `tests/integration/budgetplan.test.ts` (12), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m12-01-budget-plan-ar.png`.

## 2q. Statement import (M07, added 2026-12-07)

Page `/app/w/{id}/import` (nav "استيراد كشف"): upload, column mapping, balance check, row review, post, history, rollback,
and the Google Sheet migration wizard. Readers in `src/lib/import/` (csv.ts, xlsx.ts, normalize.ts; no new dependencies);
service `src/server/services/statements.ts`; tables `statement_imports`, `statement_rows` (migration 0029). API
`/api/v1/workspaces/{id}/statements` (GET history, POST upload ≤2 MB), `/{importId}` (GET), `/{importId}/mapping` (PUT),
`/{importId}/rows/{rowId}` (PATCH), `/{importId}/bulk`, `/{importId}/commit`, `/{importId}/rollback`, `/sheet-migration` (POST,
`dryRun` true/false). Posted rows use source type `import_file` and idempotency key `stmt:{rowId}`.

| ID | Status | Notes |
|---|---|---|
| M07-F01 PDF upload | NOT BUILT | Needs a PDF text/table extractor and file storage (open decision D09); PDFs are refused with a clear message |
| M07-F02 CSV | BUILT + TESTED | Semicolon CSV with `150,00` amounts separates columns correctly; delimiter , ; tab \| auto-detected; UTF-8 or Windows-1256 |
| M07-F03 Excel | BUILT + TESTED | .xlsx read as data: a formula cell gives its cached value or its text, never evaluated; macros never read |
| M07-F04 OCR | NOT BUILT | Needs an OCR provider + storage (D09) |
| M07-F05 layout detection | BUILT + TESTED | Header row recognised from English/Arabic names; an unknown layout opens the mapping screen (status "needs mapping") |
| M07-F06 column mapping | BUILT + TESTED | Date, value date, description, signed amount or debit + credit, balance, reference; debit → money out, credit → money in |
| M07-F07 normalisation | BUILT + TESTED | Arabic digits (٢٥٫٥٠), (1.00), 1.00-, DR, currency marks; 03/04 asks for day/month vs month/day; original cells kept per row |
| M07-F08 account | BUILT + TESTED | One active account of this workspace, checked at upload and again at commit; a foreign or unknown account is refused |
| M07-F09 balances | BUILT + TESTED | Opening + rows vs closing (tolerance one minor unit); a 10 difference is explained and blocks "post and reconcile" |
| M07-F10 multi-page rows | PARTIAL | CSV/XLSX: repeated header rows skipped, a wrapped merchant line joined to its row. Not for PDF pages (F01) |
| M07-F11 review | BUILT + TESTED | Fix date/amount/category, approve/reject, bulk; rejected rows stay unposted, approved rows post once |
| M07-F12 matching | BUILT + TESTED | Same account + date + amount as an entry from any channel, or a row posted by an earlier import → duplicate; re-importing the same file posts nothing |
| M07-F13 history/rollback | BUILT + TESTED | History with status and counts; rollback voids the batch's posted rows; reconciled/void ones are listed as locked |
| M07-F14 Google Sheet wizard | BUILT + TESTED | .xlsx export with Expenses / Income / Category Setup / Budget Targets: dry run (counts, category mapping, date issues, totals; saves nothing) then commit (creates categories, posts clean rows, keeps bad-date rows pending, sets targets); same workbook twice is refused. Reading a live Google Sheet directly is not built (needs Google sign-in) |

Note: changing the mapping re-stages the rows, so row edits made before a mapping change are discarded.
Tests: `tests/unit/statement-parse.test.ts` (6), `tests/integration/statements.test.ts` (12), E2E in `e2e/agent.spec.ts`;
screenshot `docs/screenshots/m07-01-statement-import-ar.png`.

## 2r. Bank messages: SMS text and screenshots (M08, added 2026-12-07)

Page `/app/w/{id}/sms` (nav "رسائل البنك"). Reader `src/lib/capture/sms.ts` (split, redact, readAlert; pure), service
`src/server/services/sms.ts`, tables `sms_extractions`, `sms_settings`, capture channels `sms` and `screenshot` (migration 0030).
API `/api/v1/workspaces/{id}/sms` (GET list, POST `{text}`), `/sms/screenshot` (POST `{imageBase64, mediaType}`),
`/sms/{id}` (DELETE dismiss), `/sms/{id}/account` (POST choose account), `/sms/retention` (PUT). The reminders cron also purges
expired alerts. Purchases become expense drafts and deposits income drafts on the normal Transactions → Drafts list; nothing posts by itself.

| ID | Status | Notes |
|---|---|---|
| M08-F01 screenshot upload | PARTIAL (BLOCKED on key) | PNG/JPEG/WebP ≤4 MB, checked by file signature, sent once to the Claude vision model (ANTHROPIC_API_KEY) for a word-for-word transcription, never stored. Tested with an injected transcriber only; without a key the server answers 503 and the page says to paste the text. Not verified against the real model |
| M08-F02 pasted text | BUILT + TESTED | A pasted debit alert gives an editable draft; no inbox access is requested |
| M08-F03 Arabic/English | PARTIAL | Text: Arabic and English alerts, ١٢٥٫٥٠ → 125.50 (tested). Image OCR quality depends on the vision model (F01, not verified) |
| M08-F04 fields | BUILT + TESTED | Amount, currency, merchant, last four, date, reference; a missing account or date stays empty ("unknown") and is listed as missing on the draft |
| M08-F05 kinds | BUILT + TESTED | Purchase, refund, deposit, transfer in/out, ATM withdrawal; OTP-only, balance-only and promotional messages make no transaction. Refunds/transfers/withdrawals wait for manual review with guidance (no draft) |
| M08-F06 account matching | BUILT + TESTED | Last four vs the masked identifiers saved on accounts and cards; two matches ask the user to choose (only those two are accepted); no match leaves the account empty |
| M08-F07 several messages | BUILT + TESTED | Three alerts in one paste or one screenshot → three drafts; the same alert pasted twice returns the same draft |
| M08-F08 confidence | BUILT + TESTED | Fields with "clear / check it / uncertain" cues and the redacted source snippet; drafts never post without the explicit post step |
| M08-F09 minimisation | BUILT + TESTED | OTP codes, full card/account/IBAN numbers and balances are removed before storing; OTP messages keep no text or hash; an OTP is absent from alerts, drafts and the audit log (tested); retention 1–365 days (default 30) deletes snippets |
| M08-F10 native share / SMS automation | NOT BUILT | P2: needs the native mobile app; no background SMS access is promised |

Privacy note: a screenshot sent for reading goes to the AI provider as an image, including anything visible in it; the page says the image is not stored by THARAA.
Tests: `tests/unit/sms-parse.test.ts` (8), `tests/integration/sms.test.ts` (11), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m08-01-bank-messages-ar.png`.

## 2s. Receipts (M09, added 2026-12-07)

Page `/app/w/{id}/receipts` (nav "الإيصالات"). Reader `src/lib/capture/receipt.ts` (pure), service `src/server/services/receipts.ts`,
shared vision helper `src/server/services/vision.ts` (also used by M08 screenshots), table `receipts`, capture channel `receipt`
(migration 0031). API `/api/v1/workspaces/{id}/receipts` (GET list `?q=&from=&to=`, `&format=csv` export; POST `{text}`),
`/receipts/file` (POST `{fileBase64, mediaType, fileName?, camera?}`), `/receipts/{id}` (GET, DELETE dismiss),
`/receipts/{id}/attach` (POST `{transactionId}`), `/receipts/{id}/no-match` (POST). Photos and PDFs are transcribed word for word by the
Claude vision model and then read by the same deterministic reader; the model never sets amounts by itself.

| ID | Status | Notes |
|---|---|---|
| M09-F01 camera | BUILT + TESTED | Phone camera capture with preview, rotate (quarter turns, re-encoded as JPEG, metadata dropped) and retake before upload (E2E). Reading the photo needs ANTHROPIC_API_KEY (503 with a clear message without it); not verified against the real model |
| M09-F02 file upload | PARTIAL | PNG/JPEG/WebP/PDF ≤5 MB, checked by file signature, read into a draft expense. The file itself is NOT stored (storage decision D09), so it cannot be opened later |
| M09-F03 merchant/date/ref | BUILT + TESTED | Merchant, date (day-first GCC dates, Arabic digits), invoice/receipt number; a missing date stays empty and the draft lists it as missing |
| M09-F04 totals | BUILT + TESTED | Subtotal, VAT, tip, discount, total; 100 + 5 VAT = 105 gross; a printed total that disagrees is kept and flagged; no currency printed → workspace currency, flagged |
| M09-F05 line items | BUILT + TESTED | "2 x Water 30.00 60.00", "Item 12.50"; quantity × price and the items' sum are checked against the receipt and mismatches flagged |
| M09-F06 category | BUILT + TESTED | Your own history for the merchant first, then merchant words (groceries, dining, health, transport…); editable on the draft |
| M09-F07 match to payment | BUILT + TESTED | Same amount and currency within ±3 days (30 days back without a date); attaching keeps one expense and discards any draft; a payment can carry one receipt |
| M09-F08 archive/export | PARTIAL | Search by merchant/number and date; CSV export (needs data:export, formulas neutralised). Bundling the receipt files needs storage (D09) |

Tests: `tests/unit/receipt-parse.test.ts` (5), `tests/integration/receipts.test.ts` (9), E2E in `e2e/agent.spec.ts`;
screenshot `docs/screenshots/m09-01-receipts-ar.png`.

## 2t. Merchant directory and user rules (M06-F13, M10-F06, added 2026-12-07)

Page `/app/w/{id}/merchants` (nav "التجار والقواعد"). Pure matcher `src/lib/capture/merchant.ts` (normalisation, rule precedence),
service `src/server/services/merchants.ts`, tables `merchants`, `merchant_aliases`, `automation_rules` (migration 0032).
API `/api/v1/workspaces/{id}/merchants` (GET list + suggestions, POST), `/merchants/{id}` (PATCH aliases/details, DELETE),
`/rules` (GET, POST), `/rules/{id}` (PATCH active, DELETE).

| ID | Status | Notes |
|---|---|---|
| M06-F13 merchant directory | BUILT + TESTED | One merchant with several spellings ("CARREFOUR MOE #123 DUBAI", "Carrefour Mall of the Emirates") and optional phone/website/notes; 12-month count and spend per merchant; transaction descriptions are never changed; a spelling belongs to one merchant only; repeated unmapped names are suggested |
| M10-F06 user rules | BUILT + TESTED | Merchant or phrase → category and/or account, priority 1–1000 (lowest first, then the most specific phrase). Applied in typed/voice/WhatsApp previews (`rule_applied` warning), bank SMS drafts, receipt suggestions (reason "rule") and statement import rows. A rule beats parser keywords, history and AI suggestions; account words the user typed still win. A wrong-kind category is refused when saving; an archived category/account is ignored at use; posting runs all normal checks |

Tests: `tests/unit/merchant-norm.test.ts` (2), `tests/integration/merchants.test.ts` (5), E2E in `e2e/agent.spec.ts`;
screenshot `docs/screenshots/m06-02-merchants-rules-ar.png`.

## 2u. Financial guidance and merchant report (M10-F12, F13, F14, M22-F11, added 2026-12-07)

Page `/app/w/{id}/advice` (nav "الإرشاد المالي"). Service `src/server/services/coaching.ts`, merchant report in
`src/server/services/reports.ts` (`merchantReport`). No new tables. Nothing on this page posts, pays, moves money or edits a goal.
API: `GET /coaching/cashflow?horizon=d7|d30|d90|m12`, `POST /coaching/debts {monthlyBudget, rates?}`, `GET /coaching/goals?goalId=`,
`GET /reports/merchants?from&to`. AI agent read tools: `get_merchant_report`, `get_cashflow_warning`, `get_debt_guidance`, `get_goal_coaching`
(same functions, so the agent and the page show the same figures and assumptions).

| ID | Status | Notes |
|---|---|---|
| M22-F11 merchant report | BUILT + TESTED | Ranks merchants by net spending (posted expenses − refunds, functional amounts) with transaction and refund counts, average and share. Directory merchants merge their spellings; each raw description is listed with its count; descriptions not in the directory are grouped by normalised text and marked "not in the directory". Rows add up to the total expense |
| M10-F12 cash-flow warning explanation | BUILT + TESTED | From the forecast (§M23): first date below the reserve, balance and deficit, every outflow up to that date (amount, date, source, overdue) and the inflows before it; summary sentence quotes those amounts and dates. With no shortfall: the lowest point. Assumptions listed (opening cash, reserve, scenario, excluded currencies) |
| M10-F13 debt payoff guidance | BUILT + TESTED | Highest rate first vs smallest balance first over active borrowed loans **and credit cards** in the base currency; months, payoff dates, total interest and order for each. Rates come from the loan or are typed per debt (cards store no rate; a loan at 0% is treated as possibly missing) and are not saved; debts without a rate are listed in `missingRates` and simulated at 0%, stated as an understatement. Card minimum = latest statement minimum, else 5% of the balance (stated). Same input gives the same result |
| M10-F14 goal coaching | BUILT + TESTED | Per active goal: last-3-months pace (net allocations ÷ 3), needed monthly, status (on track / behind / no date / no recent contributions / done), and options: raise the monthly amount, move the date, or lower the target; total extra needed compared with the average monthly surplus. Advisory only: the goal row is unchanged (tested) |

Tests: `tests/integration/coaching.test.ts` (7), E2E in `e2e/agent.spec.ts`; screenshot `docs/screenshots/m10-02-guidance-ar.png`.
Not covered: the real model's use of the new agent tools (needs the Anthropic key); savings of the debt comparison are an estimate, not a lender quote.

## 2v. Support, passkeys and shared budget changes (M25-F24, M25-F04, M24-F12, added 2026-12-07)

| ID | Status | Notes |
|---|---|---|
| M25-F24 support and operational settings | BUILT + TESTED | Settings → «الدعم وحالة التكاملات» (`/app/settings/support`, `services/support.ts`, `GET /api/v1/me/support`, `/me/support/diagnostics`). Each provider (AI, photo reading, WhatsApp, voice notes, push, calls, scheduler) shows off / simulation / ready / error, the names of missing settings (never values), and the latest failure as a code + support reference (row id) + time. Quick help, and a copyable diagnostics bundle with versions, states and codes only (tested: no email, phone or token). Unexpected (5xx) API errors now show `ref xxxxxxxx` (the server request id, also in the server log) |
| M25-F04 passkeys | BUILT + TESTED | Better Auth passkey plugin 1.7.29 (`@better-auth/passkey`), table `auth_passkeys` (public key + counter only; migration 0033). Enrol / list / remove in Settings, «الدخول بمفتاح مرور» on the login page; email + password always stays. A browser without WebAuthn sees a password-only note. E2E with Chromium's virtual authenticator: enrol, sign out, sign in with the passkey. **Native biometric gate (mobile app) not built** (registry says later) |
| M24-F12 shared budget collaboration | PARTIAL | Envelope changes from several members are serialised per workspace; «إضافة إلى المغلف» (mode add) makes concurrent additions both count; a set that carries the amount the member saw (`expected`) is refused with 409 when someone else changed it; monthly category budgets already use a version number (stale → 409). Envelope change history (who, before → after, time) on the envelopes tab. **Not built: limiting a member to selected categories** (needs per-category grants, M24-F08 partial) |

Tests: `tests/integration/support.test.ts` (4), `tests/integration/budget-collab.test.ts` (3), `e2e/passkey.spec.ts` (2), E2E in `e2e/agent.spec.ts`;
screenshots `docs/screenshots/m25-04-passkeys-ar.png`, `m25-24-support-ar.png`.

## 2w. Calendar export, two-step sign-in, account data export and deletion (M13-F08, M25-F03, M25-F12, M25-F11, added 2026-12-07)

| ID | Status | Notes |
|---|---|---|
| M13-F08 calendar export | BUILT + TESTED | «تصدير إلى تقويمك» on the calendar page downloads an `.ics` file (`GET …/calendar/export?from&to&privacy&consent=1`, `src/lib/calendar/ics.ts`). Refused without the consent box (400) and for ranges over ~400 days. **Private** (default) titles are neutral («ثراء: دفعة مستحقة», «دخل متوقع», «موعد اشتراك», «قسط مستحق») with no amounts or names; **detailed** adds name · amount. Only open commitments, goal deadlines and dues; one-way download (no live sync, no Google/Outlook account link) |

| M25-F03 two-step sign-in + step-up | BUILT + TESTED | Better Auth two-factor plugin 1.7.29: Settings → «التحقق بخطوتين» (password → QR / manual key → 6-digit code; 10 one-time backup codes shown once). Secret and backup codes stored encrypted in `auth_two_factors` (migration 0034); 5 wrong codes lock for 15 minutes; verify endpoints rate-limited 5/min. With it on, email + password only opens the code step on the login page. Passkey sign-in is not asked for a code (already two factors). **Step-up**: full data export and account deletion need a sign-in from the last 15 minutes (`requireRecentSignIn`, 403 `REAUTH_REQUIRED`); with two-step on, that sign-in passed the code. Ownership transfer does not exist yet, so it has no step-up. SMS/email codes not offered |
| M25-F12 data export | BUILT + TESTED | Settings → «تصدير البيانات وحذف الحساب» (`/app/settings/privacy`, `POST /api/v1/me/export`). One JSON file: every table row of the chosen workspaces, selected by `tenant_id` (tested: no other workspace's rows or names), the security log only with `audit:read`, plus own settings tables. Each workspace needs `data:export` (others are listed as skipped, or 403 when asked by id). Never exported: passwords, passkeys, authenticator secrets, sessions, tokens/hashes, push keys. Each export is written to the workspace's audit log. Attachments: none stored yet (D09). CSV per report stays on the reports page |
| M25-F11 account deletion | PARTIAL | Request (step-up + typed email) → email notice → 7-day grace with cancel → runner (`runAccountDeletions`, called by `/api/cron/reminders`). Purges every workspace where the user is the only member (whole ledger and its audit rows: the immutability triggers allow this only once the tenant row is gone; plain foreign keys made DEFERRABLE INITIALLY IMMEDIATE, migration 0035, guarded by a schema test). Shared business memberships are revoked (their records stay with that business). Removes sessions, password, passkeys, authenticator, profile, WhatsApp link, push, reminders, notification and AI-usage rows; the user row is kept as an anonymous id. An owner of a business with other members is blocked (409) until they remove them (ownership transfer not built). Retention exceptions are shown on the page. **Partial because** there is no backup system yet (M25-F13/D09): the 35-day backup expiry is only recorded on the request, and no legal retention period for business books has been decided |

Tests: `tests/unit/ics.test.ts` (1), `tests/integration/calendar-export.test.ts` (3), `tests/integration/two-factor.test.ts` (3), `tests/integration/account-data.test.ts` (6), schema test for deferrable keys, `e2e/security.spec.ts` (2), E2E in `e2e/agent.spec.ts`;
screenshots `docs/screenshots/m25-03-two-factor-setup-ar.png`, `m25-11-privacy-ar.png`.

## 2x. Family space (M24-F07, M02-F09, added 2026-12-07)

Founder decision 2026-12-07: a **new family (household) space** where each account or category is shared or private.
How "private" is kept private: a private item is stored in the member's own personal space, which can never be
shared (invitations to it are refused, 403). So no page, API, report, export or the AI agent of another member can
reach it; the existing, tested tenant isolation does the work. Shared items live in the family space.

| ID | Status | Notes |
|---|---|---|
| M24-F07 family workspace | BUILT + TESTED | New workspace kind `household` (migration 0036), «إنشاء مساحة أسرة» in the workspace switcher (`/app/households/new`, `POST /api/v1/workspaces/households`). Invitations, roles, approvals and activity work as in business spaces (suggested: parents Admin, children Contributor so their spending waits for approval, Viewer). Adding an account in the family space asks «من يراه؟»: shared (created here) or private (created in your personal space; `POST …/household/accounts`). Family categories = personal list + «مساهمات أفراد الأسرة» + «مصروف الأبناء» |
| M02-F09 household finance | BUILT + TESTED | Family page (`/app/w/[id]/household`, `GET …/household?month=`): shared spending, contributions, per member (paid / put in), by category; needs reports:read (a child does not see totals). «المساهمة في مال الأسرة» moves money from your private account into a shared one: expense «دعم الأسرة» in your personal space + income «مساهمات أفراد الأسرة» here, posted together and linked so the combined view does not count it twice (`POST …/household/contributions`, same currency only) |

Not built: per-category privacy *inside* the family space (a category is either a family one or a personal one);
adding custom categories (no category-create feature anywhere yet); a contribution in a different currency.

Tests: `tests/integration/household.test.ts` (5), `e2e/household.spec.ts` (1); screenshot `docs/screenshots/m24-07-household-ar.png`.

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
| M24-F07 family workspace | BUILT + TESTED | See §2x |
| M24-F12 shared-budget concurrency | PARTIAL | See §2v |

## 4. Not done, by name

- Phase 1: void **restore**; editing transfers/refunds (void and re-enter instead); refunds of income; transfer between two non-base currencies; attachments (M06-F15, needs storage D09).
- Phase 2: PDF statements, statement OCR and multi-page PDF extraction (M07-F01/F04, F10 for PDF) need a PDF/OCR provider and storage (D09). CSV/Excel import and the Google Sheet wizard are built (§2q).
- Phase 3: daily/custom recurrence; reschedule one occurrence; recurring detection; trial/renewal alerts; auto-post; recurring analytics beyond annualised cost; commitments are not shown inside the budget screen.
- Phase 4: ownership transfer with re-authentication; per-account/category permission scoping; approval thresholds; real invitation email (needs D09); after signing in, the invite link must be opened again (no automatic return).
- Phase 5 open decisions are unchanged (Meta WhatsApp account and paid sending, speech-to-text provider for WhatsApp voice notes, telephony provider).

## 5. Tests in this round

`tests/integration/ledger-ops.test.ts` (23), `tests/integration/members.test.ts` (18),
`tests/unit/commitment-schedule.test.ts` (5), `e2e/phase134.spec.ts` (6). Screenshots `docs/screenshots/p1-*`, `p3-*`, `p4-*`.
