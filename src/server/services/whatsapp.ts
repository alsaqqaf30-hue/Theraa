import "server-only";
import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { Money, isCurrencyCode } from "@/lib/money";
import { resolveWorkspaceAccess } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { whatsappIdentities, whatsappInboundEvents, whatsappLinkChallenges, whatsappOutboundMessages } from "../db/schema";
import { getEnv, allowlistedNumbers } from "../env";
import { conflict, notFound, validationFailed } from "../errors";
import { classify } from "./assistant";
import { captureOptions, recordNoSpend, resolvePreview, saveDrafts, type Channel } from "./capture";

/**
 * WhatsApp channel (Phase 5, M11). Inbound: signed webhook → idempotent event
 * row → verified identity → user-chosen workspace (re-authorised every time)
 * → the shared capture pipeline (drafts only; posting happens in the app).
 * Outbound: preview / reminder, logged as status codes only.
 *
 * Modes: `simulation` (default) runs the exact same handler on payloads built
 * and signed by the in-app simulator, labelled «محاكاة فقط». `live` needs a
 * Meta Cloud API app secret; sending additionally needs WHATSAPP_SEND_ENABLED
 * and, while testing, a number in CHANNEL_TEST_ALLOWLIST.
 */

const LINK_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const E164 = /^\+[1-9]\d{7,14}$/;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function whatsappMode() {
  return getEnv().WHATSAPP_MODE;
}

/** The secret webhook signatures are checked against; null = channel unavailable. */
export function webhookSecret(): string | null {
  const env = getEnv();
  if (env.WHATSAPP_APP_SECRET) return env.WHATSAPP_APP_SECRET;
  if (env.WHATSAPP_MODE === "simulation") return createHmac("sha256", env.BETTER_AUTH_SECRET).update("tharaa-whatsapp-simulation").digest("hex");
  return null;
}

export function signPayload(raw: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
}

export function verifySignature(raw: string, header: string | null, secret: string): boolean {
  if (!header || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  const a = Buffer.from(signPayload(raw, secret));
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

const senderHash = (phone: string) => sha256(`${getEnv().BETTER_AUTH_SECRET}:${phone}`);

// ------------------------------------------------------------------- linking

export async function createLinkChallenge(userId: string, phoneInput: string) {
  const phone = phoneInput.replace(/[\s()-]/g, "");
  if (!E164.test(phone)) throw validationFailed([{ path: ["phone"], message: "Use international format, e.g. +9715XXXXXXXX", code: "invalid_phone" }]);
  const db = getDb();
  const [taken] = await db.select({ userId: whatsappIdentities.userId }).from(whatsappIdentities).where(and(eq(whatsappIdentities.phoneE164, phone), isNull(whatsappIdentities.revokedAt)));
  if (taken && taken.userId !== userId) throw conflict("This number cannot be linked");
  const [recent] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(whatsappLinkChallenges)
    .where(and(eq(whatsappLinkChallenges.userId, userId), gt(whatsappLinkChallenges.createdAt, new Date(Date.now() - 3600_000))));
  if ((recent?.n ?? 0) >= 5) throw conflict("Too many link attempts; try again in an hour");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAt = new Date(Date.now() + LINK_TTL_MS);
  await db.insert(whatsappLinkChallenges).values({ userId, phoneE164: phone, codeHash: sha256(`${phone}:${code}`), expiresAt });
  return { phone, code, message: `THARAA ${code}`, expiresAt: expiresAt.toISOString() };
}

export async function phoneLinkedToOtherUser(phone: string, userId: string) {
  const normalized = `+${phone.replace(/\D/g, "")}`;
  const [row] = await getDb().select({ userId: whatsappIdentities.userId }).from(whatsappIdentities).where(and(eq(whatsappIdentities.phoneE164, normalized), isNull(whatsappIdentities.revokedAt)));
  return !!row && row.userId !== userId;
}

export async function getIdentity(userId: string) {
  const [row] = await getDb().select().from(whatsappIdentities).where(and(eq(whatsappIdentities.userId, userId), isNull(whatsappIdentities.revokedAt)));
  return row ?? null;
}

export async function updateIdentityPrefs(userId: string, prefs: { defaultTenantId?: string | null; allowPreviews?: boolean; allowReminders?: boolean }) {
  const identity = await getIdentity(userId);
  if (!identity) throw notFound("No linked WhatsApp number");
  if (prefs.defaultTenantId) {
    // The workspace is chosen here, in the authenticated app — never inferred from the phone number.
    const ctx = await resolveWorkspaceAccess(userId, prefs.defaultTenantId);
    if (!ctx || !ctx.permissions.has("transactions:write")) throw notFound("Workspace not found");
  }
  await getDb()
    .update(whatsappIdentities)
    .set({
      ...(prefs.defaultTenantId !== undefined ? { defaultTenantId: prefs.defaultTenantId } : {}),
      ...(prefs.allowPreviews !== undefined ? { allowPreviews: prefs.allowPreviews } : {}),
      ...(prefs.allowReminders !== undefined ? { allowReminders: prefs.allowReminders } : {}),
    })
    .where(eq(whatsappIdentities.id, identity.id));
  return getIdentity(userId);
}

export async function unlinkIdentity(userId: string) {
  await getDb().update(whatsappIdentities).set({ revokedAt: new Date() }).where(and(eq(whatsappIdentities.userId, userId), isNull(whatsappIdentities.revokedAt)));
}

async function tryLink(phone: string, text: string): Promise<{ outcome: string; identityId?: string }> {
  const m = /(?:tharaa|ثراء)\D{0,3}(\d{6})/i.exec(text.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))));
  if (!m) return { outcome: "unlinked" };
  const db = getDb();
  return db.transaction(async (tx) => {
    const [ch] = await tx
      .select()
      .from(whatsappLinkChallenges)
      .where(and(eq(whatsappLinkChallenges.phoneE164, phone), isNull(whatsappLinkChallenges.consumedAt), gt(whatsappLinkChallenges.expiresAt, new Date())))
      .orderBy(desc(whatsappLinkChallenges.createdAt))
      .limit(1)
      .for("update");
    if (!ch || ch.attempts >= MAX_ATTEMPTS) return { outcome: "link_failed" };
    const ok = sha256(`${phone}:${m[1]}`) === ch.codeHash;
    if (!ok) {
      await tx.update(whatsappLinkChallenges).set({ attempts: ch.attempts + 1 }).where(eq(whatsappLinkChallenges.id, ch.id));
      return { outcome: "link_failed" };
    }
    await tx.update(whatsappLinkChallenges).set({ consumedAt: new Date() }).where(eq(whatsappLinkChallenges.id, ch.id));
    await tx.update(whatsappIdentities).set({ revokedAt: new Date() }).where(and(eq(whatsappIdentities.userId, ch.userId), isNull(whatsappIdentities.revokedAt)));
    const [idn] = await tx.insert(whatsappIdentities).values({ userId: ch.userId, phoneE164: phone, verifiedAt: new Date() }).returning({ id: whatsappIdentities.id });
    return { outcome: "linked", identityId: idn.id };
  });
}

