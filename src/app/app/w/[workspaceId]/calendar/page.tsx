import Link from "next/link";
import { PageHeader } from "@/components/ui/UnavailableNotice";
import { addDays, todayIn } from "@/lib/capture/parse";
import { BASE_PATH } from "@/lib/base-path";
import { getI18n } from "@/lib/i18n/server";
import { Money, isCurrencyCode } from "@/lib/money";
import { accountsForFilter, calendarDay, calendarRange, monthRange, weekRange, type CalendarFilters } from "@/server/services/calendar";
import { workspaceMoneySettings } from "@/server/services/ledger";
import { getPageWorkspace } from "../access";

type SP = Record<string, string | undefined>;
const isDate = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isMonth = (v?: string) => !!v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

export default async function CalendarPage({ params, searchParams }: { params: Promise<{ workspaceId: string }>; searchParams: Promise<SP> }) {
  const { ctx } = await getPageWorkspace((await params).workspaceId);
  const [{ locale, t }, sp] = await Promise.all([getI18n(), searchParams]);
  const c = t.p5.calendar;
  if (!ctx.permissions.has("transactions:read")) {
    return (
      <div className="space-y-6">
        <PageHeader title={c.title} />
        <p className="card p-4 text-sm">{c.noPermission}</p>
      </div>
    );
  }
  const view = sp.view === "week" ? "week" : "month";
  const filters: CalendarFilters = {
    accountId: sp.accountId && /^[0-9a-f-]{36}$/i.test(sp.accountId) ? sp.accountId : undefined,
    show: sp.show === "money" || sp.show === "due" ? sp.show : "all",
    state: sp.state === "open" || sp.state === "paid" ? sp.state : undefined,
  };
  const accounts = await accountsForFilter(ctx);
  // Resolve the range from the URL, defaulting to the workspace's "today".
  const { timezone } = await workspaceMoneySettings(ctx);
  const anchor = isDate(sp.date) ? sp.date! : todayIn(timezone);
  const month = isMonth(sp.month) ? sp.month! : anchor.slice(0, 7);
  const range = view === "week" ? weekRange(anchor) : monthRange(month);
  const cal = await calendarRange(ctx, range.from, range.to, filters);
  const day = isDate(sp.day) ? sp.day! : null;
  const dayItems = day ? await calendarDay(ctx, day, filters) : null;
  const dayData = day ? cal.days.find((d) => d.date === day) ?? (await calendarRange(ctx, day, day, filters)).days[0] : null;

  const money = (minor: bigint, cur: string = cal.currency) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur).format(locale) : `${minor} ${cur}`);
  const keep = { view, accountId: filters.accountId, show: filters.show !== "all" ? filters.show : undefined, state: filters.state };
  const href = (extra: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...keep, ...extra })) if (v) q.set(k, v);
    return `/app/w/${ctx.tenantId}/calendar?${q.toString()}`;
  };
  const prev = view === "week" ? href({ date: addDays(range.from, -7) }) : href({ month: shiftMonth(month, -1) });
  const next = view === "week" ? href({ date: addDays(range.from, 7) }) : href({ month: shiftMonth(month, 1) });
  const lead = view === "month" ? (new Date(`${range.from}T00:00:00Z`).getUTCDay() + 6) % 7 : 0; // Monday first
  const weekdays = c.weekdays;
  const stateTone: Record<string, string> = { overdue: "bg-danger-soft text-danger", paid: "bg-surface-2 text-success", drafted: "bg-accent-soft text-accent-ink", planned: "bg-surface-2 text-muted", skipped: "bg-surface-2 text-muted line-through" };

  return (
    <div className="space-y-5" data-testid="calendar-page">
      <PageHeader title={c.title} subtitle={c.subtitle} />

      <form method="get" className="card flex flex-wrap items-end gap-3 p-3 text-sm" data-testid="calendar-filters">
        <input type="hidden" name="view" value={view} />
        {view === "month" ? <input type="hidden" name="month" value={month} /> : <input type="hidden" name="date" value={anchor} />}
        <label className="block">
          <span className="field-label">{c.account}</span>
          <select name="accountId" defaultValue={filters.accountId ?? ""} className="field-input min-h-9 appearance-auto py-1" data-testid="cal-account">
            <option value="">{c.allAccounts}</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="field-label">{c.show}</span>
          <select name="show" defaultValue={filters.show} className="field-input min-h-9 appearance-auto py-1" data-testid="cal-show">
            <option value="all">{c.shows.all}</option>
            <option value="money">{c.shows.money}</option>
            <option value="due">{c.shows.due}</option>
          </select>
        </label>
        <label className="block">
          <span className="field-label">{c.state}</span>
          <select name="state" defaultValue={filters.state ?? ""} className="field-input min-h-9 appearance-auto py-1" data-testid="cal-state">
            <option value="">{c.states.any}</option>
            <option value="open">{c.states.open}</option>
            <option value="paid">{c.states.paid}</option>
          </select>
        </label>
        <button type="submit" className="btn-secondary min-h-9">{c.apply}</button>
      </form>

      <nav className="flex flex-wrap items-center justify-between gap-2">
        <Link className="btn-ghost" href={prev} data-testid="cal-prev">{c.prev}</Link>
        <span className="font-semibold tabular" dir="ltr" data-testid="cal-range">{view === "month" ? month : `${range.from} → ${range.to}`}</span>
        <Link className="btn-ghost" href={next} data-testid="cal-next">{c.next}</Link>
        <span className="flex w-full justify-center gap-2 text-sm">
          <Link className={view === "month" ? "chip bg-accent-soft text-accent-ink" : "chip bg-surface-2"} href={href({ view: "month", month })} data-testid="cal-view-month">{c.month}</Link>
          <Link className={view === "week" ? "chip bg-accent-soft text-accent-ink" : "chip bg-surface-2"} href={href({ view: "week", date: anchor })} data-testid="cal-view-week">{c.week}</Link>
        </span>
      </nav>

      {cal.showsMoney && (
        <p className="text-sm text-muted" data-testid="cal-totals">
          {c.totals.replace("{expense}", money(cal.totals.expenseMinor)).replace("{income}", money(cal.totals.incomeMinor))}
        </p>
      )}

      <div className={view === "month" ? "grid grid-cols-7 gap-1 text-xs" : "grid gap-2 text-sm"} data-testid="cal-grid">
        {view === "month" && weekdays.map((w) => <div key={w} className="p-1 text-center font-semibold text-muted">{w}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={`lead-${i}`} />)}
        {cal.days.map((d) => {
          const isToday = d.date === cal.today;
          const has = d.count > 0 || d.events.length > 0 || d.deadlines.length > 0 || d.dues.length > 0;
          return (
            <Link
              key={d.date}
              href={href(view === "month" ? { month, day: d.date } : { date: anchor, day: d.date })}
              className={`card block min-h-16 p-1.5 ${isToday ? "ring-2 ring-accent" : ""} ${d.date === day ? "bg-accent-soft" : ""} ${has ? "" : "opacity-70"}`}
              data-testid="cal-day"
              data-date={d.date}
            >
              <span className="flex items-baseline justify-between">
                <span className="font-semibold tabular" dir="ltr">{view === "week" ? `${weekdays[(new Date(`${d.date}T00:00:00Z`).getUTCDay() + 6) % 7]} ${d.date}` : Number(d.date.slice(8))}</span>
                {(d.events.length > 0 || d.deadlines.length > 0 || d.dues.length > 0) && <span className="size-2 rounded-full bg-accent" aria-label={c.hasEvents} data-testid="cal-event-dot" />}
              </span>
              {d.expenseMinor !== 0n && <span className="block tabular text-danger" data-testid="cal-day-expense">−{money(d.expenseMinor)}</span>}
              {d.incomeMinor !== 0n && <span className="block tabular text-success" data-testid="cal-day-income">+{money(d.incomeMinor)}</span>}
              {view === "week" && d.events.map((e) => <span key={`${e.commitmentId}-${e.dueDate}`} className={`chip mt-1 ${stateTone[e.state]}`}>{e.name} · {t.ops.commitments.states[e.state]}</span>)}
            </Link>
          );
        })}
      </div>

      {day && (
        <section className="card space-y-3 p-4" aria-labelledby="day-h" data-testid="cal-day-detail">
          <h2 id="day-h" className="text-base font-semibold" dir="ltr">{day}</h2>
          {dayData && cal.showsMoney && (
            <p className="text-sm" data-testid="cal-day-summary">{c.dayTotal.replace("{expense}", money(dayData.expenseMinor)).replace("{income}", money(dayData.incomeMinor))}</p>
          )}
          {dayItems && dayItems.length > 0 ? (
            <ul className="divide-y divide-border text-sm" data-testid="cal-day-txns">
              {dayItems.map((x) => (
                <li key={x.id} className="flex flex-wrap justify-between gap-2 py-2" data-testid="cal-day-txn">
                  <span>{(locale === "ar" ? x.categoryNamesAr : x.categoryNamesEn).join(" + ") || "—"}{x.description ? ` · ${x.description}` : ""} <span className="text-xs text-muted">{x.accountName ?? ""}</span></span>
                  <span className={`tabular font-semibold ${x.kind === "income" || x.kind === "refund" ? "text-success" : ""}`}>{x.kind === "income" || x.kind === "refund" ? "+" : "−"}{money(x.amountMinor, x.currency)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{c.noEntries}</p>
          )}
          {dayData && (dayData.events.length > 0 || dayData.deadlines.length > 0 || dayData.dues.length > 0) && (
            <ul className="space-y-1 text-sm" data-testid="cal-day-events">
              {dayData.events.map((e) => (
                <li key={`${e.commitmentId}-${e.dueDate}`} className="flex flex-wrap items-center gap-2" data-testid="cal-day-event" data-state={e.state}>
                  <span className="font-medium">{e.name}</span>
                  <span className="tabular">{e.amount} {e.currency}</span>
                  <span className={`chip ${stateTone[e.state]}`}>{t.ops.commitments.states[e.state]}</span>
                  {e.movedTo && <span className="text-xs text-muted">{t.p5.deadlines.movedFrom.replace("{date}", e.dueDate)}</span>}
                </li>
              ))}
              {dayData.deadlines.map((d) => (
                <li key={`${d.commitmentId}-${d.type}`} className="text-sm" data-testid="cal-day-deadline">
                  {d.type === "trial" ? t.p5.deadlines.trialChip.replace("{date}", d.date) : t.p5.deadlines.cancelByChip.replace("{date}", d.date)} · {d.name}
                </li>
              ))}
              {dayData.dues.map((d) => (
                <li key={`${d.source}-${d.id}-${d.no}`} className="flex flex-wrap items-center gap-2" data-testid="cal-day-due">
                  <Link href={`/app/w/${ctx.tenantId}/${d.source === "bnpl" ? "installments" : "loans"}`} className="font-medium underline">{d.name}</Link>
                  <span className="text-xs text-muted">{t.p5.bnpl.installmentNo.replace("{no}", String(d.no))}</span>
                  <span className="tabular">{d.amount} {d.currency}</span>
                </li>
              ))}
            </ul>
          )}
          <Link href={`/app/w/${ctx.tenantId}/commitments`} className="text-xs font-semibold underline">{c.manage}</Link>
        </section>
      )}

      <form method="get" action={`${BASE_PATH}/api/v1/workspaces/${ctx.tenantId}/calendar/export`} className="card flex flex-wrap items-end gap-3 p-3 text-sm" data-testid="ics-export">
        <h2 className="w-full font-semibold">{c.exportTitle}</h2>
        <label>{c.exportFrom} <input className="input" type="date" name="from" defaultValue={range.from} required /></label>
        <label>{c.exportTo} <input className="input" type="date" name="to" defaultValue={addDays(range.to, 62)} required /></label>
        <label>{c.exportPrivacy}{" "}
          <select name="privacy" className="input" defaultValue="private" data-testid="ics-privacy">
            <option value="private">{c.exportPrivate}</option>
            <option value="detailed">{c.exportDetailed}</option>
          </select>
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" name="consent" value="1" required data-testid="ics-consent" /> {c.exportConsent}</label>
        <button className="btn-secondary" type="submit" data-testid="ics-submit">{c.exportButton}</button>
      </form>
    </div>
  );
}
