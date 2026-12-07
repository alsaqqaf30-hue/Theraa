import "server-only";
import { and, eq, gte, sql } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { goalAllocations } from "../db/schema";
import { validationFailed } from "../errors";
import { listCards } from "./cards";
import { buildForecast, HORIZONS } from "./forecast";
import { listGoals } from "./goals";
import { parseAmountMinor, periodSummary, workspaceMoneySettings } from "./ledger";
import { addMonths, listLoans, parseRateBp, simulatePayoff } from "./loans";

/**
 * Advisory guidance (M10-F12 / F13 / F14). Every figure comes from records the app already
 * holds (forecast, loans, cards, goals); nothing here posts, moves money or changes a goal.
 * The same functions back the app pages and the AI agent's read tools, so both show the
 * same numbers and the same stated assumptions.
 */

const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const abs = (n: bigint) => (n < 0n ? -n : n);
const ceilDiv = (a: bigint, b: bigint) => (a <= 0n ? 0n : (a + b - 1n) / b);
const SOURCE_AR: Record<string, string> = { commitment: "التزام", loan: "قرض", bnpl: "تقسيط", card: "بطاقة", invoice: "فاتورة مبيعات", bill: "فاتورة مشتريات", estimate: "تقدير", what_if: "افتراض" };

// ------------------------------------------------------------------ M10-F12 cash-flow warning

/**
 * Explains the forecast's first shortfall (balance below the reserve): when, by how much, and
 * which scheduled items cause it, each with its own amount and date as the forecast holds it.
 * With no shortfall it says so and gives the lowest point instead.
 */
export async function cashflowWarning(ctx: WorkspaceContext, opts: { horizon?: keyof typeof HORIZONS | null; scenarioId?: string | null } = {}) {
  const f = await buildForecast(ctx, { horizon: opts.horizon ?? "d30", scenarioId: opts.scenarioId ?? null });
  const cur = f.currency;
  const assumptions = [
    `الرصيد الافتتاحي ${f.opening} ${cur} = أرصدة الحسابات النقدية والبنكية والمحافظ اليوم`,
    `حد الأمان (الاحتياطي) ${f.reserve} ${cur}`,
    `السيناريو: ${f.scenario}`,
    "البنود المجدولة فقط: الالتزامات والأقساط وفواتير البطاقات والفواتير المفتوحة، والتقديرات إن أُدخلت",
    ...(f.excluded.length ? [`مستبعد لاختلاف العملة: ${f.excluded.join("، ")}`] : []),
  ];
  const view = (i: (typeof f.items)[number]) => ({ date: i.date, source: i.source, label: i.label, amount: dec(abs(i.amountMinor), cur), direction: i.amountMinor < 0n ? ("out" as const) : ("in" as const), status: i.status, overdue: !!i.overdue });
  if (!f.shortfall) {
    return {
      status: "ok" as const,
      currency: cur,
      from: f.today,
      to: f.end,
      opening: f.opening,
      reserve: f.reserve,
      lowest: f.minimum,
      shortfall: null,
      causes: [],
      inflowsBefore: [],
      summaryAr: `لا يوجد عجز متوقع حتى ${f.end}. أدنى رصيد متوقع ${f.minimum.balance} ${cur} في ${f.minimum.date}.`,
      summaryEn: `No shortfall expected through ${f.end}. Lowest projected balance ${f.minimum.balance} ${cur} on ${f.minimum.date}.`,
      assumptions,
    };
  }
  const sf = f.shortfall;
  const upTo = f.items.filter((i) => i.date <= sf.date);
  const outs = upTo.filter((i) => i.amountMinor < 0n).sort((a, b) => Number(a.amountMinor - b.amountMinor) || a.date.localeCompare(b.date));
  const ins = upTo.filter((i) => i.amountMinor > 0n);
  const outTotal = outs.reduce((s, i) => s - i.amountMinor, 0n);
  const inTotal = ins.reduce((s, i) => s + i.amountMinor, 0n);
  const top = outs.slice(0, 5);
  const list = top.map((i) => `${i.label} ${dec(-i.amountMinor, cur)} (${SOURCE_AR[i.source] ?? i.source}، ${i.date}${i.overdue ? "، متأخر" : ""})`).join("؛ ");
  const listEn = top.map((i) => `${i.label} ${dec(-i.amountMinor, cur)} (${i.source}, ${i.date}${i.overdue ? ", overdue" : ""})`).join("; ");
  return {
    status: "shortfall" as const,
    currency: cur,
    from: f.today,
    to: f.end,
    opening: f.opening,
    reserve: f.reserve,
    lowest: f.minimum,
    shortfall: sf,
    outflowsBefore: dec(outTotal, cur),
    inflowsBeforeTotal: dec(inTotal, cur),
    causes: outs.map(view),
    inflowsBefore: ins.map(view),
    summaryAr:
      `يتوقع أن ينخفض الرصيد إلى ${sf.balance} ${cur} في ${sf.date}، أي أقل من حد الأمان بمقدار ${sf.deficit} ${cur}. ` +
      `من اليوم حتى ذلك التاريخ: خروج مجدول ${dec(outTotal, cur)} مقابل دخول ${dec(inTotal, cur)} ورصيد افتتاحي ${f.opening}. ` +
      (list ? `أكبر البنود: ${list}.` : ""),
    summaryEn:
      `Balance is projected to fall to ${sf.balance} ${cur} on ${sf.date}, ${sf.deficit} below the reserve. ` +
      `From today to then: scheduled out ${dec(outTotal, cur)} vs in ${dec(inTotal, cur)} with opening ${f.opening}. ` +
      (listEn ? `Largest items: ${listEn}.` : ""),
    assumptions,
  };
}

