import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "../db/client";
import { callSessions, reminderRuns, reminderSettings, whatsappIdentities } from "../db/schema";
import { channelNumberAllowed, getEnv, publicAppUrl } from "../env";
import { resolveWorkspaceAccess } from "../authz/workspace-access";
import { captureOptions, recordNoSpend, resolvePreview, saveDrafts } from "./capture";
import { classify } from "./assistant";
import { callScript } from "./reminders-script";

/**
 * Reminder phone calls through Twilio Programmable Voice.
 *
 * Flow: scheduler → placeReminderCall() creates a call_sessions row and asks
 * Twilio to dial the user's verified number → Twilio fetches TwiML from
 * /api/calls/twilio/voice → <Gather input="speech" language="ar-AE"> asks
 * «هل صرفت شيئًا اليوم؟» → /api/calls/twilio/gather receives the transcript
 * and creates DRAFTS only (posting stays in the app) or records "no spend" →
 * /api/calls/twilio/status closes the reminder run with exactly one outcome.
 *
 * Every Twilio callback is verified with X-Twilio-Signature (HMAC-SHA1 of the
 * full URL + sorted POST params with the auth token). Voicemail (answering
 * machine) gets the neutral message only. No amounts, no balances, no
 * recording; the transcript is not stored.
 */

export type CallFetch = typeof fetch;

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Twilio's request signature: base64(HMAC-SHA1(authToken, url + concat(sorted key+value))). */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + params[k], url);
  return createHmac("sha1", authToken).update(Buffer.from(data, "utf-8")).digest("base64");
}

export function verifyTwilio(url: string, params: Record<string, string>, header: string | null): boolean {
  const token = getEnv().TWILIO_AUTH_TOKEN;
  if (!token || !header) return false;
  const a = Buffer.from(twilioSignature(token, url, params));
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The public URL Twilio called (proxies may rewrite the host; we sign against the configured public URL). */
export function callbackUrl(path: string, query: Record<string, string>) {
  const q = new URLSearchParams(query).toString();
  return `${publicAppUrl()}/api/calls/twilio/${path}${q ? `?${q}` : ""}`;
}

export function callsConfigured() {
  const env = getEnv();
  return env.CALLS_ENABLED && env.CALLS_MODE === "live" && !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER);
}

/**
 * Places the call. Returns the reminder outcome to store now: the final
 * outcome (answered / no_answer / failed) arrives on the status callback.
 */
