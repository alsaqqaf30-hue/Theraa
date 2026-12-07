import "server-only";
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { addDays } from "@/lib/capture/parse";
import { normMerchant, phraseIn } from "@/lib/capture/merchant";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { assets, financialAccounts, goalAllocations, merchantAliases, merchants, reportViews } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { netWorth } from "./assets";
import { listBudgets } from "./budgets";
import { workspaceMoneySettings } from "./ledger";

/**
 * Reports and analytics (M22). Everything is read from the ledger with the same
 * rule as the main report: posted/reconciled entries, finalized, not reversals,
 * expense/income lines that carry a category, transfers excluded. Amounts are the
 * stored functional (base-currency) amounts.
 *
 * Definitions used across reports:
 *  - monthly average = period total ÷ number of calendar months the range touches (stated with the figure);
 *  - % change = (new − old) ÷ old; N/A when old ≤ 0 (the absolute change is still shown);
 *  - expense ratio = expense ÷ income; N/A when income is 0;
 *  - daily average = total ÷ number of days in the range (inclusive); weekend = Saturday and Sunday.
 */

const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const invalid = (path: string, message: string) => validationFailed([{ path: [path], message, code: "invalid" }]);
const roundDiv = (a: bigint, b: bigint) => (b === 0n ? 0n : a >= 0n ? (a * 2n + b) / (2n * b) : -((-a * 2n + b) / (2n * b)));

