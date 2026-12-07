import "server-only";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { reminderRuns, reminderSettings, reminderSlots, whatsappIdentities } from "../db/schema";
import { channelNumberAllowed, getEnv } from "../env";
import { placeReminderCall } from "./calls";
import { sendPush } from "./push";
import { conflict, notFound, validationFailed } from "../errors";
import { sendWhatsApp } from "./whatsapp";

/**
 * Optional daily follow-up at 10:00, 15:00 and 22:00 (user timezone, default
 * Asia/Dubai). Every slot starts DISABLED. Each user/slot/day has exactly one
 * run row and therefore one outcome: sent, answered, snoozed, no_answer or
 * failed. No channel is retried automatically. Calls are disabled unless
 * CALLS_ENABLED=true, and even then only reach CHANNEL_TEST_ALLOWLIST numbers.
 */

export const SLOTS = ["10:00", "15:00", "22:00"] as const;
export type Slot = (typeof SLOTS)[number];
export type ReminderChannel = "in_app" | "whatsapp" | "call" | "push";
const WINDOW_MS = 60 * 60 * 1000;

export { callScript } from "./reminders-script";

/** Wall-clock HH:MM on `date` in `timeZone` → UTC instant. */
export function zonedInstant(date: string, hhmm: string, timeZone: string): Date {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(guess))
      .map((p) => [p.type, p.value]),
  );
  const asLocal = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return new Date(guess - (asLocal - guess));
}

export async function getReminderSettings(userId: string) {
  const db = getDb();
  const [s] = await db.select().from(reminderSettings).where(eq(reminderSettings.userId, userId));
  const slots = await db.select().from(reminderSlots).where(eq(reminderSlots.userId, userId));
  return {
    tenantId: s?.tenantId ?? null,
    timezone: s?.timezone ?? "Asia/Dubai",
    paused: s?.paused ?? false,
    callRetry: s?.callRetry ?? false,
    slots: SLOTS.map((slot) => {
      const r = slots.find((x) => x.slot === slot);
      return { slot, enabled: r?.enabled ?? false, channel: (r?.channel ?? "in_app") as ReminderChannel };
    }),
  };
}

export interface ReminderSettingsInput {
  tenantId: string | null;
  paused: boolean;
  slots: { slot: Slot; enabled: boolean; channel: ReminderChannel }[];
}

export async function saveReminderSettings(userId: string, input: ReminderSettingsInput) {
  if (input.tenantId) {
    const ctx = await resolveWorkspaceAccess(userId, input.tenantId);
    if (!ctx || !ctx.permissions.has("transactions:write")) throw notFound("Workspace not found");
  }
  if (input.slots.some((s) => s.enabled) && !input.tenantId) {
    throw validationFailed([{ path: ["tenantId"], message: "Choose the workspace the follow-up records into", code: "required" }]);
  }
  await getDb().transaction(async (tx) => {
    await tx
      .insert(reminderSettings)
      .values({ userId, tenantId: input.tenantId, paused: input.paused })
      .onConflictDoUpdate({ target: reminderSettings.userId, set: { tenantId: input.tenantId, paused: input.paused, updatedAt: new Date() } });
    for (const s of input.slots) {
      await tx
        .insert(reminderSlots)
        .values({ userId, slot: s.slot, enabled: s.enabled, channel: s.channel })
        .onConflictDoUpdate({ target: [reminderSlots.userId, reminderSlots.slot], set: { enabled: s.enabled, channel: s.channel } });
    }
  });
  return getReminderSettings(userId);
}

export type CallOutcome = "answered" | "no_answer" | "voicemail" | "failed";
/** SIMULATION hook for tests: decides what the simulated callee does. */
export type CallSimulator = (phone: string) => CallOutcome;