// ------------------------------------------------------------------ outbound

export type OutboundPurpose = "link_confirmed" | "draft_preview" | "choose_workspace" | "open_app" | "manual_fallback" | "reminder" | "opted_out";

/**
 * Sends (or, by default, only simulates) one message. The text is passed to
 * the provider and NEVER stored; the log keeps purpose and status only. A
 * dedupe key makes a retried trigger a no-op.
 */
export async function sendWhatsApp(identityId: string | null, phone: string, purpose: OutboundPurpose, text: string, dedupeKey: string | null) {
  const env = getEnv();
  const db = getDb();
  const live = env.WHATSAPP_MODE === "live";
  let status: "simulated" | "sent" | "failed" | "blocked" = "simulated";
  let errorCode: string | null = null;
  let providerMessageId: string | null = null;
  const inserted = await db
    .insert(whatsappOutboundMessages)
    .values({ identityId, purpose, dedupeKey, mode: live ? "live" : "simulation", status: "simulated" })
    .onConflictDoNothing()
    .returning({ id: whatsappOutboundMessages.id });
  if (!inserted[0]) return { status: "duplicate" as const };
  if (live) {
    if (!env.WHATSAPP_SEND_ENABLED) [status, errorCode] = ["blocked", "sending_disabled"];
    else if (!allowlistedNumbers().has(phone)) [status, errorCode] = ["blocked", "number_not_allowlisted"];
    else if (!env.WHATSAPP_ACCESS_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) [status, errorCode] = ["blocked", "credentials_missing"];
    else if (purpose === "reminder" && !env.WHATSAPP_REMINDER_TEMPLATE) [status, errorCode] = ["blocked", "template_missing"];
    else {
      try {
        const body =
          purpose === "reminder"
            ? { messaging_product: "whatsapp", to: phone.slice(1), type: "template", template: { name: env.WHATSAPP_REMINDER_TEMPLATE, language: { code: "ar" } } }
            : { messaging_product: "whatsapp", to: phone.slice(1), type: "text", text: { body: text } };
        const res = await fetch(`https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
          method: "POST",
          headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
        const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { code?: number } };
        if (res.ok && json.messages?.[0]?.id) [status, providerMessageId] = ["sent", json.messages[0].id];
        else [status, errorCode] = ["failed", `http_${res.status}${json.error?.code ? `_${json.error.code}` : ""}`];
      } catch {
        [status, errorCode] = ["failed", "network"];
      }
    }
  }
  await db.update(whatsappOutboundMessages).set({ status, errorCode, providerMessageId, updatedAt: new Date() }).where(eq(whatsappOutboundMessages.id, inserted[0].id));
  return { status, errorCode };
}

// ------------------------------------------------------------------- inbound

interface MetaMessage {
  from?: string;
  id?: string;
  type?: string;
  text?: { body?: string };
  audio?: { id?: string };
  /** SIMULATION ONLY: stands in for a transcription provider. Ignored in live mode. */
  simulated_transcript?: string;
}
interface MetaStatus {
  id?: string;
  status?: string;
}

const STOP = /^(stop|unsubscribe|إيقاف|ايقاف|الغاء الاشتراك|إلغاء الاشتراك)$/i;

const fmt = (minor: bigint | null, currency: string | null) => (minor !== null && currency && isCurrencyCode(currency) ? Money.ofMinor(minor, currency).format("ar") : "—");

async function processMessage(msg: MetaMessage): Promise<string> {
  const env = getEnv();
  if (!msg.id || !msg.from || !/^\d{8,15}$/.test(msg.from)) return "malformed";
  const phone = `+${msg.from}`;
  const db = getDb();
  const [ev] = await db
    .insert(whatsappInboundEvents)
    .values({ providerMessageId: msg.id, senderHash: senderHash(phone), messageType: String(msg.type ?? "unknown").slice(0, 20), outcome: "processing", mode: env.WHATSAPP_MODE })
    .onConflictDoNothing()
    .returning({ id: whatsappInboundEvents.id });
  if (!ev) return "duplicate";

  const finish = async (outcome: string, identityId: string | null = null, draftCount = 0) => {
    await db.update(whatsappInboundEvents).set({ outcome, identityId, draftCount }).where(eq(whatsappInboundEvents.id, ev.id));
    return outcome;
  };
  const text = (msg.type === "text" ? msg.text?.body : msg.type === "audio" && env.WHATSAPP_MODE === "simulation" ? msg.simulated_transcript : undefined)?.slice(0, 500) ?? "";

  const [identity] = await db.select().from(whatsappIdentities).where(and(eq(whatsappIdentities.phoneE164, phone), isNull(whatsappIdentities.revokedAt)));
  if (!identity) {
    // Unknown number: never reveals whether an account exists and returns no data.
    const r = msg.type === "text" ? await tryLink(phone, text) : { outcome: "unlinked" };
    if (r.outcome === "linked") await sendWhatsApp(r.identityId!, phone, "link_confirmed", "تم ربط رقمك بثراء. اختر مساحة العمل الافتراضية من داخل التطبيق.", `link:${msg.id}`);
    return finish(r.outcome, r.identityId ?? null);
  }

  if (STOP.test(text.trim())) {
    await db.update(whatsappIdentities).set({ allowPreviews: false, allowReminders: false }).where(eq(whatsappIdentities.id, identity.id));
    await sendWhatsApp(identity.id, phone, "opted_out", "تم إيقاف رسائل ثراء. يمكنك تفعيلها من التطبيق.", `stop:${msg.id}`);
    return finish("opted_out", identity.id);
  }
  if (!identity.defaultTenantId) {
    await sendWhatsApp(identity.id, phone, "choose_workspace", "اختر مساحة العمل الافتراضية لواتساب من إعدادات ثراء أولًا.", `ws:${msg.id}`);
    return finish("no_workspace", identity.id);
  }
  const ctx = await resolveWorkspaceAccess(identity.userId, identity.defaultTenantId);
  if (!ctx || !ctx.permissions.has("transactions:write")) return finish("forbidden", identity.id);

  if (msg.type === "audio" && !text) {
    await sendWhatsApp(identity.id, phone, "manual_fallback", "لم نتمكن من تحويل الملاحظة الصوتية. اكتب المصروف نصًا أو أضفه من التطبيق.", `fb:${msg.id}`);
    return finish("voice_unavailable", identity.id);
  }
  if (msg.type !== "text" && msg.type !== "audio") return finish("unsupported_type", identity.id);

  const channel: Channel = msg.type === "audio" ? "whatsapp_voice" : "whatsapp_text";
  const intent = classify(text);
  if (intent === "no_spend") {
    await recordNoSpend(ctx, channel);
    return finish("no_spend", identity.id);
  }
  if (intent === "summary" || intent === "refused") {
    // Safe disclosure: no totals or balances over WhatsApp.
    await sendWhatsApp(identity.id, phone, "open_app", "للاطلاع على المبالغ والتقارير افتح تطبيق ثراء وسجّل الدخول.", `app:${msg.id}`);
    return finish(intent, identity.id);
  }
  const items = resolvePreview(text, await captureOptions(ctx)).filter((i) => i.amount !== null);
  if (items.length === 0) {
    await sendWhatsApp(identity.id, phone, "manual_fallback", "لم أجد مبلغًا. مثال: ٢٥ درهم قهوة أمس", `fb:${msg.id}`);
    return finish("no_amount", identity.id);
  }
  const drafts = await saveDrafts(ctx, channel, items, msg.id);
  if (identity.allowPreviews) {
    const lines = drafts.map((d, i) => `${i + 1}) ${fmt(d.amountMinor, d.currency)} · ${d.date ?? "—"} · ${d.description ?? ""}${d.missing.length ? " (ناقص)" : ""}`);
    await sendWhatsApp(identity.id, phone, "draft_preview", `مسودة ثراء:\n${lines.join("\n")}\nراجعها ورحّلها من التطبيق.`, `preview:${msg.id}`);
  }
  return finish("drafts_created", identity.id, drafts.length);
}

/**
 * Webhook entry point (route handler and simulator share it). Returns the HTTP
 * status: 503 channel not configured, 401 bad signature, 400 malformed, 200 ok.
 */
export async function handleWebhook(raw: string, signature: string | null): Promise<{ status: number; outcomes: string[] }> {
  const secret = webhookSecret();
  if (!secret) return { status: 503, outcomes: ["unavailable"] };
  if (raw.length > 256 * 1024 || !verifySignature(raw, signature, secret)) return { status: 401, outcomes: ["bad_signature"] };
  let payload: { entry?: { changes?: { value?: { messages?: MetaMessage[]; statuses?: MetaStatus[] } }[] }[] };
  try {
    payload = JSON.parse(raw);
  } catch {
    return { status: 400, outcomes: ["malformed"] };
  }
  const outcomes: string[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const m of change.value?.messages ?? []) outcomes.push(await processMessage(m));
      for (const s of change.value?.statuses ?? []) {
        if (!s.id || !["sent", "delivered", "read", "failed"].includes(String(s.status))) continue;
        await getDb()
          .update(whatsappOutboundMessages)
          .set({ status: s.status as "sent" | "delivered" | "read" | "failed", updatedAt: new Date() })
          .where(eq(whatsappOutboundMessages.providerMessageId, s.id));
        outcomes.push(`status_${s.status}`);
      }
    }
  }
  return { status: 200, outcomes };
}

/** Builds a Meta-shaped payload (used by the simulator and tests). */
export function buildInboundPayload(m: { from: string; id: string; type: "text" | "audio"; body?: string; transcript?: string }) {
  const message: MetaMessage = { from: m.from.replace(/^\+/, ""), id: m.id, type: m.type };
  if (m.type === "text") message.text = { body: m.body ?? "" };
  else {
    message.audio = { id: `sim-audio-${m.id}` };
    if (m.transcript) message.simulated_transcript = m.transcript;
  }
  return JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "simulation", changes: [{ field: "messages", value: { messaging_product: "whatsapp", messages: [{ ...message, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });
}

/** SIMULATION ONLY («محاكاة فقط»): signs a payload with the simulation secret and runs the real handler. */
export async function simulateInbound(m: Parameters<typeof buildInboundPayload>[0], opts: { forge?: boolean } = {}) {
  if (whatsappMode() !== "simulation") throw conflict("The simulator is disabled in live mode");
  const raw = buildInboundPayload(m);
  const secret = webhookSecret()!;
  const sig = opts.forge ? signPayload(raw, "forged-secret-0000000000") : signPayload(raw, secret);
  return handleWebhook(raw, sig);
}

export async function recentChannelLog(identityId: string | null) {
  const db = getDb();
  const inbound = identityId
    ? await db.select({ outcome: whatsappInboundEvents.outcome, type: whatsappInboundEvents.messageType, mode: whatsappInboundEvents.mode, at: whatsappInboundEvents.receivedAt, drafts: whatsappInboundEvents.draftCount }).from(whatsappInboundEvents).where(eq(whatsappInboundEvents.identityId, identityId)).orderBy(desc(whatsappInboundEvents.receivedAt)).limit(10)
    : [];
  const outbound = identityId
    ? await db.select({ purpose: whatsappOutboundMessages.purpose, status: whatsappOutboundMessages.status, mode: whatsappOutboundMessages.mode, error: whatsappOutboundMessages.errorCode, at: whatsappOutboundMessages.createdAt }).from(whatsappOutboundMessages).where(eq(whatsappOutboundMessages.identityId, identityId)).orderBy(desc(whatsappOutboundMessages.createdAt)).limit(10)
    : [];
  return { inbound, outbound };
}
