import "server-only";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { getDb } from "../db/client";
import { aiPendingActions, callSessions, reminderRuns, whatsappIdentities, whatsappOutboundMessages } from "../db/schema";
import { getEnv } from "../env";
import { listWorkspacesForUser } from "./workspaces";

/**
 * M25-F24 support and operational settings. Integration health for the signed-in user only: whether each
 * provider is configured (never the key itself), its mode, and the latest failure as an error CODE with a
 * support reference (the row id) and time. Nothing here returns amounts, descriptions, phone numbers,
 * message text or tokens; the diagnostics bundle is built from the same safe fields.
 */

export type HealthState = "off" | "simulation" | "ready" | "error";
export interface IntegrationHealth {
  key: "ai" | "vision" | "whatsapp" | "voice_notes" | "push" | "calls" | "scheduler";
  state: HealthState;
  configured: boolean;
  mode: "simulation" | "live" | null;
  /** Safe reason when off (which setting is missing), never a value. */
  missing: string[];
  lastError: { code: string; reference: string; at: string } | null;
  lastSuccessAt: string | null;
}

const WINDOW_DAYS = 14;
const since = () => new Date(Date.now() - WINDOW_DAYS * 86_400_000);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export async function integrationHealth(userId: string): Promise<IntegrationHealth[]> {
  const env = getEnv();
  const db = getDb();
  const from = since();
  const out: IntegrationHealth[] = [];

  // AI agent (Anthropic) and vision reading share the key.
  const [aiFail] = await db
    .select({ id: aiPendingActions.id, code: aiPendingActions.errorCode, at: aiPendingActions.decidedAt })
    .from(aiPendingActions)
    .where(and(eq(aiPendingActions.userId, userId), eq(aiPendingActions.status, "failed"), gte(aiPendingActions.createdAt, from)))
    .orderBy(desc(aiPendingActions.createdAt))
    .limit(1);
  const [aiOk] = await db
    .select({ at: aiPendingActions.decidedAt })
    .from(aiPendingActions)
    .where(and(eq(aiPendingActions.userId, userId), eq(aiPendingActions.status, "confirmed")))
    .orderBy(desc(aiPendingActions.decidedAt))
    .limit(1);
  const ai = !!env.ANTHROPIC_API_KEY;
  out.push({
    key: "ai",
    configured: ai,
    mode: ai ? "live" : null,
    missing: ai ? [] : ["ANTHROPIC_API_KEY"],
    lastError: aiFail ? { code: aiFail.code ?? "failed", reference: aiFail.id, at: iso(aiFail.at) ?? "" } : null,
    lastSuccessAt: iso(aiOk?.at),
    state: !ai ? "off" : aiFail && (!aiOk?.at || (aiFail.at && aiFail.at > aiOk.at)) ? "error" : "ready",
  });
  out.push({ key: "vision", configured: ai, mode: ai ? "live" : null, missing: ai ? [] : ["ANTHROPIC_API_KEY"], lastError: null, lastSuccessAt: null, state: ai ? "ready" : "off" });

  // WhatsApp: outbound log rows of this user's identity.
  const ids = (await db.select({ id: whatsappIdentities.id }).from(whatsappIdentities).where(eq(whatsappIdentities.userId, userId))).map((r) => r.id);
  const live = env.WHATSAPP_MODE === "live";
  const waMissing = live ? [!env.WHATSAPP_ACCESS_TOKEN && "WHATSAPP_ACCESS_TOKEN", !env.WHATSAPP_PHONE_NUMBER_ID && "WHATSAPP_PHONE_NUMBER_ID", !env.WHATSAPP_SEND_ENABLED && "WHATSAPP_SEND_ENABLED"].filter((x): x is string => !!x) : [];
  let waFail: { id: string; code: string | null; at: Date } | undefined;
  let waOk: { at: Date } | undefined;
  if (ids.length) {
    [waFail] = await db
      .select({ id: whatsappOutboundMessages.id, code: whatsappOutboundMessages.errorCode, at: whatsappOutboundMessages.createdAt })
      .from(whatsappOutboundMessages)
      .where(and(inArray(whatsappOutboundMessages.identityId, ids), inArray(whatsappOutboundMessages.status, ["failed", "blocked"]), gte(whatsappOutboundMessages.createdAt, from)))
      .orderBy(desc(whatsappOutboundMessages.createdAt))
      .limit(1);
    [waOk] = await db
      .select({ at: whatsappOutboundMessages.createdAt })
      .from(whatsappOutboundMessages)
      .where(and(inArray(whatsappOutboundMessages.identityId, ids), inArray(whatsappOutboundMessages.status, ["sent", "delivered", "read", "simulated"])))
      .orderBy(desc(whatsappOutboundMessages.createdAt))
      .limit(1);
  }
  out.push({
    key: "whatsapp",
    configured: live ? waMissing.length === 0 : true,
    mode: live ? "live" : "simulation",
    missing: waMissing,
    lastError: waFail ? { code: waFail.code ?? "failed", reference: waFail.id, at: waFail.at.toISOString() } : null,
    lastSuccessAt: iso(waOk?.at),
    state: !live ? "simulation" : waMissing.length ? "off" : waFail && (!waOk || waFail.at > waOk.at) ? "error" : "ready",
  });
  const stt = !!env.OPENAI_API_KEY && live;
  out.push({ key: "voice_notes", configured: stt, mode: live ? "live" : "simulation", missing: env.OPENAI_API_KEY ? [] : ["OPENAI_API_KEY"], lastError: null, lastSuccessAt: null, state: !live ? "simulation" : stt ? "ready" : "off" });

  // Web Push.
  const push = !!env.VAPID_PUBLIC_KEY && !!env.VAPID_PRIVATE_KEY;
  out.push({ key: "push", configured: push, mode: push ? "live" : null, missing: push ? [] : ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"], lastError: null, lastSuccessAt: null, state: push ? "ready" : "off" });

  // Calls (Twilio).
  const callsLive = env.CALLS_ENABLED && env.CALLS_MODE === "live";
  const callMissing = callsLive ? [!env.TWILIO_ACCOUNT_SID && "TWILIO_ACCOUNT_SID", !env.TWILIO_AUTH_TOKEN && "TWILIO_AUTH_TOKEN", !env.TWILIO_FROM_NUMBER && "TWILIO_FROM_NUMBER"].filter((x): x is string => !!x) : env.CALLS_ENABLED ? [] : ["CALLS_ENABLED"];
  const [callFail] = await db
    .select({ id: callSessions.id, status: callSessions.status, outcome: callSessions.outcome, at: callSessions.updatedAt })
    .from(callSessions)
    .where(and(eq(callSessions.userId, userId), inArray(callSessions.status, ["failed", "busy", "no-answer", "canceled"]), gte(callSessions.createdAt, from)))
    .orderBy(desc(callSessions.createdAt))
    .limit(1);
  out.push({
    key: "calls",
    configured: env.CALLS_ENABLED && callMissing.length === 0,
    mode: env.CALLS_ENABLED ? env.CALLS_MODE : null,
    missing: callMissing,
    lastError: callFail ? { code: callFail.outcome && /^[a-z0-9_:-]{1,40}$/i.test(callFail.outcome) ? callFail.outcome : `call_${callFail.status}`, reference: callFail.id, at: callFail.at.toISOString() } : null,
    lastSuccessAt: null,
    state: !env.CALLS_ENABLED ? "off" : env.CALLS_MODE === "simulation" ? "simulation" : callMissing.length ? "off" : callFail ? "error" : "ready",
  });

  // Hosted scheduler: reminder runs for this user.
  const [lastRun] = await db.select({ at: reminderRuns.createdAt }).from(reminderRuns).where(eq(reminderRuns.userId, userId)).orderBy(desc(reminderRuns.createdAt)).limit(1);
  const [runFail] = await db
    .select({ id: reminderRuns.id, detail: reminderRuns.detail, at: reminderRuns.createdAt })
    .from(reminderRuns)
    .where(and(eq(reminderRuns.userId, userId), eq(reminderRuns.outcome, "failed"), gte(reminderRuns.createdAt, from)))
    .orderBy(desc(reminderRuns.createdAt))
    .limit(1);
  const cron = !!env.CRON_SECRET;
  out.push({
    key: "scheduler",
    configured: cron,
    mode: cron ? "live" : null,
    missing: cron ? [] : ["CRON_SECRET"],
    // detail holds short codes such as "push_failed"; keep only a code-shaped value.
    lastError: runFail ? { code: /^[a-z0-9_:-]{1,40}$/i.test(runFail.detail ?? "") ? runFail.detail! : "failed", reference: runFail.id, at: runFail.at.toISOString() } : null,
    lastSuccessAt: iso(lastRun?.at),
    state: !cron ? "off" : runFail && (!lastRun || runFail.at >= lastRun.at) ? "error" : "ready",
  });
  return out;
}

/** A copyable bundle for support: versions, settings that are on/off, states and error codes. No financial or personal text. */
export async function diagnostics(userId: string, locale: string) {
  const env = getEnv();
  const health = await integrationHealth(userId);
  const ws = await listWorkspacesForUser(userId);
  return {
    generatedAt: new Date().toISOString(),
    app: { name: "tharaa", version: process.env.npm_package_version ?? "0.1.0", node: process.version, environment: env.APP_ENV },
    locale,
    workspaces: { count: ws.length, kinds: [...new Set(ws.map((w) => w.kind))].sort() },
    integrations: health.map((h) => ({ key: h.key, state: h.state, mode: h.mode, missing: h.missing, lastErrorCode: h.lastError?.code ?? null, lastErrorReference: h.lastError?.reference ?? null })),
    note: "No amounts, descriptions, names, phone numbers, emails or keys are included.",
  };
}