async function dispatch(userId: string, channel: ReminderChannel, runKey: string, simulateCall?: CallSimulator, runId: string | null = null) {
  const env = getEnv();
  if (channel === "in_app") return { outcome: "sent" as const, detail: "in_app_banner", mode: "simulation" as const };
  if (channel === "push") {
    const [st] = await getDb().select({ tenantId: reminderSettings.tenantId }).from(reminderSettings).where(eq(reminderSettings.userId, userId));
    const r = await sendPush(userId, { title: "ثراء", body: "هل صرفت شيئًا اليوم؟ سجّله الآن أو اضغط «ما صرفت».", url: st?.tenantId ? `/app/w/${st.tenantId}/capture` : "/app", tag: `reminder-${runKey}` });
    return r.status === "sent" ? { outcome: "sent" as const, detail: null, mode: "live" as const } : { outcome: "failed" as const, detail: r.detail, mode: "live" as const };
  }
  const [idn] = await getDb().select().from(whatsappIdentities).where(and(eq(whatsappIdentities.userId, userId), sql`${whatsappIdentities.revokedAt} is null`));
  if (channel === "whatsapp") {
    if (!idn) return { outcome: "failed" as const, detail: "no_linked_number", mode: env.WHATSAPP_MODE };
    if (!idn.allowReminders) return { outcome: "failed" as const, detail: "no_consent", mode: env.WHATSAPP_MODE };
    const r = await sendWhatsApp(idn.id, idn.phoneE164, "reminder", "تذكير ثراء: هل صرفت شيئًا اليوم؟ أرسل المبلغ والفئة، أو «ما صرفت».", `reminder:${runKey}`);
    if (r.status === "simulated") return { outcome: "sent" as const, detail: "simulation", mode: "simulation" as const };
    if (r.status === "sent") return { outcome: "sent" as const, detail: null, mode: "live" as const };
    return { outcome: "failed" as const, detail: ("errorCode" in r && r.errorCode) || r.status, mode: env.WHATSAPP_MODE };
  }
  // call
  if (!env.CALLS_ENABLED) return { outcome: "failed" as const, detail: "calls_disabled", mode: env.CALLS_MODE };
  if (!idn) return { outcome: "failed" as const, detail: "no_linked_number", mode: env.CALLS_MODE };
  if (!channelNumberAllowed(idn.phoneE164)) return { outcome: "failed" as const, detail: "number_not_allowlisted", mode: env.CALLS_MODE };
  if (env.CALLS_MODE === "live") {
    const r = await placeReminderCall(userId, idn.phoneE164, runId);
    return { ...r, mode: "live" as const };
  }
  const result = (simulateCall ?? (() => "no_answer"))(idn.phoneE164);
  // Voicemail gets the neutral message only (callScript().voicemail): no amount, no balance.
  if (result === "voicemail") return { outcome: "no_answer" as const, detail: "voicemail_no_disclosure", mode: "simulation" as const };
  if (result === "answered") return { outcome: "answered" as const, detail: "simulation", mode: "simulation" as const };
  if (result === "failed") return { outcome: "failed" as const, detail: "simulation_call_failed", mode: "simulation" as const };
  return { outcome: "no_answer" as const, detail: "simulation", mode: "simulation" as const };
}

/**
 * Scheduler tick (run every few minutes by `pnpm reminders:run` or cron).
 * Creates at most one run per user/slot/day inside the hour after the slot,
 * closes yesterday's unanswered in-app reminders as no_answer, never retries.
 */
