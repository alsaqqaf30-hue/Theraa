import "server-only";
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { buildIcs, type IcsEvent } from "@/lib/calendar/ics";
import { validationFailed } from "../errors";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { financialAccounts, journalEntries, journalEntryLines, ledgerAccounts, transactions } from "../db/schema";
import { bnplDueBetween } from "./bnpl";
import { deadlinesBetween, occurrencesInRange, type OccurrenceView } from "./commitments";
import { dueInstallmentsBetween } from "./loans";
import { workspaceMoneySettings } from "./ledger";
import { searchTransactions, type TxnListRow } from "./ledger-ops";

/**
 * Financial calendar (M13-F01..F05). Day totals use exactly the report rule
 * (posted/reconciled, live entries, functional amounts, no transfers), so a
 * day's total reconciles with the day list and with Reports. Planned items
 * (commitments, trial/cancel deadlines) are shown as events, never as money.
 * Scope is the open workspace only: a business calendar never shows personal
 * activity.
 */

export interface CalendarFilters {
  accountId?: string;
  /** money = only posted totals; due = only planned/due events. */
  show?: "all" | "money" | "due";
  /** Filter events by state. */
  state?: "open" | "paid";
}

export interface CalendarDay {
  date: string;
  expenseMinor: bigint;
  incomeMinor: bigint;
  count: number;
  events: (OccurrenceView & { effectiveDate: string })[];
  deadlines: { commitmentId: string; name: string; type: "trial" | "cancel_by"; date: string }[];
  /** Unpaid installment and loan dues (M16-F05, M15-F07): one entry per installment. */
  dues: { source: "bnpl" | "loan"; id: string; name: string; no: number; amount: string; currency: string }[];
}

export function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** Monday-based week containing `date`. */
export function weekRange(date: string) {
  const dow = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7; // 0 = Monday
  const from = addDays(date, -dow);
  return { from, to: addDays(from, 6) };
}

export async function calendarRange(ctx: WorkspaceContext, from: string, to: string, filters: CalendarFilters = {}) {
  assertPermission(ctx, "transactions:read");
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const days = new Map<string, CalendarDay>();
  for (let d = from; d <= to; d = addDays(d, 1)) days.set(d, { date: d, expenseMinor: 0n, incomeMinor: 0n, count: 0, events: [], deadlines: [], dues: [] });

  const showMoney = filters.show !== "due" && ctx.permissions.has("reports:read");
  if (showMoney) {
    const db = getDb();
    const accountCond = filters.accountId
      ? sql`exists (select 1 from journal_entry_lines l2 join financial_accounts fa on fa.ledger_account_id = l2.ledger_account_id and fa.tenant_id = l2.tenant_id
          where l2.journal_entry_id = ${journalEntries.id} and l2.tenant_id = ${ctx.tenantId} and fa.id = ${filters.accountId})`
      : sql`true`;
    const rows = await db
      .select({
        date: journalEntries.entryDate,
        cls: ledgerAccounts.accountClass,
        total: sql<string>`sum(case when ${journalEntryLines.direction} = (case when ${ledgerAccounts.accountClass} = 'expense' then 'debit' else 'credit' end)::entry_direction then ${journalEntryLines.functionalAmountMinor} else -${journalEntryLines.functionalAmountMinor} end)::text`,
        count: sql<number>`count(distinct ${transactions.id})::int`,
      })
      .from(journalEntryLines)
      .innerJoin(journalEntries, and(eq(journalEntries.id, journalEntryLines.journalEntryId), eq(journalEntries.tenantId, journalEntryLines.tenantId)))
      .innerJoin(transactions, and(eq(transactions.id, journalEntries.transactionId), eq(transactions.tenantId, journalEntries.tenantId)))
      .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.id, journalEntryLines.ledgerAccountId), eq(ledgerAccounts.tenantId, journalEntryLines.tenantId)))
      .where(
        and(
          eq(journalEntryLines.tenantId, ctx.tenantId),
          eq(journalEntries.status, "posted"),
          isNull(journalEntries.reversalOfEntryId),
          sql`${journalEntries.finalizedAt} is not null`,
          inArray(transactions.status, ["posted", "reconciled"]),
          sql`${transactions.kind} <> 'transfer'`,
          inArray(ledgerAccounts.accountClass, ["expense", "income"]),
          sql`${journalEntryLines.categoryId} is not null`,
          gte(journalEntries.entryDate, from),
          lte(journalEntries.entryDate, to),
          accountCond,
        ),
      )
      .groupBy(journalEntries.entryDate, ledgerAccounts.accountClass);
    for (const r of rows) {
      const day = days.get(r.date);
      if (!day) continue;
      if (r.cls === "expense") day.expenseMinor += BigInt(r.total);
      else day.incomeMinor += BigInt(r.total);
      day.count += r.count;
    }
  }

  if (filters.show !== "money" && ctx.permissions.has("budgets:read")) {
    // Occurrences whose (possibly moved) date falls in range: look a little wider for moves.
    const { items } = await occurrencesInRange(ctx, addDays(from, -31), addDays(to, 31));
    for (const o of items) {
      if (filters.accountId) continue; // commitments are not tied to an account filter here
      const effectiveDate = o.movedTo ?? o.dueDate;
      if (filters.state === "open" && !["planned", "overdue", "drafted"].includes(o.state)) continue;
      if (filters.state === "paid" && o.state !== "paid") continue;
      days.get(effectiveDate)?.events.push({ ...o, effectiveDate });
    }
    if (!filters.accountId && filters.state !== "paid") for (const d of await deadlinesBetween(ctx, from, to)) days.get(d.date)?.deadlines.push(d);
  }
  if (filters.show !== "money" && !filters.accountId && filters.state !== "paid" && ctx.permissions.has("reports:read")) {
    for (const d of await bnplDueBetween(ctx, from, to)) days.get(d.dueDate)?.dues.push({ source: "bnpl", id: d.planId, name: `${d.provider}: ${d.merchant}`, no: d.no, amount: d.total, currency: d.currency });
    for (const d of await dueInstallmentsBetween(ctx, from, to, { all: true })) days.get(d.dueDate)?.dues.push({ source: "loan", id: d.loanId, name: d.counterparty, no: d.no, amount: d.payment, currency: d.currency });
  }
  const list = [...days.values()];
  return {
    from,
    to,
    today,
    currency: base,
    days: list,
    totals: { expenseMinor: list.reduce((s, d) => s + d.expenseMinor, 0n), incomeMinor: list.reduce((s, d) => s + d.incomeMinor, 0n) },
    showsMoney: showMoney,
  };
}

