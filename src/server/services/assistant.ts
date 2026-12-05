import "server-only";
import { addDays, norm, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode } from "@/lib/money";
import { resolveWorkspaceAccess, type WorkspaceContext } from "../authz/workspace-access";
import { captureOptions, listDrafts, recordNoSpend, resolvePreview, type Channel, type PreviewItem } from "./capture";
import { periodSummary } from "./ledger";
import { listWorkspacesForUser } from "./workspaces";

/**
 * In-app assistant (Phase 5, first three jobs). Deterministic intent routing,
 * no language model, three capabilities only:
 *   1. summary   — posted spending for a period and scope (ledger SQL)
 *   2. drafts    — prepare one or more drafts for review (shared capture parser)
 *   3. no_spend  — record the follow-up answer "I didn't spend today"
 * Everything else — invitations, settings, financial configuration, other
 * people's data — is refused. Each capability re-checks the user's
 * permission in each workspace it touches. The voice reply reads out the
 * exact same `reply` text produced here.
 */

export type AssistantIntent = "summary" | "drafts" | "no_spend" | "refused" | "help";

export interface AssistantResult {
  intent: AssistantIntent;
  reply: string;
  items?: PreviewItem[];
  period?: { from: string; to: string };
  scope?: "workspace" | "all";
}

type Locale = "ar" | "en";

const has = (text: string, words: string[]) => words.some((w) => text.includes(w));

const REFUSE = ["دعوه", "ادع", "اعزم", "invite", "عضو", "member", "اعدادات", "setting", "غير العمله", "currency to", "احذف", "حذف", "delete", "صلاحي", "permission", "كلمه المرور", "password", "رقم البطاقه كامل", "full card"];
const NO_SPEND = ["ما صرفت", "ماصرفت", "لم اصرف", "ما في مصاريف", "مافي مصاريف", "ولا شي", "didn't spend", "did not spend", "no spend", "nothing today", "spent nothing"];
const SUMMARY = ["كم صرفت", "كم مصروف", "ملخص", "مجموع", "اجمالي", "summary", "how much", "total", "spent this", "spending"];
const ALL_SCOPE = ["كل المساحات", "جميع المساحات", "الكل", "all workspaces", "everything", "combined"];