export async function runDueReminders(now: Date = new Date(), simulateCall?: CallSimulator) {
  const db = getDb();
  const rows = await db
    .select({ userId: reminderSlots.userId, slot: reminderSlots.slot, channel: reminderSlots.channel, tz: reminderSettings.timezone, paused: reminderSettings.paused })
    .from(reminderSlots)
    .innerJoin(reminderSettings, eq(reminderSettings.userId, reminderSlots.userId))
    .where(eq(reminderSlots.enabled, true));
  const created: { userId: string; slot: string; outcome: string; detail: string | null }[] = [];
  for (const r of rows) {
    if (r.paused) continue;
    const localDate = todayIn(r.tz, now);
    const at = zonedInstant(localDate, r.slot, r.tz);
    if (now < at || now.getTime() - at.getTime() > WINDOW_MS) continue;
    const [claimed] = await db
      .insert(reminderRuns)
      .values({ userId: r.userId, slot: r.slot, localDate, scheduledFor: at, channel: r.channel, mode: "simulation", outcome: "failed", detail: "dispatching" })
      .onConflictDoNothing()
      .returning({ id: reminderRuns.id });
    if (!claimed) continue; // already handled this slot today: no duplicate, no retry
    const res = await dispatch(r.userId, r.channel, `${r.userId}:${r.slot}:${localDate}`, simulateCall, claimed.id);
    await db.update(reminderRuns).set({ outcome: res.outcome, detail: res.detail, mode: res.mode, updatedAt: new Date() }).where(eq(reminderRuns.id, claimed.id));
    created.push({ userId: r.userId, slot: r.slot, outcome: res.outcome, detail: res.detail });
  }
  // In-app reminders nobody answered by the next day are closed as no_answer.
  const yesterdayCut = todayIn("Asia/Dubai", now);
  await db
    .update(reminderRuns)
    .set({ outcome: "no_answer", detail: "not_answered_same_day", updatedAt: new Date() })
    .where(and(inArray(reminderRuns.outcome, ["sent", "snoozed"]), eq(reminderRuns.channel, "in_app"), lt(reminderRuns.localDate, yesterdayCut)));
  return created;
}

/** The in-app follow-up banner: the newest open reminder of today (sent, or snoozed and due again). */
export async function openInAppReminder(userId: string, now: Date = new Date()) {
  const s = await getReminderSettings(userId);
  const rows = await getDb()
    .select()
    .from(reminderRuns)
    .where(and(eq(reminderRuns.userId, userId), eq(reminderRuns.localDate, todayIn(s.timezone, now)), eq(reminderRuns.channel, "in_app"), inArray(reminderRuns.outcome, ["sent", "snoozed"])));
  const [settings] = await getDb().select({ snoozedUntil: reminderSettings.snoozedUntil }).from(reminderSettings).where(eq(reminderSettings.userId, userId));
  const due = rows.filter((r) => r.outcome === "sent" || !settings?.snoozedUntil || settings.snoozedUntil <= now);
  return due.sort((a, b) => b.scheduledFor.getTime() - a.scheduledFor.getTime())[0] ?? null;
}

/** User answers a reminder (added an expense / "didn't spend") or snoozes it for an hour. */
export async function respondToReminder(userId: string, runId: string, action: "answered" | "snooze", now: Date = new Date()) {
  const db = getDb();
  const [run] = await db.select().from(reminderRuns).where(and(eq(reminderRuns.id, runId), eq(reminderRuns.userId, userId)));
  if (!run) throw notFound("Reminder not found");
  if (!["sent", "snoozed"].includes(run.outcome)) throw conflict("This reminder is already closed");
  if (action === "snooze") {
    await db.update(reminderSettings).set({ snoozedUntil: new Date(now.getTime() + WINDOW_MS) }).where(eq(reminderSettings.userId, userId));
    await db.update(reminderRuns).set({ outcome: "snoozed", updatedAt: now }).where(eq(reminderRuns.id, runId));
  } else {
    await db.update(reminderRuns).set({ outcome: "answered", updatedAt: now }).where(eq(reminderRuns.id, runId));
  }
  return { id: runId, outcome: action === "snooze" ? "snoozed" : "answered" };
}

export async function recentRuns(userId: string) {
  return getDb().select().from(reminderRuns).where(eq(reminderRuns.userId, userId)).orderBy(sql`${reminderRuns.scheduledFor} desc`).limit(15);
}