// ------------------------------------------------------------------ M10-F13 debt payoff guidance

export interface DebtGuidanceInput {
  monthlyBudget: string;
  /** Annual rate in percent per debt id (loan or card), used where the app has no rate or to override it. */
  rates?: Record<string, string> | null;
}

/**
 * Snowball vs avalanche over borrowed loans and credit cards in the base currency. Rates come from the
 * loan record or from `rates`; a debt with no rate (cards never store one; a loan at 0% may be a
 * missing rate) is listed in missingRates and simulated at the rate shown (0% if none), so the
 * estimate is reproducible but may understate interest. Card minimum = the latest statement's minimum
 * due, or 5% of the balance when there is no statement (stated).
 */
export async function debtGuidance(ctx: WorkspaceContext, input: DebtGuidanceInput) {
  assertPermission(ctx, "reports:read");
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const rates = input.rates ?? {};
  const rateOf = (id: string): number | null => {
    const r = rates[id];
    if (r === undefined || r === null || String(r).trim() === "") return null;
    try {
      return parseRateBp(String(r));
    } catch {
      throw invalid(`rates.${id}`, "Enter the annual rate as a percentage between 0 and 100");
    }
  };
  type Debt = { id: string; type: "loan" | "card"; name: string; balanceMinor: bigint; rateBp: number; rateSource: "record" | "entered" | "missing"; minMinor: bigint; minSource: string };
  const debts: Debt[] = [];
  const excluded: { id: string; name: string; currency: string }[] = [];
  for (const l of await listLoans(ctx)) {
    if (l.direction !== "borrowed" || l.state !== "active" || l.outstandingMinor <= 0n) continue;
    if (l.currency !== base) {
      excluded.push({ id: l.id, name: l.counterparty, currency: l.currency });
      continue;
    }
    const entered = rateOf(l.id);
    debts.push({
      id: l.id, type: "loan", name: l.counterparty, balanceMinor: l.outstandingMinor,
      rateBp: entered ?? l.annualRateBp, rateSource: entered !== null ? "entered" : l.annualRateBp > 0 ? "record" : "missing",
      minMinor: l.nextDue?.paymentMinor ?? l.outstandingMinor, minSource: l.nextDue ? "القسط القادم من جدول القرض" : "الرصيد كاملًا (لا قسط قادم في الجدول)",
    });
  }
  for (const c of await listCards(ctx)) {
    if (c.outstandingMinor <= 0n) continue;
    if (c.currency !== base) {
      excluded.push({ id: c.id, name: c.name, currency: c.currency });
      continue;
    }
    const entered = rateOf(c.id);
    const stmtMin = c.statement ? parseAmountMinor(c.statement.minimumDue, base) : null;
    const fivePct = ceilDiv(c.outstandingMinor * 5n, 100n);
    const minMinor = stmtMin !== null && stmtMin > 0n ? (stmtMin < c.outstandingMinor ? stmtMin : c.outstandingMinor) : fivePct;
    debts.push({
      id: c.id, type: "card", name: c.name, balanceMinor: c.outstandingMinor,
      rateBp: entered ?? 0, rateSource: entered !== null ? "entered" : "missing",
      minMinor, minSource: stmtMin !== null && stmtMin > 0n ? "الحد الأدنى في آخر كشف" : "5% من الرصيد (لا يوجد كشف)",
    });
  }
  const minimum = debts.reduce((a, d) => a + d.minMinor, 0n);
  const budget = parseAmountMinor(input.monthlyBudget, base as CurrencyCode, "monthlyBudget");
  const missingRates = debts.filter((d) => d.rateSource === "missing").map((d) => ({ id: d.id, type: d.type, name: d.name }));
  const startingBalances = debts.map((d) => ({ id: d.id, type: d.type, name: d.name, balance: dec(d.balanceMinor, base), annualRate: (d.rateBp / 100).toFixed(2), rateSource: d.rateSource, minimum: dec(d.minMinor, base), minimumBasis: d.minSource }));
  const assumptions = [
    "الأرصدة = المتبقي اليوم حسب الدفتر (القروض المقترضة النشطة والبطاقات بعملة المساحة الأساسية)",
    "النسب السنوية ثابتة؛ الفائدة الشهرية = النسبة ÷ 12 على الرصيد المتبقي",
    "الميزانية الشهرية ثابتة؛ ما يزيد عن الحدود الدنيا يذهب لدين واحد: الأصغر رصيدًا (كرة الثلج) أو الأعلى فائدة (الانهيار الجليدي)",
    "لا مشتريات جديدة على البطاقات خلال الخطة",
    ...(missingRates.length ? [`نسبة غير معروفة لـ: ${missingRates.map((m) => m.name).join("، ")}؛ احتُسبت بالنسبة الظاهرة (0% إن لم تُدخل) لذا قد تكون الفائدة أقل من الواقع`] : []),
    "تقدير للمقارنة فقط وليس عرضًا من جهة التمويل؛ لا يتم أي دفع أو تحويل",
  ];
  if (debts.length === 0) return { currency: base, status: "no_debts" as const, monthlyBudget: dec(budget, base), minimumPayments: "0", startingBalances, missingRates, excluded, assumptions, plans: [], comparison: null };
  if (budget < minimum) throw invalid("monthlyBudget", `The monthly budget must cover the minimum payments (${dec(minimum, base)})`, "too_small");
  const plans = (["avalanche", "snowball"] as const).map((s) => {
    const r = simulatePayoff(debts.map((d) => ({ id: d.id, name: d.name, balanceMinor: d.balanceMinor, rateBp: d.rateBp, minMinor: d.minMinor })), budget, s, today);
    return { strategy: s, months: r.months, payoffDate: r.payoffDate, totalInterest: dec(r.interestMinor, base), interestMinor: r.interestMinor, capped: r.months >= 600, order: r.order.map((o) => ({ id: o.loanId, name: o.counterparty, month: o.month, payoffDate: o.payoffDate })) };
  });
  const [av, sn] = plans;
  const saved = sn.interestMinor - av.interestMinor;
  const firstWinSnow = sn.order[0];
  const firstWinAv = av.order[0];
  const summaryAr =
    (saved > 0n
      ? `طريقة الأعلى فائدة توفر ${dec(saved, base)} ${base} من الفوائد مقارنة بطريقة الأصغر رصيدًا`
      : saved < 0n
        ? `طريقة الأصغر رصيدًا أقل فائدة هنا بـ ${dec(-saved, base)} ${base}`
        : "الطريقتان متساويتان في الفوائد بهذه الأرقام") +
    `؛ السداد الكامل خلال ${av.months} شهرًا (الأعلى فائدة) و${sn.months} شهرًا (الأصغر رصيدًا). ` +
    (firstWinSnow ? `أول دين ينتهي في طريقة الأصغر رصيدًا: ${firstWinSnow.name} بعد ${firstWinSnow.month} شهرًا${firstWinAv ? `، وفي الأعلى فائدة: ${firstWinAv.name} بعد ${firstWinAv.month} شهرًا` : ""}.` : "");
  return {
    currency: base,
    status: "ok" as const,
    monthlyBudget: dec(budget, base),
    minimumPayments: dec(minimum, base),
    extraOverMinimum: dec(budget - minimum, base),
    startingBalances,
    missingRates,
    excluded,
    assumptions,
    plans: plans.map((p) => ({ strategy: p.strategy, months: p.months, payoffDate: p.payoffDate, totalInterest: p.totalInterest, capped: p.capped, order: p.order })),
    comparison: { interestSavedByAvalanche: dec(saved, base), monthsDifference: sn.months - av.months },
    summaryAr,
    asOf: today,
  };
}