export function detectPeriod(text: string, timeZone: string, now: Date = new Date()) {
  const today = todayIn(timeZone, now);
  const n = norm(text);
  if (has(n, ["اليوم", "today"])) return { from: today, to: today };
  if (has(n, ["امس", "البارحه", "yesterday"])) {
    const y = addDays(today, -1);
    return { from: y, to: y };
  }
  if (has(n, ["الاسبوع", "اسبوع", "week"])) return { from: addDays(today, -6), to: today };
  if (has(n, ["الشهر الماضي", "الشهر اللي فات", "last month"])) {
    const first = `${today.slice(0, 7)}-01`;
    const lastDayPrev = addDays(first, -1);
    return { from: `${lastDayPrev.slice(0, 7)}-01`, to: lastDayPrev };
  }
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

export function classify(text: string): AssistantIntent {
  const n = norm(text);
  if (has(n, REFUSE.map(norm))) return "refused";
  if (has(n, NO_SPEND.map(norm))) return "no_spend";
  if (has(n, SUMMARY.map(norm)) && !/\d|[٠-٩]/.test(text)) return "summary";
  return "drafts";
}

const fmtMoney = (minor: bigint, currency: string, locale: Locale) => (isCurrencyCode(currency) ? Money.ofMinor(minor, currency).format(locale) : `${minor} ${currency}`);

export async function runAssistant(ctx: WorkspaceContext, text: string, locale: Locale, channel: Channel = "chat", now: Date = new Date()): Promise<AssistantResult> {
  const message = text.trim().slice(0, 500);
  const ar = locale === "ar";
  const intent = classify(message);

  if (intent === "refused") {
    return {
      intent,
      reply: ar
        ? "لا أستطيع تنفيذ ذلك من المحادثة. الدعوات والإعدادات المالية والصلاحيات تتم من صفحاتها داخل التطبيق فقط."
        : "I can't do that from chat. Invitations, financial settings and permissions are changed only on their own pages in the app.",
    };
  }

  if (intent === "no_spend") {
    if (!ctx.permissions.has("transactions:write")) return { intent: "refused", reply: ar ? "ليست لديك صلاحية التسجيل في هذه المساحة." : "You don't have permission to record in this workspace." };
    const r = await recordNoSpend(ctx, channel, now);
    return {
      intent,
      reply: ar
        ? r.recorded ? `سجّلت أنك لم تصرف شيئًا اليوم (${r.localDate}).` : `مسجّل مسبقًا أنك لم تصرف شيئًا اليوم (${r.localDate}).`
        : r.recorded ? `Noted: no spending today (${r.localDate}).` : `Already noted: no spending today (${r.localDate}).`,
    };
  }

  if (intent === "summary") {
    const opts = await captureOptions(ctx);
    const period = detectPeriod(message, opts.timezone, now);
    const wantsAll = has(norm(message), ALL_SCOPE.map(norm));
    const targets: { ctx: WorkspaceContext; name: string }[] = [];
    if (wantsAll) {
      for (const ws of await listWorkspacesForUser(ctx.userId)) {
        const c = await resolveWorkspaceAccess(ctx.userId, ws.id);
        if (c?.permissions.has("reports:read")) targets.push({ ctx: c, name: ws.displayName });
      }
    } else if (ctx.permissions.has("reports:read")) {
      const ws = (await listWorkspacesForUser(ctx.userId)).find((w) => w.id === ctx.tenantId);
      targets.push({ ctx, name: ws?.displayName ?? "" });
    }
    if (targets.length === 0) return { intent: "refused", reply: ar ? "ليست لديك صلاحية قراءة التقارير هنا." : "You don't have permission to read reports here." };
    const lines: string[] = [];
    for (const t of targets) {
      const s = await periodSummary(t.ctx, period.from, period.to);
      const top = s.expenseByCategory.slice(0, 3).map((c) => `${ar ? c.nameAr : c.nameEn} ${fmtMoney(c.totalMinor, s.currency, locale)}`);
      lines.push(
        ar
          ? `${t.name}: المصروفات المرحّلة ${fmtMoney(s.expenseMinor, s.currency, locale)}${top.length ? ` (الأعلى: ${top.join("، ")})` : ""}`
          : `${t.name}: posted expenses ${fmtMoney(s.expenseMinor, s.currency, locale)}${top.length ? ` (top: ${top.join(", ")})` : ""}`,
      );
    }
    const drafts = (await listDrafts(ctx)).length;
    const header = ar ? `الفترة ${period.from} إلى ${period.to}${wantsAll ? "، كل المساحات المسموح لك بها" : ""}:` : `Period ${period.from} to ${period.to}${wantsAll ? ", all workspaces you can access" : ""}:`;
    const foot = ar
      ? `محسوب من السجل المرحّل فقط.${drafts ? ` لديك ${drafts} مسودة غير مرحّلة غير محسوبة هنا.` : ""}`
      : `Computed from posted entries only.${drafts ? ` ${drafts} unposted draft(s) are not included.` : ""}`;
    return { intent, reply: [header, ...lines, foot].join("\n"), period, scope: wantsAll ? "all" : "workspace" };
  }

  // drafts (default)
  if (!ctx.permissions.has("transactions:write")) return { intent: "refused", reply: ar ? "ليست لديك صلاحية التسجيل في هذه المساحة." : "You don't have permission to record in this workspace." };
  const items = resolvePreview(message, await captureOptions(ctx), now).filter((i) => i.amount !== null);
  if (items.length === 0) {
    return {
      intent: "help",
      reply: ar
        ? "أستطيع: تلخيص مصروفاتك المرحّلة (مثال: كم صرفت هذا الشهر؟)، تحضير مسودة (مثال: ٢٥ درهم قهوة أمس)، أو تسجيل «ما صرفت اليوم»."
        : "I can: summarise posted spending (e.g. how much did I spend this month?), prepare drafts (e.g. 25 AED coffee yesterday), or record “didn't spend today”.",
    };
  }
  return {
    intent: "drafts",
    items,
    reply: ar
      ? `حضّرت ${items.length} عملية للمراجعة. راجع الحقول ثم احفظها كمسودة؛ لا يُرحّل شيء قبل أن تضغط «ترحيل».`
      : `Prepared ${items.length} item(s) for review. Check the fields and save as draft; nothing is posted until you press “Post”.`,
  };
}
