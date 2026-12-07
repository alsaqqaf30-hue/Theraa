import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode } from "@/lib/money";
import { resolveWorkspaceAccess } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { notificationLog, notificationPrefs, whatsappIdentities } from "../db/schema";
import { notFound, validationFailed } from "../errors";
import { listBudgets } from "./budgets";
import { deadlinesBetween, upcomingOccurrences } from "./commitments";
import { bnplDueBetween } from "./bnpl";
import { bizDueBetween } from "./business";
import { cardStatementsDue } from "./cards";
import { dueInstallmentsBetween } from "./loans";
import { periodSummary, workspaceMoneySettings } from "./ledger";
import { sendPush } from "./push";
import { sendWhatsApp } from "./whatsapp";

/**
 * Budget threshold alerts (M11-F15) and scheduled summaries (M11-F17).
 *
 * - Everything is off by default; the user opts in per alert type and picks
 *   the channel (phone notification or WhatsApp) and one workspace.
 * - Each alert/summary has a dedupe key (budget+month+threshold, or
 *   frequency+period); the unique log row makes repeated scheduler ticks and
 *   retries no-ops: one alert per threshold and period.
 * - Phone notifications carry no amounts (lock screens are visible); they
 *   say which category crossed which percentage and link into the app.
 *   WhatsApp carries figures only when the user enabled «ملخصات واتساب».
 */

export type SummaryFrequency = "off" | "daily" | "weekly" | "monthly";
export type NotifyChannel = "push" | "whatsapp";

export interface NotificationPrefsInput {
  tenantId: string | null;
  budgetAlerts: boolean;
  summaryFrequency: SummaryFrequency;
  channel: NotifyChannel;
  budgetThreshold?: number;
  summaryHour?: number;
  billReminders?: boolean;
  billDaysBefore?: number;
  /** Quiet hours (0–23, workspace time); both or neither. */
  quietStart?: number | null;
  quietEnd?: number | null;
}