export async function placeReminderCall(userId: string, phone: string, reminderRunId: string | null, f: CallFetch = fetch) {
  const env = getEnv();
  if (!channelNumberAllowed(phone)) return { outcome: "failed" as const, detail: "number_not_allowlisted" };
  if (!callsConfigured()) return { outcome: "failed" as const, detail: "provider_not_configured" };
  const db = getDb();
  const [session] = await db.insert(callSessions).values({ userId, reminderRunId, provider: "twilio", status: "queued" }).returning({ id: callSessions.id });
  const body = new URLSearchParams({
    To: phone,
    From: env.TWILIO_FROM_NUMBER!,
    Url: callbackUrl("voice", { s: session.id }),
    Method: "POST",
    StatusCallback: callbackUrl("status", { s: session.id }),
    StatusCallbackMethod: "POST",
    MachineDetection: "Enable",
    Timeout: "30",
  });
  try {
    const res = await f(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Calls.json`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as { sid?: string; code?: number };
    if (!res.ok || !json.sid) {
      await db.update(callSessions).set({ status: "failed", outcome: `http_${res.status}${json.code ? `_${json.code}` : ""}`, updatedAt: new Date() }).where(eq(callSessions.id, session.id));
      return { outcome: "failed" as const, detail: `twilio_http_${res.status}` };
    }
    await db.update(callSessions).set({ providerCallId: json.sid, status: "initiated", updatedAt: new Date() }).where(eq(callSessions.id, session.id));
    return { outcome: "sent" as const, detail: "call_placed" };
  } catch {
    await db.update(callSessions).set({ status: "failed", outcome: "network", updatedAt: new Date() }).where(eq(callSessions.id, session.id));
    return { outcome: "failed" as const, detail: "network" };
  }
}

const SAY = `language="ar-AE" voice="Polly.Hala-Neural"`;

/** TwiML for the answered call. Answering machines get the neutral voicemail line only. */
export async function voiceTwiml(sessionId: string, answeredBy: string | undefined) {
  const s = callScript("ar");
  const [session] = await getDb().select().from(callSessions).where(eq(callSessions.id, sessionId));
  if (!session) return `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`;
  if (answeredBy && /^machine|^fax/.test(answeredBy)) {
    await getDb().update(callSessions).set({ status: "voicemail", outcome: "voicemail_no_disclosure", updatedAt: new Date() }).where(eq(callSessions.id, sessionId));
    return `<?xml version="1.0" encoding="UTF-8"?><Response><Say ${SAY}>${xml(s.voicemail)}</Say><Hangup/></Response>`;
  }
  await getDb().update(callSessions).set({ status: "in_progress", updatedAt: new Date() }).where(eq(callSessions.id, sessionId));
  const action = xml(callbackUrl("gather", { s: sessionId }));
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" language="ar-AE" speechTimeout="auto" timeout="6" action="${action}" method="POST"><Say ${SAY}>${xml(`${s.greeting} ${s.question}`)}</Say></Gather><Say ${SAY}>${xml("لم أسمع ردًا. يمكنك إضافة مصروفاتك من التطبيق. مع السلامة.")}</Say><Hangup/></Response>`;
}

/** Handles the spoken answer: drafts only (never posts), or "didn't spend". */
export async function gatherTwiml(sessionId: string, speech: string | undefined) {
  const db = getDb();
  const [session] = await db.select().from(callSessions).where(eq(callSessions.id, sessionId));
  const bye = (t: string) => `<?xml version="1.0" encoding="UTF-8"?><Response><Say ${SAY}>${xml(t)}</Say><Hangup/></Response>`;
  if (!session) return bye("مع السلامة.");
  const text = (speech ?? "").slice(0, 500);
  const [settings] = await db.select().from(reminderSettings).where(eq(reminderSettings.userId, session.userId));
  const ctx = settings?.tenantId ? await resolveWorkspaceAccess(session.userId, settings.tenantId) : null;
  if (!ctx || !ctx.permissions.has("transactions:write")) {
    await db.update(callSessions).set({ outcome: "no_workspace", updatedAt: new Date() }).where(eq(callSessions.id, sessionId));
    return bye("لم أتمكن من التسجيل. أضف مصروفاتك من التطبيق. مع السلامة.");
  }
  if (!text) return bye("لم أسمع ردًا. مع السلامة.");
  if (classify(text) === "no_spend") {
    await recordNoSpend(ctx, "call");
    await markAnswered(session.id, session.reminderRunId, "no_spend", 0);
    return bye("تمام، سجّلت أنك ما صرفت اليوم. مع السلامة.");
  }
  const items = resolvePreview(text, await captureOptions(ctx)).filter((i) => i.amount !== null);
  if (items.length === 0) {
    await markAnswered(session.id, session.reminderRunId, "no_amount", 0);
    return bye("لم أفهم المبلغ. أضفه من التطبيق أو أرسله على واتساب. مع السلامة.");
  }
  const drafts = await saveDrafts(ctx, "call", items, `call:${session.id}`);
  await markAnswered(session.id, session.reminderRunId, "drafts_created", drafts.length);
  return bye(`سجّلت ${drafts.length === 1 ? "مسودة واحدة" : `${drafts.length} مسودات`} للمراجعة في التطبيق. لن يُرحّل شيء قبل أن تؤكده. مع السلامة.`);
}

async function markAnswered(sessionId: string, runId: string | null, outcome: string, draftCount: number) {
  const db = getDb();
  await db.update(callSessions).set({ status: "answered", outcome, draftCount, updatedAt: new Date() }).where(eq(callSessions.id, sessionId));
  if (runId) await db.update(reminderRuns).set({ outcome: "answered", detail: `call_${outcome}`, mode: "live", updatedAt: new Date() }).where(eq(reminderRuns.id, runId));
}

/** Final call status → exactly one reminder outcome. Never retries. */
export async function handleCallStatus(sessionId: string, callStatus: string | undefined, answeredBy: string | undefined) {
  const db = getDb();
  const [session] = await db.select().from(callSessions).where(eq(callSessions.id, sessionId));
  if (!session) return;
  const st = String(callStatus ?? "");
  if (!["completed", "busy", "no-answer", "failed", "canceled"].includes(st)) return;
  const voicemail = (answeredBy && /^machine|^fax/.test(answeredBy)) || session.status === "voicemail";
  const answered = session.status === "answered";
  await db.update(callSessions).set({ status: st, updatedAt: new Date() }).where(eq(callSessions.id, sessionId));
  if (!session.reminderRunId || answered) return;
  const [outcome, detail] = voicemail ? ["no_answer", "voicemail_no_disclosure"] : st === "completed" ? ["no_answer", "hung_up_without_answer"] : st === "failed" ? ["failed", "call_failed"] : ["no_answer", `call_${st.replace("-", "_")}`];
  await db
    .update(reminderRuns)
    .set({ outcome: outcome as "no_answer" | "failed", detail, mode: "live", updatedAt: new Date() })
    .where(eq(reminderRuns.id, session.reminderRunId));
}

/** The verified WhatsApp number doubles as the phone number for calls. */
export async function verifiedPhone(userId: string) {
  const [idn] = await getDb().select({ phone: whatsappIdentities.phoneE164 }).from(whatsappIdentities).where(and(eq(whatsappIdentities.userId, userId), isNull(whatsappIdentities.revokedAt)));
  return idn?.phone ?? null;
}