// ------------------------------------------------------------------ M10-F14 goal coaching

/**
 * Per active goal: the pace of the last 3 months (net allocations ÷ 3), what is needed to finish on
 * time, and three ways to close a gap (raise the monthly amount, move the date, lower the target),
 * checked against the average monthly surplus. Advisory only: the goal and money stay as they are
 * until the user edits the goal or contributes.
 */
export async function goalCoaching(ctx: WorkspaceContext, opts: { goalId?: string | null } = {}) {
  assertPermission(ctx, "budgets:read");
  const db = getDb();
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const since = addDays(today, -90);
  const { items } = await listGoals(ctx);
  const active = items.filter((g) => g.status === "active" && (!opts.goalId || g.id === opts.goalId));
  const paceRows = active.length
    ? await db
        .select({ id: goalAllocations.goalId, total: sql<string>`sum(${goalAllocations.amountMinor})::text` })
        .from(goalAllocations)
        .where(and(eq(goalAllocations.tenantId, ctx.tenantId), gte(goalAllocations.allocatedOn, since)))
        .groupBy(goalAllocations.goalId)
    : [];
  const pace = new Map(paceRows.map((r) => [r.id, BigInt(r.total) / 3n]));
  let surplus: bigint | null = null;
  if (ctx.permissions.has("reports:read")) {
    const first = `${today.slice(0, 7)}-01`;
    const s = await periodSummary(ctx, addMonths(first, -3), addDays(first, -1));
    surplus = (s.incomeMinor - s.expenseMinor) / 3n;
  }
  let extraNeededBase = 0n;
  const out = active.map((g) => {
    const cur = g.currency;
    const p = pace.get(g.id) ?? 0n;
    const required = g.requiredMonthly ? parseAmountMinor(g.requiredMonthly, cur as CurrencyCode) : null;
    const done = g.remainingMinor <= 0n;
    const projected = p > 0n && !done ? addMonths(today, Number(ceilDiv(g.remainingMinor, p))) : null;
    let status: "done" | "on_track" | "behind" | "no_date" | "no_pace";
    if (done) status = "done";
    else if (!g.dueDate) status = p > 0n ? "no_date" : "no_pace";
    else if (required !== null && p >= required) status = "on_track";
    else status = "behind";
    const options: { type: "raise_monthly" | "move_date" | "lower_target"; text: string; value: string }[] = [];
    if (status === "behind" && required !== null && g.monthsLeft) {
      const raise = required - p;
      if (cur === base) extraNeededBase += raise;
      options.push({ type: "raise_monthly", value: dec(required, cur), text: `زد المساهمة الشهرية من ${dec(p, cur)} إلى ${dec(required, cur)} ${cur} (+${dec(raise, cur)}) للوصول في ${g.dueDate}` });
      if (projected) options.push({ type: "move_date", value: projected, text: `أبقِ المساهمة ${dec(p, cur)} ${cur} شهريًا وانقل الموعد إلى ${projected}` });
      const reachable = g.savedMinor + p * BigInt(g.monthsLeft);
      if (p > 0n && reachable < g.targetMinor) options.push({ type: "lower_target", value: dec(reachable, cur), text: `أبقِ المساهمة والموعد واجعل الهدف ${dec(reachable, cur)} ${cur}` });
    }
    if (status === "no_pace") options.push({ type: "raise_monthly", value: "", text: "لا توجد مساهمات في آخر 3 أشهر؛ حدّد مبلغًا شهريًا أو موعدًا ليُحسب المطلوب" });
    return {
      goalId: g.id,
      name: g.name,
      currency: cur,
      target: g.target,
      saved: g.saved,
      remaining: g.remaining,
      percent: g.percent,
      dueDate: g.dueDate,
      requiredMonthly: g.requiredMonthly,
      recentMonthlyPace: dec(p, cur),
      projectedDate: projected,
      status,
      options,
    };
  });
  const fits = surplus === null ? null : extraNeededBase <= surplus;
  return {
    advisory: true,
    note: "اقتراحات فقط: لا يتم نقل أي مبلغ ولا يتغير أي هدف حتى تعدّله أنت أو تضيف مساهمة",
    paceBasis: `صافي المساهمات من ${since} إلى ${today} ÷ 3`,
    currency: base,
    averageMonthlySurplus: surplus === null ? null : dec(surplus, base),
    extraNeededPerMonth: dec(extraNeededBase, base),
    fitsInSurplus: fits,
    tradeOff:
      surplus === null
        ? null
        : extraNeededBase <= 0n
          ? "لا حاجة لزيادة المساهمات"
          : fits
            ? `الزيادة المطلوبة ${dec(extraNeededBase, base)} ${base} شهريًا تقع ضمن متوسط الفائض ${dec(surplus, base)}`
            : `الزيادة المطلوبة ${dec(extraNeededBase, base)} ${base} شهريًا أكبر من متوسط الفائض ${dec(surplus, base)}؛ انقل موعدًا أو خفّض هدفًا أقل أولوية`,
    goals: out,
  };
}