export function monthsInRange(from: string, to: string) {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const end = to.slice(0, 7);
  for (;;) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    out.push(key);
    if (key >= end || out.length > 240) break;
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}
export const daysInRange = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
function lastDay(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Relative change in basis points; null (N/A) when the baseline is zero or negative. */
export function pctChange(oldMinor: bigint, newMinor: bigint): string | null {
  if (oldMinor <= 0n) return null;
  return (Number(roundDiv((newMinor - oldMinor) * 10000n, oldMinor)) / 100).toFixed(2);
}
export function ratio(num: bigint, den: bigint): string | null {
  if (den <= 0n) return null;
  return (Number(roundDiv(num * 10000n, den)) / 100).toFixed(2);
}

function validRange(from: string, to: string) {
  if (from > to) throw invalid("from", "The start date must be on or before the end date");
  if (daysInRange(from, to) > 7320) throw invalid("from", "Choose twenty years or less");
}

interface Line {
  transactionId: string;
  date: string;
  cls: "income" | "expense";
  categoryId: string;
  nameAr: string;
  nameEn: string;
  minor: bigint;
}

async function lines(ctx: WorkspaceContext, from: string, to: string): Promise<Line[]> {
  const rows = (await getDb().execute(sql`
    select t.id as transaction_id, e.entry_date::text as date, la.account_class as cls, l.category_id, c.name_ar, c.name_en,
      sum(case when l.direction = (case when la.account_class = 'expense' then 'debit' else 'credit' end)::entry_direction then l.functional_amount_minor else -l.functional_amount_minor end)::text as total
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
    join categories c on c.id = l.category_id and c.tenant_id = l.tenant_id
    where l.tenant_id = ${ctx.tenantId} and e.status = 'posted' and e.reversal_of_entry_id is null and e.finalized_at is not null
      and t.status in ('posted', 'reconciled') and t.kind <> 'transfer' and la.account_class in ('expense', 'income')
      and e.entry_date >= ${from} and e.entry_date <= ${to}
    group by t.id, e.entry_date, la.account_class, l.category_id, c.name_ar, c.name_en`)) as unknown as {
    transaction_id: string; date: string; cls: "income" | "expense"; category_id: string; name_ar: string; name_en: string; total: string;
  }[];
  return rows.map((r) => ({ transactionId: r.transaction_id, date: r.date, cls: r.cls, categoryId: r.category_id, nameAr: r.name_ar, nameEn: r.name_en, minor: BigInt(r.total) }));
}

// ------------------------------------------------------------------ F01-F04, F08, F10, F12

export async function analytics(ctx: WorkspaceContext, from: string, to: string) {
  assertPermission(ctx, "reports:read");
  validRange(from, to);
  const { base } = await workspaceMoneySettings(ctx);
  const ls = await lines(ctx, from, to);
  const months = monthsInRange(from, to);
  const nMonths = BigInt(months.length);
  const nDays = daysInRange(from, to);
  const sum = (cls: string, f: (l: Line) => boolean = () => true) => ls.filter((l) => l.cls === cls && f(l)).reduce((s, l) => s + l.minor, 0n);
  const income = sum("income");
  const expense = sum("expense");
  const byCategory = (cls: "income" | "expense") => {
    const m = new Map<string, { nameAr: string; nameEn: string; minor: bigint; count: Set<string> }>();
    for (const l of ls.filter((x) => x.cls === cls)) {
      const r = m.get(l.categoryId) ?? { nameAr: l.nameAr, nameEn: l.nameEn, minor: 0n, count: new Set() };
      r.minor += l.minor;
      r.count.add(l.transactionId);
      m.set(l.categoryId, r);
    }
    const total = cls === "income" ? income : expense;
    return [...m.entries()]
      .map(([categoryId, r]) => ({ categoryId, nameAr: r.nameAr, nameEn: r.nameEn, total: dec(r.minor, base), totalMinor: r.minor, monthlyAverage: dec(roundDiv(r.minor, nMonths), base), share: ratio(r.minor, total), count: r.count.size }))
      .sort((a, b) => (b.totalMinor > a.totalMinor ? 1 : b.totalMinor < a.totalMinor ? -1 : 0));
  };
  // F08: every month in the range, zero months included.
  const monthly = months.map((m) => {
    const inc = sum("income", (l) => l.date.startsWith(m));
    const exp = sum("expense", (l) => l.date.startsWith(m));
    return { month: m, income: dec(inc, base), expense: dec(exp, base), savings: dec(inc - exp, base), incomeMinor: inc, expenseMinor: exp };
  });
  // F03: actual goal contributions in the range, shown apart (they are not expenses).
  const [g] = await getDb()
    .select({ s: sql<string>`coalesce(sum(${goalAllocations.amountMinor}), 0)::text` })
    .from(goalAllocations)
    .where(and(eq(goalAllocations.tenantId, ctx.tenantId), gte(goalAllocations.allocatedOn, from), lte(goalAllocations.allocatedOn, to)));
  // F12: per-day average and weekday/weekend split with explicit day counts.
  let weekendDays = 0;
  for (let i = 0; i < nDays; i++) {
    const wd = new Date(`${addDays(from, i)}T00:00:00Z`).getUTCDay();
    if (wd === 0 || wd === 6) weekendDays++;
  }
  const isWeekend = (d: string) => [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
  const weekendExp = sum("expense", (l) => isWeekend(l.date));
  const byWeekday = Array.from({ length: 7 }, (_, wd) => dec(sum("expense", (l) => new Date(`${l.date}T00:00:00Z`).getUTCDay() === wd), base));
  // F09: income → each expense category → surplus.
  const expCats = byCategory("expense");
  let running = income;
  const waterfall = [{ label: "income", nameAr: "الدخل", nameEn: "Income", amount: dec(income, base), runningTotal: dec(income, base) }];
  for (const c of expCats) {
    running -= c.totalMinor;
    waterfall.push({ label: "expense", nameAr: c.nameAr, nameEn: c.nameEn, amount: dec(-c.totalMinor, base), runningTotal: dec(running, base) });
  }
  waterfall.push({ label: "surplus", nameAr: "الفائض", nameEn: "Surplus", amount: dec(income - expense, base), runningTotal: dec(income - expense, base) });
  return {
    from, to, currency: base, months: months.length, days: nDays,
    income: dec(income, base), expense: dec(expense, base), incomeMinor: income, expenseMinor: expense,
    surplus: dec(income - expense, base), surplusMinor: income - expense,
    goalContributions: dec(BigInt(g?.s ?? "0"), base),
    expenseRatio: ratio(expense, income),
    savingsRate: ratio(income - expense, income),
    incomeMonthlyAverage: dec(roundDiv(income, nMonths), base),
    expenseMonthlyAverage: dec(roundDiv(expense, nMonths), base),
    incomeByCategory: byCategory("income"),
    expenseByCategory: expCats,
    monthly,
    daily: {
      days: nDays, average: dec(roundDiv(expense, BigInt(nDays)), base),
      weekdayDays: nDays - weekendDays, weekdayAverage: dec(roundDiv(expense - weekendExp, BigInt(Math.max(1, nDays - weekendDays))), base),
      weekendDays, weekendAverage: weekendDays ? dec(roundDiv(weekendExp, BigInt(weekendDays)), base) : null,
      byWeekday,
    },
    waterfall,
  };
}

// ------------------------------------------------------------------ F05/F06

export async function comparePeriods(ctx: WorkspaceContext, a: { from: string; to: string }, b: { from: string; to: string }) {
  const [A, B] = await Promise.all([analytics(ctx, a.from, a.to), analytics(ctx, b.from, b.to)]);
  const cur = A.currency;
  const keyed = (xs: typeof A.expenseByCategory) => new Map(xs.map((x) => [x.categoryId, x]));
  const cmp = (cls: "income" | "expense") => {
    const ma = keyed(cls === "income" ? A.incomeByCategory : A.expenseByCategory);
    const mb = keyed(cls === "income" ? B.incomeByCategory : B.expenseByCategory);
    return [...new Set([...ma.keys(), ...mb.keys()])].map((id) => {
      const x = ma.get(id);
      const y = mb.get(id);
      const va = x?.totalMinor ?? 0n;
      const vb = y?.totalMinor ?? 0n;
      return { categoryId: id, nameAr: (x ?? y)!.nameAr, nameEn: (x ?? y)!.nameEn, a: dec(va, cur), b: dec(vb, cur), change: dec(vb - va, cur), changePercent: pctChange(va, vb) };
    });
  };
  const row = (va: bigint, vb: bigint) => ({ a: dec(va, cur), b: dec(vb, cur), change: dec(vb - va, cur), changePercent: pctChange(va, vb) });
  return {
    currency: cur,
    a: { from: a.from, to: a.to, months: A.months },
    b: { from: b.from, to: b.to, months: B.months },
    income: row(A.incomeMinor, B.incomeMinor),
    expense: row(A.expenseMinor, B.expenseMinor),
    surplus: row(A.surplusMinor, B.surplusMinor),
    monthlyAverage: { expense: { a: A.expenseMonthlyAverage, b: B.expenseMonthlyAverage }, income: { a: A.incomeMonthlyAverage, b: B.incomeMonthlyAverage } },
    expenseByCategory: cmp("expense"),
    incomeByCategory: cmp("income"),
  };
}

// ------------------------------------------------------------------ F07

export async function budgetVariance(ctx: WorkspaceContext, month: string) {
  assertPermission(ctx, "reports:read");
  if (!/^\d{4}-\d{2}$/.test(month)) throw invalid("month", "Use YYYY-MM");
  const { base } = await workspaceMoneySettings(ctx);
  const bs = await listBudgets(ctx, month);
  let target = 0n;
  let actual = 0n;
  const rows = bs.map((b) => {
    target += b.budgetMinor;
    actual += b.spentMinor;
    return { categoryId: b.categoryId, nameAr: b.categoryNameAr, nameEn: b.categoryNameEn, target: dec(b.budgetMinor, base), actual: dec(b.spentMinor, base), variance: dec(b.spentMinor - b.budgetMinor, base), variancePercent: pctChange(b.budgetMinor, b.spentMinor), utilization: ratio(b.spentMinor, b.budgetMinor) };
  });
  return {
    month, currency: base, rows,
    total: { target: dec(target, base), actual: dec(actual, base), variance: dec(actual - target, base), variancePercent: pctChange(target, actual), utilization: ratio(actual, target) },
    note: "الفرق = الفعلي − المستهدف. نسبة الفرق = الفرق ÷ المستهدف. الاستخدام = الفعلي ÷ المستهدف.",
  };
}

// ------------------------------------------------------------------ F15 (tags as jobs / cost centres)

export async function tagReport(ctx: WorkspaceContext, from: string, to: string) {
  assertPermission(ctx, "reports:read");
  validRange(from, to);
  const { base } = await workspaceMoneySettings(ctx);
  const ls = await lines(ctx, from, to);
  const tags = (await getDb().execute(sql`select transaction_id, tag from transaction_tags where tenant_id = ${ctx.tenantId}`)) as unknown as { transaction_id: string; tag: string }[];
  const byTxn = new Map<string, string[]>();
  for (const t of tags) byTxn.set(t.transaction_id, [...(byTxn.get(t.transaction_id) ?? []), t.tag]);
  const rows = new Map<string, { revenue: bigint; costs: bigint }>();
  let multiTagged = 0;
  const seenMulti = new Set<string>();
  for (const l of ls) {
    const ts = byTxn.get(l.transactionId) ?? [];
    // A transaction with several tags is assigned to the first tag (alphabetical) so totals still reconcile.
    if (ts.length > 1 && !seenMulti.has(l.transactionId)) {
      seenMulti.add(l.transactionId);
      multiTagged++;
    }
    const key = ts.length ? [...ts].sort()[0] : "";
    const r = rows.get(key) ?? { revenue: 0n, costs: 0n };
    if (l.cls === "income") r.revenue += l.minor;
    else r.costs += l.minor;
    rows.set(key, r);
  }
  const out = [...rows.entries()].map(([tag, r]) => ({ tag: tag || null, revenue: dec(r.revenue, base), costs: dec(r.costs, base), margin: dec(r.revenue - r.costs, base), marginPercent: ratio(r.revenue - r.costs, r.revenue) }));
  const totalRev = [...rows.values()].reduce((s, r) => s + r.revenue, 0n);
  const totalCost = [...rows.values()].reduce((s, r) => s + r.costs, 0n);
  return { from, to, currency: base, rows: out.sort((a, b) => (a.tag === null ? 1 : b.tag === null ? -1 : a.tag.localeCompare(b.tag))), total: { revenue: dec(totalRev, base), costs: dec(totalCost, base), margin: dec(totalRev - totalCost, base) }, multiTagged };
}

// ------------------------------------------------------------------ F11 merchant report

/**
 * M22-F11: merchants ranked by net spending in the range. A transaction belongs to the directory
 * merchant whose spelling matches its description (longest spelling wins, as in capture); one with no
 * directory match is grouped by its normalised description and marked unlisted. Refunds count against
 * the merchant of the expense they refund. Net = expenses − refunds (functional amounts); count = expense
 * transactions. Every raw description stays listed with its own count, so merged spellings are traceable.
 * Rows add up to the report's total expense.
 */
export async function merchantReport(ctx: WorkspaceContext, from: string, to: string, opts: { limit?: number } = {}) {
  assertPermission(ctx, "reports:read");
  validRange(from, to);
  const { base } = await workspaceMoneySettings(ctx);
  const db = getDb();
  const ls = (await lines(ctx, from, to)).filter((l) => l.cls === "expense");
  const ids = [...new Set(ls.map((l) => l.transactionId))];
  const info = new Map<string, { kind: string; description: string | null; origDescription: string | null }>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = (await db.execute(sql`
      select t.id, t.kind, t.description, o.description as orig_description
      from transactions t left join transactions o on o.id = t.reverses_transaction_id and o.tenant_id = t.tenant_id
      where t.tenant_id = ${ctx.tenantId} and t.id in (${sql.join(chunk.map((id) => sql`${id}`), sql`, `)})`)) as unknown as { id: string; kind: string; description: string | null; orig_description: string | null }[];
    for (const r of rows) info.set(r.id, { kind: r.kind, description: r.description, origDescription: r.orig_description });
  }
  const als = await db.select({ merchantId: merchantAliases.merchantId, n: merchantAliases.aliasNorm }).from(merchantAliases).where(eq(merchantAliases.tenantId, ctx.tenantId));
  const names = new Map((await db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.tenantId, ctx.tenantId))).map((m) => [m.id, m.name]));
  const showText = ctx.permissions.has("transactions:read");
  interface Row { key: string; merchantId: string | null; name: string; gross: bigint; refunds: bigint; count: bigint; refundCount: number; txns: Set<string>; spellings: Map<string, number> }
  const rows = new Map<string, Row>();
  for (const l of ls) {
    const t = info.get(l.transactionId);
    const isRefund = t?.kind === "refund";
    const text = (isRefund ? t?.origDescription ?? t?.description : t?.description)?.trim() || "";
    const n = text ? normMerchant(text) : "";
    const hit = n ? als.filter((a) => phraseIn(n, a.n)).sort((a, b) => b.n.length - a.n.length)[0] : undefined;
    const key = hit ? `m:${hit.merchantId}` : n ? `u:${n}` : "none";
    const r = rows.get(key) ?? { key, merchantId: hit?.merchantId ?? null, name: hit ? names.get(hit.merchantId) ?? n : n || "—", gross: 0n, refunds: 0n, count: 0n, refundCount: 0, txns: new Set<string>(), spellings: new Map() };
    if (isRefund || l.minor < 0n) {
      r.refunds += l.minor < 0n ? -l.minor : l.minor;
      if (isRefund && !r.txns.has(l.transactionId)) r.refundCount++;
    } else {
      r.gross += l.minor;
      if (!r.txns.has(l.transactionId)) {
        r.count++;
        if (text) r.spellings.set(text, (r.spellings.get(text) ?? 0) + 1);
      }
    }
    r.txns.add(l.transactionId);
    rows.set(key, r);
  }
  const total = ls.reduce((s, l) => s + l.minor, 0n);
  const sorted = [...rows.values()].sort((a, b) => Number(b.gross - b.refunds - (a.gross - a.refunds)) || Number(b.count - a.count) || a.name.localeCompare(b.name));
  const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
  return {
    from,
    to,
    currency: base,
    basis: "مصروفات مرحّلة ومطابقة فقط بالمبالغ الوظيفية؛ الاسترداد يُخصم من التاجر الأصلي؛ التحويلات والمسودات مستبعدة",
    total: dec(total, base),
    merchants: sorted.length,
    rows: sorted.slice(0, limit).map((r, i) => ({
      rank: i + 1,
      merchantId: r.merchantId,
      name: r.key === "none" ? null : r.merchantId ? r.name : [...r.spellings.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? r.name,
      listed: r.merchantId !== null,
      net: dec(r.gross - r.refunds, base),
      gross: dec(r.gross, base),
      refunds: dec(r.refunds, base),
      count: Number(r.count),
      refundCount: r.refundCount,
      average: r.count > 0n ? dec(roundDiv(r.gross, r.count), base) : null,
      sharePercent: ratio(r.gross - r.refunds, total),
      spellings: showText ? [...r.spellings.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([text, count]) => ({ text, count })) : [],
    })),
    otherRows: Math.max(0, sorted.length - limit),
  };
}

