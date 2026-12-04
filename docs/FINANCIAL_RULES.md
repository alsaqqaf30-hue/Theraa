# THARAA | ثراء — Financial Rules (Checkpoint A)

Status: these rules are **designed and enforced at the schema level** in Checkpoint A. The posting services
that apply them (opening balances, manual entries, transfers, refunds, splits, reversals) are Checkpoint B
and are **not implemented yet**. Nothing in this document changes an approved registry rule; where the
registry is silent, the choice is marked *Assumption* for owner/architect review.

## 1. Money representation (E01)

| Rule | Where enforced |
|---|---|
| Amounts are **integer minor units** (`bigint` in PostgreSQL, `BigInt` in TypeScript). No binary floating point is ever used for an authoritative amount. | `journal_entry_lines.amount_minor`, `transactions.amount_minor`; `src/lib/money/money.ts` |
| Each currency has an ISO 4217 minor-unit exponent: AED/SAR/QAR/USD/EUR/GBP… 2, KWD/BHD/OMR/JOD 3, JPY 0. | `currencies.minor_unit`; `src/lib/money/currencies.ts` |
| Decimal input is parsed as a string (Arabic-Indic and Eastern Arabic digits and the Arabic decimal separator `٫` are accepted). Input with more decimals than the currency allows is **rejected**, not silently rounded. | `src/lib/money/decimal.ts` (`parseDecimal`) |
| Arithmetic only between equal currencies; mixing currencies throws. | `Money.add/subtract` |
| Rounding is explicit. Default **HALF_EVEN** (banker's rounding); HALF_UP and TRUNCATE are available when a rule requires them. | `divideRounded` |
| Splitting an amount (`allocate`) distributes the remainder deterministically so the parts always sum exactly to the whole. | `Money.allocate`; property tests in `tests/unit/money.test.ts` |
| Display formatting is presentation only (locale, optional Arabic digits); stored values never change. | `Money.format` |

## 2. Double-entry journal (M03-F04)

1. Every financial event that affects balances is posted as a `journal_entries` header with **≥ 2**
   `journal_entry_lines`.
2. Sum of debit `functional_amount_minor` = sum of credit `functional_amount_minor` (functional = tenant
   base currency). Checked by a **deferred constraint trigger at COMMIT**, so a multi-statement posting is
   all-or-nothing. The same rule exists as a pure function (`src/lib/ledger/balance.ts`) for services. The
   same COMMIT-time trigger also stamps `journal_entries.finalized_at` exactly once (migration 0003) — the
   explicit, atomic **finalization boundary** for the entry.
3. Line amounts are strictly positive; the side is given by `direction` (debit/credit). No negative amounts.
4. **Posted entries and lines are immutable** (trigger), and once `finalized_at` is set, **no further line
   may be inserted** for that entry either (trigger `journal_entry_lines_seal_guard`, migration 0003) — the
   line set itself, not just existing rows, is sealed. The guard locks the header row (`FOR UPDATE`) so
   concurrent transactions racing to append a line after finalization are serialized and all rejected.
   Corrections are made by a new entry with `reversal_of_entry_id` pointing at the original; the original's
   status moves `posted → reversed` (the only allowed header update). An entry can be reversed at most once
   (unique index).
5. Lines may not reference an **archived** ledger account (M03-F03 / M05-F10). Archived accounts keep
   their history.
6. Deletion is only possible as part of deleting the whole tenant (account-deletion workflow, Checkpoint D).

## 3. Transaction vs journal

`transactions` is the user-level event (what the person entered: "paid 45.50 AED for groceries");
`journal_entries`/`lines` are the accounting truth. One transaction posts one entry (a split posts one
entry with several expense lines). Every transaction has a mandatory `source_id`
(`transaction_sources`: manual, opening_balance, system, api, import_file, …) so its origin is always
traceable, plus a per-tenant unique `idempotency_key` so a retried request cannot double-post.

### Status lifecycle (M05-F07, M06-F18)
`draft → pending → posted → reconciled`, and `void` (with mandatory `voided_at`).
- **pending** = known but not yet cleared by the bank; **posted** = cleared/booked;
  **reconciled** = matched to a statement (M05-F08).
- **projected** amounts (future recurring items, budgets) are **not** stored as transactions; they belong
  to Phase 3 schedules and must always be labelled as projections.
- Which statuses count in balances and reports is decided in Checkpoint B/C and will be documented here.
  *Assumption:* cleared balance = posted + reconciled; available/pending views add pending separately.

## 4. Representation of specific flows

Account codes refer to the seeded chart (`src/server/services/templates.ts`). DR = debit, CR = credit.

| Flow | Journal | Income/expense? |
|---|---|---|
| **Opening balance** (M05-F05), asset account | DR account / CR `3100 Opening balance equity` | No |
| Opening balance, liability (e.g. card owing) | DR `3100` / CR liability account | No |
| Expense | DR expense category account / CR bank, cash, wallet or card | Yes |
| Income | DR bank / CR income category account | Yes |
| **Transfer** between own accounts in the same workspace (M06-F04), incl. ATM withdrawal | DR destination / CR source | **No** |
| Transfer fee | separate line DR `5900 Bank and transfer fees` | Yes (fee only) |
| **Credit card payment** | DR card liability / CR bank | **No** (the purchases were the expenses) |
| **Loan disbursement** | DR bank / CR `2200 Loans payable (principal)` | No |
| **Loan repayment** | DR `2200` (principal) / DR interest expense / CR bank | Only the interest |
| **Refund** (M06-F06) | Reverse direction against the original category; linked to original transaction | Reduces the expense |
| **Owner capital contribution** (M03-F11) — business side | DR bank / CR `3200 Owner capital contributions` | No |
| **Owner withdrawal / distribution** (M03-F12) — business side | DR `3300 Owner drawings` / CR bank | No |
| **Reimbursement** (M02-F07, M03-F13) | Expense paid for someone else: DR `1900 Reimbursements receivable` / CR bank; settled when repaid | Not the payer's expense |
| Mixed personal/business expense (M06-F20) | Lines tagged `allocation_scope` personal/business; business share becomes a reimbursement or owner contribution in the business workspace | Each share in its own workspace |
| Adjustment | Explicit, audited, always with a reason | Depends; visible as adjustment |

## 5. Cross-workspace (internal) flows (M04-F03, M04-F05, M04-F06)

Each workspace is a separate tenant with its own books, so a flow between the owner's personal workspace and
one of their businesses is **two linked entries, one in each tenant**, sharing the same
`transactions.internal_flow_id`:

- Owner injects capital: personal DR `1800 Internal transfers in transit` (or an "investment in business"
  asset) / CR bank; business DR bank / CR `3200 Owner capital`.
- Owner withdraws: business DR `3300 Owner drawings` / CR bank; personal DR bank / CR `1800`, then cleared.
- Business-to-business transfers follow the same pattern with `1800` in both books.

Composite foreign keys mean neither entry can reference the other tenant's rows; the link is only the
shared `internal_flow_id`.

### Combined view
- The combined view (personal + businesses, or all businesses) is a **management view, not a statutory
  consolidated statement**, and is labelled so.
- It eliminates **only matched internal flows inside the chosen scope** (both legs present, same
  `internal_flow_id`, both workspaces in scope). An unmatched leg is shown, not eliminated, and flagged.
- In Checkpoint A combined totals are deliberately `null` and the UI says so; elimination is Checkpoint C.

## 6. Currencies and exchange rates (M04-F07, M05-F06, M06-F19, M25-F15)

- Each workspace has a **base (functional) currency**, default AED. Each financial account has its own
  currency.
- A line in a currency different from the base must reference an **`exchange_rate_snapshots`** row for that
  currency pair (either direction), owned by the same tenant or shared. Trigger-enforced. Base-currency lines
  must have `functional_amount = amount` and no snapshot.
- Snapshots are historical and **database-enforced immutable** (trigger `exchange_rate_snapshots_guard`,
  migration 0004): once written, `rate`, `base_currency`/`quote_currency`, `tenant_id` (scope),
  `effective_at`, and provenance (`source`, `source_reference`, `created_at`) can never be changed by an
  UPDATE. The only allowed mutation is clearing `created_by_user_id` to `NULL` (the existing user-deletion
  anonymization path). Deletion is still only blocked by the ordinary `ON DELETE no action` foreign key from
  `journal_entry_lines` — a snapshot referenced by any posted line can never be removed; an unreferenced
  snapshot can still be deleted.
- Conversion uses exact rational arithmetic (`src/lib/money/exchange.ts`) and a single explicit rounding at
  the end. The same trigger that checks a line's snapshot pair (migration 0001) also **recomputes the
  expected `functional_amount_minor`** from `amount_minor`, the snapshot's rate, and both currencies'
  minor-unit exponents — exact `NUMERIC` arithmetic, HALF_EVEN rounding matching `divideRounded`, forward or
  inverse depending on which side of the snapshot pair the line currency is on — and rejects the insert if
  the stored functional amount doesn't match exactly (migration 0004). The HALF_EVEN tie check itself never
  divides with the `NUMERIC` `/` operator (whose result scale is not guaranteed to be exact for every rate);
  it builds an exact integer numerator/denominator from the minor units and rate first, then takes the
  floor quotient and remainder via `div()`/`mod()` and compares `2 × remainder` to the denominator — the
  same integer quotient/remainder/tie-to-even approach as `divideRounded`.
- Combined views in mixed base currencies convert at a documented snapshot (Checkpoint C) and say which.
- *Assumption:* no live rate provider in Phase 1; rates are entered manually or seeded as synthetic data.

## 7. Dates and periods
- Default timezone Asia/Dubai, stored per workspace; timestamps stored as `timestamptz`; `entry_date` is the
  local accounting date.
- Fiscal year start month per workspace (1–12). Period locking (`accounting_periods`, M03-F16) is
  Checkpoint B/D.

## 8. What Checkpoint A does NOT do
No posting service, no balance or report calculation, no transaction UI. All dashboard tiles show "—" with an
explanation. No financial figure in the product is fabricated.