/** True when `hour` falls in [start, end), wrapping midnight (22→7 covers 22:00–06:59). */
export function inQuietHours(hour: number, start: number | null | undefined, end: number | null | undefined) {
  if (start == null || end == null || start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}
const hourIn = (tz: string, now: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(now));

export async function getNotificationPrefs(userId: string) {
  const [p] = await getDb().select().from(notificationPrefs).where(eq(notificationPrefs.userId, userId));
  return {
    tenantId: p?.tenantId ?? null,
    budgetAlerts: p?.budgetAlerts ?? false,
    summaryFrequency: (p?.summaryFrequency ?? "off") as SummaryFrequency,
    channel: (p?.channel ?? "push") as NotifyChannel,
    budgetThreshold: p?.budgetThreshold ?? 80,
    summaryHour: p?.summaryHour ?? 9,
    billReminders: p?.billReminders ?? false,
    billDaysBefore: p?.billDaysBefore ?? 1,
    quietStart: p?.quietStart ?? null,
    quietEnd: p?.quietEnd ?? null,
  };
}

export async function saveNotificationPrefs(userId: string, input: NotificationPrefsInput) {
  if (input.tenantId) {
    const ctx = await resolveWorkspaceAccess(userId, input.tenantId);
    if (!ctx || !ctx.permissions.has("budgets:read") || !ctx.permissions.has("reports:read")) throw notFound("Workspace not found");
  }
  if ((input.quietStart == null) !== (input.quietEnd == null) || (input.quietStart != null && input.quietStart === input.quietEnd)) {
    throw validationFailed([{ path: ["quietEnd"], message: "Set both quiet-hours start and end, and make them different", code: "invalid" }]);
  }
  if ((input.budgetAlerts || input.billReminders || input.summaryFrequency !== "off") && !input.tenantId) {
    throw validationFailed([{ path: ["tenantId"], message: "Choose the workspace", code: "required" }]);
  }
  const values = {
    tenantId: input.tenantId,
    budgetAlerts: input.budgetAlerts,
    summaryFrequency: input.summaryFrequency,
    channel: input.channel,
    budgetThreshold: input.budgetThreshold ?? 80,
    summaryHour: input.summaryHour ?? 9,
    billReminders: input.billReminders ?? false,
    billDaysBefore: input.billDaysBefore ?? 1,
    quietStart: input.quietStart ?? null,
    quietEnd: input.quietEnd ?? null,
    updatedAt: new Date(),
  };
  await getDb().insert(notificationPrefs).values({ userId, ...values }).onConflictDoUpdate({ target: notificationPrefs.userId, set: values });
  return getNotificationPrefs(userId);
}

const fmt = (minor: bigint, currency: string) => (isCurrencyCode(currency) ? Money.ofMinor(minor, currency).format("ar") : `${minor} ${currency}`);

/** One-off event notification (e.g. goal completed) on the user's chosen channel; idempotent per key. */
export async function notifyOnce(userId: string, kind: string, dedupeKey: string, msg: { title: string; text: string; url: string }) {
  const prefs = await getNotificationPrefs(userId);
  if (prefs.quietStart != null && prefs.tenantId) {
    const ctx = await resolveWorkspaceAccess(userId, prefs.tenantId);
    if (ctx && inQuietHours(hourIn((await workspaceMoneySettings(ctx)).timezone, new Date()), prefs.quietStart, prefs.quietEnd)) {
      // Not sent during quiet hours; logged so the user can see it in the app.
      await getDb().insert(notificationLog).values({ userId, kind, dedupeKey, channel: prefs.channel, status: "skipped", detail: "quiet_hours" }).onConflictDoNothing();
      return null;
    }
  }
  return deliver(userId, prefs.channel, kind, dedupeKey, { title: msg.title, pushBody: msg.text, waText: `ثراء: ${msg.text}`, url: msg.url });
}

async function deliver(userId: string, channel: NotifyChannel, kind: string, dedupeKey: string, msg: { title: string; pushBody: string; waText: string; waFiguresText?: string; url: string }) {
  const db = getDb();
  const [claimed] = await db.insert(notificationLog).values({ userId, kind, dedupeKey, channel, status: "dispatching" }).onConflictDoNothing().returning({ id: notificationLog.id });
  if (!claimed) return null; // already handled: one alert per key
  let status = "failed";
  let detail: string | null = null;
  if (channel === "push") {
    const r = await sendPush(userId, { title: msg.title, body: msg.pushBody, url: msg.url, tag: dedupeKey });
    [status, detail] = [r.status, r.detail];
  } else {
    const [idn] = await db.select().from(whatsappIdentities).where(and(eq(whatsappIdentities.userId, userId), isNull(whatsappIdentities.revokedAt)));
    if (!idn) detail = "no_linked_number";
    else if (!idn.allowReminders) detail = "no_consent";
    else {
      const r = await sendWhatsApp(idn.id, idn.phoneE164, "notice", idn.allowSummaries && msg.waFiguresText ? msg.waFiguresText : msg.waText, `notice:${dedupeKey}`);
      status = r.status === "sent" || r.status === "simulated" ? r.status : "failed";
      detail = "errorCode" in r ? (r.errorCode ?? null) : null;
    }
  }
  await db.update(notificationLog).set({ status, detail }).where(eq(notificationLog.id, claimed.id));
  return { kind, dedupeKey, status, detail };
}

/** Scheduler tick: budget alerts for the current month and any summary that is due. Idempotent. */
export async function runNotifications(now: Date = new Date()) {
  const rows = await getDb().select().from(notificationPrefs);
  const out: NonNullable<Awaited<ReturnType<typeof deliver>>>[] = [];
  for (const p of rows) {
    if (!p.tenantId) continue;
    const ctx = await resolveWorkspaceAccess(p.userId, p.tenantId);
    if (!ctx || !ctx.permissions.has("budgets:read") || !ctx.permissions.has("reports:read")) continue;
    const channel = p.channel as NotifyChannel;
    const { timezone: tz } = await workspaceMoneySettings(ctx);
    const today = todayIn(tz, now);
    // M13-F07: nothing is sent in quiet hours; nothing is claimed either, so the next tick after they end sends it.
    if (inQuietHours(hourIn(tz, now), p.quietStart, p.quietEnd)) continue;
    if (p.budgetAlerts) {
      const month = today.slice(0, 7);
      for (const b of await listBudgets(ctx, month)) {
        const crossed = [p.budgetThreshold, 100].filter((t) => b.percentUsed >= t).at(-1);
        if (!crossed) continue;
        const name = b.categoryNameAr;
        const r = await deliver(p.userId, channel, "budget_alert", `budget:${p.userId}:${b.id}:${month}:${crossed}`, {
          title: "تنبيه ميزانية",
          pushBody: crossed >= 100 ? `تجاوزت ميزانية ${name} لهذا الشهر.` : `وصلت ميزانية ${name} إلى ${crossed}٪ هذا الشهر.`,
          waText: `تنبيه ثراء: ميزانية ${name} ${crossed >= 100 ? "تجاوزت الحد" : `وصلت ${crossed}٪`} لهذا الشهر. التفاصيل في التطبيق.`,
          waFiguresText: `تنبيه ثراء: ميزانية ${name} لشهر ${month}: صُرف ${fmt(b.spentMinor, b.currency)} من ${fmt(b.budgetMinor, b.currency)} (${b.percentUsed}٪).`,
          url: `/app/w/${ctx.tenantId}/budgets`,
        });
        if (r) out.push(r);
      }
    }
    const freq = p.summaryFrequency as SummaryFrequency;
    if (freq !== "off") {
      const hour = hourIn(tz, now);
      const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 1 = Monday
      const due = hour >= p.summaryHour && (freq === "daily" || (freq === "weekly" && dow === 1) || (freq === "monthly" && today.endsWith("-01")));
      if (due) {
        const to = addDays(today, -1);
        const from = freq === "daily" ? to : freq === "weekly" ? addDays(today, -7) : `${to.slice(0, 7)}-01`;
        const s = await periodSummary(ctx, from, to);
        const label = freq === "daily" ? "أمس" : freq === "weekly" ? "الأسبوع الماضي" : "الشهر الماضي";
        const top = s.expenseByCategory.slice(0, 3).map((c) => `${c.nameAr} ${fmt(c.totalMinor, s.currency)}`).join("، ");
        const r = await deliver(p.userId, channel, "summary", `summary:${p.userId}:${p.tenantId}:${freq}:${from}`, {
          title: "ملخص ثراء",
          pushBody: `ملخص ${label} جاهز. اضغط للعرض.`,
          waText: `ملخص ثراء لـ${label} جاهز في التطبيق.`,
          waFiguresText: `ملخص ثراء (${label}، ${from} إلى ${to}، قيود مرحّلة فقط): المصروفات ${fmt(s.expenseMinor, s.currency)}، الدخل ${fmt(s.incomeMinor, s.currency)}${top ? `. الأعلى: ${top}` : ""}.`,
          url: `/app/w/${ctx.tenantId}/reports`,
        });
        if (r) out.push(r);
      }
    }
    if (p.billReminders) {
      // Only planned occurrences: a paid, drafted or skipped bill is never reminded (M11-F16).
      const { items } = await upcomingOccurrences(ctx, Math.max(1, p.billDaysBefore));
      const horizon = addDays(today, p.billDaysBefore);
      for (const o of items) {
        const due = o.movedTo ?? o.dueDate; // a moved occurrence is reminded on its new date (M14-F07)
        if (o.kind !== "expense" || o.state !== "planned" || due < today || due > horizon) continue;
        const when = due === today ? "اليوم" : due === addDays(today, 1) ? "غدًا" : due;
        const r = await deliver(p.userId, channel, "bill_reminder", `bill:${p.userId}:${o.commitmentId}:${due}`, {
          title: "تذكير دفعة",
          pushBody: `${o.name} مستحق ${when}.`,
          waText: `تذكير ثراء: ${o.name} مستحق ${when}. التفاصيل في التطبيق.`,
          waFiguresText: `تذكير ثراء: ${o.name} مستحق ${when} بمبلغ ${o.amount} ${o.currency}.`,
          url: `/app/w/${ctx.tenantId}/commitments`,
        });
        if (r) out.push(r);
      }
      // M15-F07: unpaid loan installments only; paying one removes it from the list, so it is never reminded.
      for (const d of await dueInstallmentsBetween(ctx, today, addDays(today, p.billDaysBefore))) {
        const when = d.dueDate === today ? "اليوم" : d.dueDate === addDays(today, 1) ? "غدًا" : d.dueDate;
        const what = d.direction === "borrowed" ? `قسط ${d.no} لقرض ${d.counterparty}` : `تحصيل القسط ${d.no} من ${d.counterparty}`;
        const r = await deliver(p.userId, channel, "loan_reminder", `loan:${p.userId}:${d.loanId}:${d.no}:${d.dueDate}`, {
          title: "تذكير قسط",
          pushBody: `${what} مستحق ${when}.`,
          waText: `تذكير ثراء: ${what} مستحق ${when}. التفاصيل في التطبيق.`,
          waFiguresText: `تذكير ثراء: ${what} مستحق ${when} بمبلغ ${d.payment} ${d.currency}.`,
          url: `/app/w/${ctx.tenantId}/loans`,
        });
        if (r) out.push(r);
      }
      // M16: unpaid BNPL installments; a paid one is never reminded.
      for (const d of await bnplDueBetween(ctx, today, addDays(today, p.billDaysBefore))) {
        const when = d.dueDate === today ? "اليوم" : d.dueDate === addDays(today, 1) ? "غدًا" : d.dueDate;
        const what = `القسط ${d.no} من ${d.provider} (${d.merchant})`;
        const r = await deliver(p.userId, channel, "bnpl_reminder", `bnpl:${p.userId}:${d.planId}:${d.no}:${d.dueDate}`, {
          title: "تذكير قسط",
          pushBody: `${what} مستحق ${when}.`,
          waText: `تذكير ثراء: ${what} مستحق ${when}. التفاصيل في التطبيق.`,
          waFiguresText: `تذكير ثراء: ${what} مستحق ${when} بمبلغ ${d.total} ${d.currency}.`,
          url: `/app/w/${ctx.tenantId}/installments`,
        });
        if (r) out.push(r);
      }
      // M17-F09: card statements with something still to pay; a fully paid statement stops its reminder.
      for (const d of await cardStatementsDue(ctx, today, addDays(today, p.billDaysBefore))) {
        const when = d.dueDate === today ? "اليوم" : d.dueDate === addDays(today, 1) ? "غدًا" : d.dueDate;
        const r = await deliver(p.userId, channel, "card_reminder", `card:${p.userId}:${d.statementId}`, {
          title: "سداد البطاقة",
          pushBody: `موعد سداد ${d.name} ${when}.`,
          waText: `تذكير ثراء: موعد سداد ${d.name} ${when}. التفاصيل في التطبيق.`,
          waFiguresText: `تذكير ثراء: موعد سداد ${d.name} ${when}. المتبقي للحد الأدنى ${d.minimumRemaining} وللكشف كاملًا ${d.fullRemaining} ${d.currency}.`,
          url: `/app/w/${ctx.tenantId}/cards`,
        });
        if (r) out.push(r);
      }
      // M20-F08 / M21-F10: internal reminders for open invoices (to collect) and bills (to pay). Nothing goes to the client or supplier.
      for (const d of await bizDueBetween(ctx, today, addDays(today, p.billDaysBefore))) {
        const when = d.dueDate === today ? "اليوم" : d.dueDate === addDays(today, 1) ? "غدًا" : d.dueDate;
        const what = d.kind === "invoice" ? `تحصيل الفاتورة ${d.number} من ${d.partyName}` : `دفع فاتورة المورد ${d.partyName} (${d.number})`;
        const r = await deliver(p.userId, channel, "biz_reminder", `biz:${p.userId}:${d.id}:${d.dueDate}`, {
          title: d.kind === "invoice" ? "تحصيل مستحق" : "دفع مستحق",
          pushBody: `${what} ${when}.`,
          waText: `تذكير ثراء: ${what} ${when}. التفاصيل في التطبيق.`,
          waFiguresText: `تذكير ثراء: ${what} ${when}، المتبقي ${d.outstanding} ${d.currency}.`,
          url: `/app/w/${ctx.tenantId}/business`,
        });
        if (r) out.push(r);
      }
      // M14-F05: trial end and cancel-by deadlines, at least one day ahead so there is time to act.
      for (const d of await deadlinesBetween(ctx, today, addDays(today, Math.max(1, p.billDaysBefore)))) {
        const when = d.date === today ? "اليوم" : d.date === addDays(today, 1) ? "غدًا" : d.date;
        const text = d.type === "trial" ? `تنتهي الفترة التجريبية لـ${d.name} ${when}. ألغِ قبلها إذا ما تبغى تجدد.` : `آخر موعد لإلغاء ${d.name} ${when}.`;
        const r = await deliver(p.userId, channel, "trial_reminder", `deadline:${p.userId}:${d.commitmentId}:${d.type}:${d.date}`, {
          title: d.type === "trial" ? "نهاية فترة تجريبية" : "موعد إلغاء",
          pushBody: text,
          waText: `تذكير ثراء: ${text}`,
          url: `/app/w/${ctx.tenantId}/commitments`,
        });
        if (r) out.push(r);
      }
    }
  }
  return out;
}

export async function recentNotifications(userId: string) {
  return getDb().select().from(notificationLog).where(eq(notificationLog.userId, userId)).orderBy(desc(notificationLog.createdAt)).limit(15);
}