// ------------------------------------------------------------------ F13 cash flow statement

/**
 * Cash = bank, cash, wallet and investment-account balances. Each journal entry that moves cash is
 * classified by its other lines: investing (an asset 14xx, money lent 17xx, a جمعية 16xx), financing
 * (a liability other than payables/VAT: loans, instalments, credit cards), otherwise operating.
 * Moves between two cash accounts cancel out. Opening + movements = closing by construction.
 */
export async function cashFlowStatement(ctx: WorkspaceContext, from: string, to: string) {
  assertPermission(ctx, "reports:read");
  validRange(from, to);
  const { base } = await workspaceMoneySettings(ctx);
  const db = getDb();
  const fin = await db.select({ la: financialAccounts.ledgerAccountId, kind: financialAccounts.kind }).from(financialAccounts).where(eq(financialAccounts.tenantId, ctx.tenantId));
  const cashIds = fin.filter((f) => f.kind !== "credit_card" && f.kind !== "loan").map((f) => f.la);
  const assetLedgers = new Set((await db.select({ la: assets.ledgerAccountId }).from(assets).where(eq(assets.tenantId, ctx.tenantId))).map((a) => a.la));
  const balanceAt = async (date: string) => {
    if (!cashIds.length) return 0n;
    const [r] = (await db.execute(sql`
      select coalesce(sum(case when l.direction = 'debit' then l.functional_amount_minor else -l.functional_amount_minor end), 0)::text as s
      from journal_entry_lines l join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
      where l.tenant_id = ${ctx.tenantId} and e.finalized_at is not null and e.entry_date <= ${date}
        and l.ledger_account_id in (${sql.join(cashIds.map((id) => sql`${id}`), sql`, `)})`)) as unknown as { s: string }[];
    return BigInt(r.s);
  };
  const opening = await balanceAt(addDays(from, -1));
  const closing = await balanceAt(to);
  const rows = cashIds.length
    ? ((await db.execute(sql`
      select e.id as entry_id, l.ledger_account_id, la.account_class, la.code, la.system_key,
        sum(case when l.direction = 'debit' then l.functional_amount_minor else -l.functional_amount_minor end)::text as net
      from journal_entry_lines l
      join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
      join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
      where l.tenant_id = ${ctx.tenantId} and e.finalized_at is not null and e.entry_date >= ${from} and e.entry_date <= ${to}
        and e.id in (select l2.journal_entry_id from journal_entry_lines l2 where l2.tenant_id = ${ctx.tenantId}
          and l2.ledger_account_id in (${sql.join(cashIds.map((id) => sql`${id}`), sql`, `)}))
      group by e.id, l.ledger_account_id, la.account_class, la.code, la.system_key`)) as unknown as { entry_id: string; ledger_account_id: string; account_class: string; code: string; system_key: string | null; net: string }[])
    : [];
  const cashSet = new Set(cashIds);
  const byEntry = new Map<string, typeof rows>();
  for (const r of rows) byEntry.set(r.entry_id, [...(byEntry.get(r.entry_id) ?? []), r]);
  const totals = { operating: 0n, investing: 0n, financing: 0n, setup: 0n };
  for (const ls of byEntry.values()) {
    const cash = ls.filter((l) => cashSet.has(l.ledger_account_id)).reduce((s, l) => s + BigInt(l.net), 0n);
    if (cash === 0n) continue;
    const others = ls.filter((l) => !cashSet.has(l.ledger_account_id));
    const investing = others.some((l) => assetLedgers.has(l.ledger_account_id) || /^1[67]\d\d$/.test(l.code));
    const financing = others.some((l) => l.account_class === "liability" && !["accounts_payable", "vat_payable"].includes(l.system_key ?? ""));
    // Opening balances typed in when an account is created (against opening equity) are shown on their own line.
    const setup = others.length > 0 && others.every((l) => l.account_class === "equity");
    totals[setup ? "setup" : investing ? "investing" : financing ? "financing" : "operating"] += cash;
  }
  const net = totals.operating + totals.investing + totals.financing + totals.setup;
  return {
    from, to, currency: base,
    opening: dec(opening, base), operating: dec(totals.operating, base), investing: dec(totals.investing, base), financing: dec(totals.financing, base), openingBalancesEntered: dec(totals.setup, base),
    netChange: dec(net, base), closing: dec(closing, base), reconciles: opening + net === closing,
    note: "النقد = الحسابات البنكية والنقدية والمحافظ وحسابات الاستثمار. التمويل = القروض والتقسيط وسداد البطاقات. الاستثمار = شراء وبيع الأصول والسلف.",
  };
}