/** Day drill-down (M13-F03): the posted entries of that day (same rule as the day total). */
export async function calendarDay(ctx: WorkspaceContext, date: string, filters: CalendarFilters = {}): Promise<TxnListRow[]> {
  const out: TxnListRow[] = [];
  for (const status of ["posted", "reconciled"] as const) {
    for (let page = 1; page <= 5; page++) {
      const r = await searchTransactions(ctx, { from: date, to: date, status, accountId: filters.accountId, pageSize: 100, page, sort: "amount_desc" });
      out.push(...r.items.filter((x) => x.kind !== "transfer"));
      if (page >= r.pages) break;
    }
  }
  return out;
}

export async function accountsForFilter(ctx: WorkspaceContext) {
  return getDb().select({ id: financialAccounts.id, name: financialAccounts.name }).from(financialAccounts).where(and(eq(financialAccounts.tenantId, ctx.tenantId), isNull(financialAccounts.archivedAt)));
}

/**
 * M13-F08: planned events (open bills/income, trial and cancel-by dates, installment and loan dues) as an
 * ICS file. Only with explicit consent. Private (default): a neutral title only, with no names, amounts
 * or descriptions. Detailed: name and amount. Posted money and account details are never exported.
 */
export async function calendarIcs(ctx: WorkspaceContext, input: { from: string; to: string; privacy: "private" | "detailed"; consent: boolean }, stamp = new Date()) {
  if (!input.consent) throw validationFailed([{ path: ["consent"], message: "Confirm that you want to export these dates", code: "consent_required" }]);
  if (input.from > input.to) throw validationFailed([{ path: ["from"], message: "The start date must be on or before the end date", code: "invalid" }]);
  if (Number(new Date(`${input.to}T00:00:00Z`)) - Number(new Date(`${input.from}T00:00:00Z`)) > 400 * 86_400_000) throw validationFailed([{ path: ["to"], message: "Up to about 13 months at a time", code: "too_long" }]);
  const r = await calendarRange(ctx, input.from, input.to, { show: "due", state: "open" });
  const priv = input.privacy !== "detailed";
  const events: IcsEvent[] = [];
  for (const d of r.days) {
    for (const e of d.events) {
      events.push({
        uid: `c-${e.commitmentId}-${e.dueDate}@tharaa`,
        date: e.effectiveDate,
        summary: priv ? (e.kind === "income" ? "ثراء: دخل متوقع" : "ثراء: دفعة مستحقة") : `${e.name} · ${e.amount} ${e.currency}`,
        description: priv ? null : e.kind === "income" ? "دخل متوقع (غير مرحّل)" : "دفعة مستحقة (غير مرحّلة)",
      });
    }
    for (const dl of d.deadlines) {
      events.push({ uid: `d-${dl.commitmentId}-${dl.type}-${dl.date}@tharaa`, date: dl.date, summary: priv ? "ثراء: موعد اشتراك" : `${dl.name} · ${dl.type === "trial" ? "نهاية التجربة" : "آخر موعد للإلغاء"}` });
    }
    for (const du of d.dues) {
      events.push({ uid: `${du.source}-${du.id}-${du.no}@tharaa`, date: d.date, summary: priv ? "ثراء: قسط مستحق" : `${du.name} #${du.no} · ${du.amount} ${du.currency}` });
    }
  }
  return { body: buildIcs("ثراء", events, stamp), count: events.length };
}