// ------------------------------------------------------------------ F14 / F16

export async function netWorthHistory(ctx: WorkspaceContext, from: string, to: string) {
  assertPermission(ctx, "reports:read");
  validRange(from, to);
  const months = monthsInRange(from, to).slice(-24);
  const points = [];
  for (const m of months) {
    const date = lastDay(m) < to ? lastDay(m) : to;
    const nw = await netWorth(ctx, date);
    const totalAssets = nw.netWorthMinor + nw.liabilitiesMinor;
    points.push({ date, netWorth: nw.netWorth, assets: dec(totalAssets, nw.currency), liabilities: nw.liabilities, staleValuations: nw.assets.filter((a) => a.stale).length, atCost: nw.assets.filter((a) => a.basis === "cost").length });
  }
  return { from, to, points };
}

export async function balanceSheetComparison(ctx: WorkspaceContext, a: string, b: string) {
  assertPermission(ctx, "reports:read");
  if (a > b) throw invalid("a", "The first date must be on or before the second");
  const { base } = await workspaceMoneySettings(ctx);
  const at = async (date: string) => {
    const rows = (await getDb().execute(sql`
      select la.id, la.code, la.name_ar, la.name_en, la.account_class,
        sum(case when l.direction = 'debit' then l.functional_amount_minor else -l.functional_amount_minor end)::text as net
      from journal_entry_lines l
      join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
      join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
      where l.tenant_id = ${ctx.tenantId} and e.finalized_at is not null and e.entry_date <= ${date}
      group by la.id, la.code, la.name_ar, la.name_en, la.account_class`)) as unknown as { id: string; code: string; name_ar: string; name_en: string; account_class: string; net: string }[];
    return rows;
  };
  const [ra, rb] = await Promise.all([at(a), at(b)]);
  const accounts = new Map<string, { code: string; nameAr: string; nameEn: string; cls: string; a: bigint; b: bigint }>();
  for (const [rows, k] of [[ra, "a"], [rb, "b"]] as const) {
    for (const r of rows) {
      const x = accounts.get(r.id) ?? { code: r.code, nameAr: r.name_ar, nameEn: r.name_en, cls: r.account_class, a: 0n, b: 0n };
      x[k] = BigInt(r.net);
      accounts.set(r.id, x);
    }
  }
  const section = (cls: string, sign: bigint) => {
    const xs = [...accounts.values()].filter((x) => x.cls === cls && (x.a !== 0n || x.b !== 0n)).sort((p, q) => p.code.localeCompare(q.code));
    const ta = xs.reduce((s, x) => s + x.a * sign, 0n);
    const tb = xs.reduce((s, x) => s + x.b * sign, 0n);
    return { rows: xs.map((x) => ({ code: x.code, nameAr: x.nameAr, nameEn: x.nameEn, a: dec(x.a * sign, base), b: dec(x.b * sign, base), change: dec((x.b - x.a) * sign, base) })), a: ta, b: tb };
  };
  const assetsS = section("asset", 1n);
  const liab = section("liability", -1n);
  const eq_ = section("equity", -1n);
  // Accumulated income − expense up to each date, shown inside equity.
  const earn = (k: "a" | "b") => [...accounts.values()].filter((x) => x.cls === "income" || x.cls === "expense").reduce((s, x) => s - x[k], 0n);
  const ea = earn("a");
  const eb = earn("b");
  const fmt = (s: { a: bigint; b: bigint }) => ({ a: dec(s.a, base), b: dec(s.b, base), change: dec(s.b - s.a, base) });
  return {
    a, b, currency: base,
    assets: { rows: assetsS.rows, ...fmt(assetsS) },
    liabilities: { rows: liab.rows, ...fmt(liab) },
    equity: { rows: eq_.rows, earnings: fmt({ a: ea, b: eb }), ...fmt({ a: eq_.a + ea, b: eq_.b + eb }) },
    balanced: assetsS.a === liab.a + eq_.a + ea && assetsS.b === liab.b + eq_.b + eb,
    note: "بالتكلفة الدفترية (بدون إعادة تقييم الأصول). صافي الثروة بالقيمة السوقية في صفحة الأصول.",
  };
}

// ------------------------------------------------------------------ F17 CSV export

const csvCell = (v: string | number | null | undefined) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function exportCsv(ctx: WorkspaceContext, from: string, to: string, workspaceName: string) {
  assertPermission(ctx, "reports:read");
  assertPermission(ctx, "data:export");
  const r = await analytics(ctx, from, to);
  const out: (string | number | null)[][] = [
    ["THARAA report"],
    ["workspace", workspaceName],
    ["period", `${from} to ${to}`],
    ["currency", r.currency],
    ["basis", "Posted and reconciled ledger entries; transfers excluded; base-currency amounts"],
    [],
    ["section", "category", "total", "monthly_average", "share_percent", "transactions"],
    ...r.incomeByCategory.map((c) => ["income", c.nameAr, c.total, c.monthlyAverage, c.share, c.count]),
    ...r.expenseByCategory.map((c) => ["expense", c.nameAr, c.total, c.monthlyAverage, c.share, c.count]),
    [],
    ["month", "income", "expense", "savings"],
    ...r.monthly.map((m) => [m.month, m.income, m.expense, m.savings]),
    [],
    ["total_income", r.income],
    ["total_expense", r.expense],
    ["surplus", r.surplus],
    ["expense_ratio_percent", r.expenseRatio ?? "N/A"],
  ];
  return "﻿" + out.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// ------------------------------------------------------------------ F18 saved views

const ALLOWED = ["from", "to", "compareFrom", "compareTo", "month", "asOfA", "asOfB"] as const;

export async function listViews(ctx: WorkspaceContext) {
  assertPermission(ctx, "reports:read");
  return getDb().select().from(reportViews).where(and(eq(reportViews.tenantId, ctx.tenantId), eq(reportViews.userId, ctx.userId))).orderBy(asc(reportViews.name));
}

export async function saveView(ctx: WorkspaceContext, input: { name: string; params: Record<string, string> }, request?: RequestMeta) {
  assertPermission(ctx, "reports:read");
  const params: Record<string, string> = {};
  for (const k of ALLOWED) {
    const v = input.params[k];
    if (v == null || v === "") continue;
    if (!/^\d{4}-\d{2}(-\d{2})?$/.test(v)) throw invalid(`params.${k}`, "Dates only");
    params[k] = v;
  }
  try {
    const [v] = await getDb().insert(reportViews).values({ tenantId: ctx.tenantId, userId: ctx.userId, name: input.name.trim(), params }).returning();
    await recordAudit(getDb(), { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "report_view.saved", entityType: "report_view", entityId: v.id, after: { name: v.name, params }, request });
    return v;
  } catch (e) {
    if (String((e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code) === "23505") throw conflict("A view with this name already exists");
    throw e;
  }
}

export async function deleteView(ctx: WorkspaceContext, id: string) {
  const r = await getDb().delete(reportViews).where(and(eq(reportViews.id, id), eq(reportViews.tenantId, ctx.tenantId), eq(reportViews.userId, ctx.userId))).returning({ id: reportViews.id });
  if (!r.length) throw notFound("View not found");
  return { deleted: true };
}
