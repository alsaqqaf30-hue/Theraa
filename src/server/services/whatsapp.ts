import "server-only";
import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { resolveWorkspaceAccess } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { captureDrafts, whatsappIdentities, whatsappInboundEvents, whatsappLinkChallenges, whatsappOutboundMessages } from "../db/schema";
import { channelNumberAllowed, getEnv } from "../env";
import { conflict, notFound, validationFailed } from "../errors";
import { WHATSAPP_SAFE_TOOLS, decideAgentAction, runAgent } from "./agent";
import { classify, runAssistant } from "./assistant";
import { captureOptions, discardDraft, listDrafts, postDraft, recordNoSpend, resolvePreview, saveDrafts, type Channel } from "./capture";
import { looksLikeBankAlert, redact } from "@/lib/capture/sms";
import { isTransferCommand, parseTransferCommand } from "@/lib/capture/transfer";
import { addDays, todayIn } from "@/lib/capture/parse";
import { proposeTransferAction } from "./agent";
import { RECEIPT_PROMPT, readReceiptTranscript } from "./receipts";
import { extractFromText } from "./sms";
import { downloadWhatsAppMedia, transcribeAudio } from "./stt";
import { checkFile, visionTranscriber, type MediaType, type Transcribe } from "./vision";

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

export async function updateIdentityPrefs(userId: string, prefs: { defaultTenantId?: string | null; allowPreviews?: boolean; allowReminders?: boolean; allowSummaries?: boolean }) {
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
      ...(prefs.allowSummaries !== undefined ? { allowSummaries: prefs.allowSummaries } : {}),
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
    const [idn] = await tx.insert(whatsappIdentities).values({ userId: ch.userId, phoneE164: phone, verifiedAt: new Date(), lastInboundAt: new Date() }).returning({ id: whatsappIdentities.id });
    return { outcome: "linked", identityId: idn.id };
  });
}

// ------------------------------------------------------------------ outbound

export type OutboundPurpose = "link_confirmed" | "draft_preview" | "choose_workspace" | "open_app" | "manual_fallback" | "reminder" | "opted_out" | "summary" | "assistant_reply" | "action_result" | "notice";

/** Reply buttons (max 3, title ≤ 20 chars, id ≤ 256 chars). */
export interface WaButton {
  id: string;
  title: string;
}

const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Sends (or, by default, only simulates) one message. The text is passed to
 * the provider and NEVER stored; the log keeps purpose and status only. A
 * dedupe key makes a retried trigger a no-op.
 */
const SEND_ATTEMPTS = 3;
const BACKOFF_MS = [500, 2000];
/** Meta Cloud API throttling / temporary errors (rate limits, service unavailable). */
const TRANSIENT_META_CODES = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131056]);

export async function sendWhatsApp(identityId: string | null, phone: string, purpose: OutboundPurpose, text: string, dedupeKey: string | null, opts: { buttons?: WaButton[]; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}) {
  const env = getEnv();
  let attempts = 0;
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
    else if (!channelNumberAllowed(phone)) [status, errorCode] = ["blocked", "number_not_allowlisted"];
    else if (!env.WHATSAPP_ACCESS_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) [status, errorCode] = ["blocked", "credentials_missing"];
    else if (purpose === "reminder" && !env.WHATSAPP_REMINDER_TEMPLATE) [status, errorCode] = ["blocked", "template_missing"];
    else if (purpose !== "reminder" && !(await insideServiceWindow(identityId)) && !(purpose === "notice" && env.WHATSAPP_NOTICE_TEMPLATE)) [status, errorCode] = ["blocked", "outside_service_window"];
    else {
      const to = phone.slice(1);
      // Outside the 24h window a proactive notice falls back to the approved neutral template.
      const template = purpose === "reminder" ? env.WHATSAPP_REMINDER_TEMPLATE : purpose === "notice" && !(await insideServiceWindow(identityId)) ? env.WHATSAPP_NOTICE_TEMPLATE : undefined;
      const body =
        template
          ? { messaging_product: "whatsapp", to, type: "template", template: { name: template, language: { code: env.WHATSAPP_TEMPLATE_LANG } } }
          : opts.buttons?.length
            ? { messaging_product: "whatsapp", recipient_type: "individual", to, type: "interactive", interactive: { type: "button", body: { text: text.slice(0, 1024) }, action: { buttons: opts.buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) } })) } } }
            : { messaging_product: "whatsapp", to, type: "text", text: { body: text.slice(0, 4096) } };
      // M11-F19: transient failures (network, 429, 5xx, Meta throttling) are retried with backoff;
      // a permanent failure (other 4xx: bad number, template, token) stops at once and stays visible in the log.
      const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
      for (let attempt = 1; attempt <= SEND_ATTEMPTS; attempt++) {
        attempts = attempt;
        let transient = false;
        try {
          const res = await (opts.fetchImpl ?? fetch)(`https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
            method: "POST",
            headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, "content-type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
          });
          const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { code?: number } };
          if (res.ok && json.messages?.[0]?.id) {
            [status, providerMessageId, errorCode] = ["sent", json.messages[0].id, null];
            break;
          }
          [status, errorCode] = ["failed", `http_${res.status}${json.error?.code ? `_${json.error.code}` : ""}`];
          transient = res.status === 429 || res.status >= 500 || TRANSIENT_META_CODES.has(json.error?.code ?? 0);
        } catch {
          [status, errorCode, transient] = ["failed", "network", true];
        }
        if (!transient) break;
        if (attempt < SEND_ATTEMPTS) await sleep(BACKOFF_MS[attempt - 1]);
      }
    }
  }
  await db.update(whatsappOutboundMessages).set({ status, errorCode, providerMessageId, attempts, updatedAt: new Date() }).where(eq(whatsappOutboundMessages.id, inserted[0].id));
  return { status, errorCode };
}

/** Free-form (non-template) messages are allowed only within 24 hours of the user's last message (Meta policy, M11-F18). */
async function insideServiceWindow(identityId: string | null) {
  if (!identityId) return true; // replying to the message that is being linked right now
  const [row] = await getDb().select({ at: whatsappIdentities.lastInboundAt }).from(whatsappIdentities).where(eq(whatsappIdentities.id, identityId));
  return !!row?.at && Date.now() - row.at.getTime() < SERVICE_WINDOW_MS;
}

// ------------------------------------------------------------------- inbound

interface MetaMessage {
  from?: string;
  id?: string;
  type?: string;
  text?: { body?: string };
  audio?: { id?: string; mime_type?: string };
  image?: { id?: string; mime_type?: string };
  document?: { id?: string; mime_type?: string; filename?: string };
  /** SIMULATION ONLY: stands in for the vision transcription of an image. Ignored in live mode. */
  simulated_text?: string;
  interactive?: { type?: string; button_reply?: { id?: string; title?: string } };
  /** SIMULATION ONLY: stands in for a transcription provider. Ignored in live mode. */
  simulated_transcript?: string;
}
interface MetaStatus {
  id?: string;
  status?: string;
}

const STOP = /^(stop|unsubscribe|إيقاف|ايقاف|الغاء الاشتراك|إلغاء الاشتراك)$/i;

const fmt = (minor: bigint | null, currency: string | null) => (minor !== null && currency && isCurrencyCode(currency) ? Money.ofMinor(minor, currency).format("ar") : "—");

const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** Confirm/cancel buttons under a draft preview (M11-F13). ids: post:<id,id> / discard:<id,id> / act:<agent action id> / actx:<id>. */
function draftButtons(ids: string[], canPost: boolean): WaButton[] {
  const joined = ids.join(",");
  return [...(canPost ? [{ id: `post:${joined}`, title: "ترحيل ✅" }] : []), { id: `discard:${joined}`, title: "إلغاء ❌" }];
}

async function handleButton(identity: typeof whatsappIdentities.$inferSelect, phone: string, ctx: NonNullable<Awaited<ReturnType<typeof resolveWorkspaceAccess>>>, buttonId: string, msgId: string): Promise<string> {
  const [verb, rest = ""] = buttonId.split(":", 2);
  const reply = (purpose: OutboundPurpose, text: string) => sendWhatsApp(identity.id, phone, purpose, text, `btn:${msgId}`);
  if (verb === "act" || verb === "actx") {
    if (!/^[0-9a-f-]{36}$/.test(rest)) return "bad_button";
    try {
      const r = await decideAgentAction(ctx, rest, verb === "act" ? "confirm" : "cancel", { channel: "whatsapp_text" });
      await reply("action_result", verb === "act" ? (r.status === "confirmed" ? "تم ✅ — المسودات محفوظة في التطبيق للمراجعة والترحيل." : "تم.") : "أُلغي الاقتراح، لم يتغيّر شيء.");
      return verb === "act" ? "action_confirmed" : "action_cancelled";
    } catch {
      await reply("action_result", "انتهت صلاحية هذا الاقتراح أو تم التعامل معه سابقًا.");
      return "action_rejected";
    }
  }
  if (verb !== "post" && verb !== "discard") return "bad_button";
  const ids = rest.split(",").filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 5);
  if (ids.length === 0) return "bad_button";
  const open = await listDrafts(ctx);
  const rows = await getDb().select({ id: captureDrafts.id, createdBy: captureDrafts.createdByUserId, createdAt: captureDrafts.createdAt, channel: captureDrafts.channel }).from(captureDrafts).where(eq(captureDrafts.tenantId, ctx.tenantId));
  const mine = ids.filter((id) => {
    const r = rows.find((x) => x.id === id);
    return r && r.createdBy === identity.userId && r.channel.startsWith("whatsapp") && open.some((d) => d.id === id) && Date.now() - r.createdAt.getTime() < DRAFT_TTL_MS;
  });
  if (mine.length === 0) {
    await reply("action_result", "هذه المسودة لم تعد متاحة (رُحّلت أو أُلغيت أو انتهت صلاحيتها). راجعها في التطبيق.");
    return "button_expired";
  }
  if (verb === "discard") {
    for (const id of mine) await discardDraft(ctx, id).catch(() => undefined);
    await reply("action_result", "أُلغيت المسودة، لم يُسجّل شيء.");
    return "drafts_discarded";
  }
  if (!ctx.permissions.has("transactions:post")) {
    await reply("action_result", "المسودة محفوظة، وتحتاج موافقة من لديه صلاحية الترحيل.");
    return "post_forbidden";
  }
  let posted = 0;
  for (const id of mine) {
    try {
      await postDraft(ctx, id);
      posted++;
    } catch {
      /* missing fields: stays a draft */
    }
  }
  await reply("action_result", posted === mine.length ? `تم ترحيل ${posted === 1 ? "العملية" : `${posted} عمليات`} ✅` : `رُحّلت ${posted} من ${mine.length}. أكمل الحقول الناقصة في التطبيق.`);
  return posted ? "drafts_posted" : "post_incomplete";
}

type WaCtx = NonNullable<Awaited<ReturnType<typeof resolveWorkspaceAccess>>>;
type Identity = typeof whatsappIdentities.$inferSelect;

/**
 * M11-F09: "حوّل 500 من الجاري إلى التوفير". Both accounts must be named and found, in the same currency, and the
 * user needs posting permission; then a confirm/cancel card is sent and nothing posts until "تأكيد".
 */
async function handleTransfer(identity: Identity, phone: string, ctx: WaCtx, text: string, msgId: string, deps: WebhookDeps): Promise<string> {
  const reply = (purpose: OutboundPurpose, body: string, buttons?: WaButton[]) => sendWhatsApp(identity.id, phone, purpose, body, `tr:${msgId}`, { buttons, fetchImpl: deps.fetchImpl });
  if (!ctx.permissions.has("transactions:post")) {
    await reply("action_result", "التحويل يحتاج صلاحية الترحيل في مساحة العمل هذه. اطلبه من مالك المساحة أو أضفه من التطبيق.");
    return "transfer_forbidden";
  }
  const opts = await captureOptions(ctx);
  const c = parseTransferCommand(text, opts.accounts);
  const names = opts.accounts.map((a) => a.name).slice(0, 8).join("، ");
  if (c.missing.length || c.ambiguous.length) {
    const need = [
      c.missing.includes("amount") ? "المبلغ" : null,
      c.missing.includes("from") || c.ambiguous.includes("from") ? "الحساب المحوَّل منه" : null,
      c.missing.includes("to") || c.ambiguous.includes("to") ? "الحساب المحوَّل إليه" : null,
    ].filter(Boolean);
    await reply("manual_fallback", `لم يُسجّل شيء. حدّد ${need.join(" و")} بالاسم. مثال: حوّل 500 من الجاري إلى التوفير\nحساباتك: ${names}`);
    return "transfer_incomplete";
  }
  if (c.fromId === c.toId) {
    await reply("manual_fallback", "الحساب المحوَّل منه وإليه نفس الحساب. لم يُسجّل شيء.");
    return "transfer_incomplete";
  }
  const from = opts.accounts.find((a) => a.id === c.fromId)!;
  const to = opts.accounts.find((a) => a.id === c.toId)!;
  if (from.currency !== to.currency || (c.currency && c.currency !== from.currency)) {
    await reply("open_app", `التحويل بين عملتين (${from.currency} / ${c.currency && c.currency !== from.currency ? c.currency : to.currency}) يتم من شاشة التحويل في التطبيق لإدخال سعر الصرف.`);
    return "transfer_cross_currency";
  }
  let amount: string;
  try {
    amount = Money.parse(c.amount!, from.currency as CurrencyCode).toDecimalString();
  } catch {
    await reply("manual_fallback", "المبلغ غير صالح. مثال: حوّل 500 من الجاري إلى التوفير");
    return "transfer_incomplete";
  }
  const today = todayIn(opts.timezone);
  const date = c.yesterday ? addDays(today, -1) : today;
  const label = `تحويل ${amount} ${from.currency} · ${from.name} ← ${to.name} · ${date}`;
  const a = await proposeTransferAction(ctx, { fromAccountId: from.id, toAccountId: to.id, amount, date, description: "تحويل عبر واتساب" }, [label]);
  await reply("draft_preview", `${label}\nاضغط «تأكيد» للتسجيل أو «إلغاء».`, [{ id: `act:${a.id}`, title: "تأكيد ✅" }, { id: `actx:${a.id}`, title: "إلغاء ❌" }]);
  return "transfer_proposed";
}

const MEDIA_MAX = 8 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
/** Names that came from a photo are masked before they are sent back: no long digit runs (card/account numbers). */
const safeName = (s: string | null | undefined) => (s ? redact(s).replace(/\d{4,}/g, "••••").slice(0, 60) : "");

/**
 * M11-F10: a receipt photo becomes a receipt + draft; a photo of bank alerts goes to the bank-message reader
 * (OTP/balance-only alerts make nothing). PDFs and other documents are not read here: statements carry account
 * details, so the reply points to the secure upload in the app. Replies never echo card or account numbers.
 */
async function handleMedia(identity: Identity, phone: string, ctx: WaCtx, msg: MetaMessage, deps: WebhookDeps): Promise<{ outcome: string; drafts: number }> {
  const reply = (purpose: OutboundPurpose, body: string) => sendWhatsApp(identity.id, phone, purpose, body, `media:${msg.id}`, { fetchImpl: deps.fetchImpl });
  if (msg.type === "document") {
    await reply("open_app", "لحماية بياناتك لا نقرأ الملفات وكشوف الحساب عبر واتساب. ارفعها من داخل التطبيق (صفحة «استيراد كشف» أو «الإيصالات»). يمكنك إرسال صورة إيصال هنا.");
    return { outcome: "media_redirected", drafts: 0 };
  }
  let text: string | null = null;
  if (getEnv().WHATSAPP_MODE === "simulation") {
    text = msg.simulated_text?.slice(0, 8000) ?? null;
  } else {
    const t: Transcribe | null = deps.transcribe === undefined ? visionTranscriber(RECEIPT_PROMPT) : deps.transcribe;
    const id = msg.image?.id;
    if (t && id) {
      const m = await downloadWhatsAppMedia(id, MEDIA_MAX, deps.fetchImpl).catch(() => null);
      const mt = m?.mimeType.split(";")[0].trim() ?? "";
      if (m && IMAGE_TYPES.includes(mt)) {
        const b64 = Buffer.from(m.bytes).toString("base64");
        try {
          checkFile(b64, mt as MediaType, MEDIA_MAX, "image");
          text = await t(b64, mt as MediaType);
        } catch {
          text = null;
        }
      }
    }
  }
  if (!text?.trim() || /^\s*\[unreadable\]\s*$/i.test(text)) {
    await reply("manual_fallback", "لم نتمكن من قراءة الصورة. أضف الإيصال من صفحة «الإيصالات» في التطبيق أو اكتب المصروف نصًا.");
    return { outcome: "media_unreadable", drafts: 0 };
  }
  try {
    if (looksLikeBankAlert(text)) {
      const r = await extractFromText(ctx, { text: text.slice(0, 5000), source: "screenshot" });
      const n = r.items.filter((i) => i.draft).length;
      await reply("action_result", n ? `قرأت ${r.items.length === 1 ? "رسالة بنكية" : `${r.items.length} رسائل بنكية`} وحفظت ${n === 1 ? "مسودة" : `${n} مسودات`} للمراجعة في التطبيق.` : "قرأت رسائل بنكية بدون عملية (رمز تحقق أو رصيد فقط)، لم يُحفظ شيء.");
      return { outcome: n ? "bank_alert_drafts" : "bank_alert_none", drafts: n };
    }
    const rc = await readReceiptTranscript(ctx, text, "photo");
    const f = rc.fields;
    const head = identity.allowPreviews ? `إيصال: ${[safeName(f.merchant), f.gross ? `${f.gross} ${rc.currency ?? ""}`.trim() : null, f.date].filter(Boolean).join(" · ")}\n` : "";
    await reply(
      "action_result",
      `${head}${rc.status === "match_suggested" ? "يبدو أنه لعملية مسجّلة مسبقًا؛ اربطه من صفحة «الإيصالات» في التطبيق." : "حفظت مسودة للمراجعة والترحيل في التطبيق."}`,
    );
    return { outcome: rc.status === "match_suggested" ? "receipt_match" : "receipt_draft", drafts: rc.draft ? 1 : 0 };
  } catch {
    await reply("manual_fallback", "تعذّر حفظ الصورة الآن. أضفها من صفحة «الإيصالات» في التطبيق.");
    return { outcome: "media_failed", drafts: 0 };
  }
}

async function processMessage(msg: MetaMessage, deps: WebhookDeps = {}): Promise<string> {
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
  let text = (msg.type === "text" ? msg.text?.body : msg.type === "audio" && env.WHATSAPP_MODE === "simulation" ? msg.simulated_transcript : undefined)?.slice(0, 500) ?? "";

  const [identity] = await db.select().from(whatsappIdentities).where(and(eq(whatsappIdentities.phoneE164, phone), isNull(whatsappIdentities.revokedAt)));
  if (!identity) {
    // Unknown number: never reveals whether an account exists and returns no data.
    const r = msg.type === "text" ? await tryLink(phone, text) : { outcome: "unlinked" };
    if (r.outcome === "linked") await sendWhatsApp(r.identityId!, phone, "link_confirmed", "تم ربط رقمك بثراء. اختر مساحة العمل الافتراضية من داخل التطبيق.", `link:${msg.id}`);
    return finish(r.outcome, r.identityId ?? null);
  }
  // Opens the 24-hour window for free-form replies.
  await db.update(whatsappIdentities).set({ lastInboundAt: new Date() }).where(eq(whatsappIdentities.id, identity.id));

  if (STOP.test(text.trim())) {
    await db.update(whatsappIdentities).set({ allowPreviews: false, allowReminders: false, allowSummaries: false }).where(eq(whatsappIdentities.id, identity.id));
    await sendWhatsApp(identity.id, phone, "opted_out", "تم إيقاف رسائل ثراء. يمكنك تفعيلها من التطبيق.", `stop:${msg.id}`);
    return finish("opted_out", identity.id);
  }
  if (!identity.defaultTenantId) {
    await sendWhatsApp(identity.id, phone, "choose_workspace", "اختر مساحة العمل الافتراضية لواتساب من إعدادات ثراء أولًا.", `ws:${msg.id}`);
    return finish("no_workspace", identity.id);
  }
  const ctx = await resolveWorkspaceAccess(identity.userId, identity.defaultTenantId);
  if (!ctx || !ctx.permissions.has("transactions:write")) return finish("forbidden", identity.id);

  if (msg.type === "interactive") {
    const id = msg.interactive?.button_reply?.id;
    if (!id) return finish("unsupported_type", identity.id);
    return finish(await handleButton(identity, phone, ctx, id, msg.id), identity.id);
  }

  if (msg.type === "audio" && !text) {
    // Live voice note: download from Meta and transcribe (audio is never stored).
    const t = msg.audio?.id ? await transcribeAudio(msg.audio.id, deps.fetchImpl).catch(() => null) : null;
    if (t) text = t.slice(0, 500);
  }
  if (msg.type === "audio" && !text) {
    await sendWhatsApp(identity.id, phone, "manual_fallback", "لم نتمكن من تحويل الملاحظة الصوتية. اكتب المصروف نصًا أو أضفه من التطبيق.", `fb:${msg.id}`);
    return finish("voice_unavailable", identity.id);
  }
  if (msg.type === "image" || msg.type === "document") {
    const r = await handleMedia(identity, phone, ctx, msg, deps);
    return finish(r.outcome, identity.id, r.drafts);
  }
  if (msg.type !== "text" && msg.type !== "audio") return finish("unsupported_type", identity.id);

  if (isTransferCommand(text)) return finish(await handleTransfer(identity, phone, ctx, text, msg.id, deps), identity.id);

  const channel: Channel = msg.type === "audio" ? "whatsapp_voice" : "whatsapp_text";
  const intent = classify(text);
  if (intent === "no_spend") {
    await recordNoSpend(ctx, channel);
    await sendWhatsApp(identity.id, phone, "action_result", "تمام، سجّلت أنك ما صرفت اليوم 👍", `ns:${msg.id}`);
    return finish("no_spend", identity.id);
  }
  if (intent === "refused") {
    await sendWhatsApp(identity.id, phone, "open_app", "هذا الطلب يتم من داخل تطبيق ثراء فقط بعد تسجيل الدخول.", `app:${msg.id}`);
    return finish(intent, identity.id);
  }
  if (intent === "summary") {
    // Safe disclosure (M11-F14): figures only with the explicit opt-in and reports permission.
    if (identity.allowSummaries && ctx.permissions.has("reports:read")) {
      const r = await runAssistant(ctx, text, "ar", channel);
      await sendWhatsApp(identity.id, phone, "summary", r.reply, `sum:${msg.id}`);
      return finish("summary_sent", identity.id);
    }
    await sendWhatsApp(identity.id, phone, "open_app", "للاطلاع على المبالغ والتقارير افتح تطبيق ثراء وسجّل الدخول (أو فعّل «ملخصات واتساب» من الإعدادات).", `app:${msg.id}`);
    return finish(intent, identity.id);
  }
  const items = resolvePreview(text, await captureOptions(ctx)).filter((i) => i.amount !== null);
  if (items.length === 0) {
    // Not understood by the parser: let the AI agent propose (proposals only; confirmation by button).
    const ai = await runAgent(ctx, [{ role: "user", text }], "ar", {
      createMessage: deps.createMessage,
      allowedTools: identity.allowSummaries && ctx.permissions.has("reports:read") ? undefined : WHATSAPP_SAFE_TOOLS,
      channelNote: `WhatsApp. Reply in at most 3 short lines, plain text, no markdown tables. ${identity.allowSummaries ? "The user opted in to minimal totals." : "Do not state balances or totals; tell the user to open the app for reports."} Never include full card or account numbers.`,
      noFallback: true,
    }).catch(() => null);
    if (ai && ai.mode === "ai" && (ai.reply || ai.actions.length)) {
      const a = ai.actions[0];
      if (a) {
        await sendWhatsApp(identity.id, phone, "assistant_reply", `${ai.reply.slice(0, 600)}\n\n${a.summary.join("\n")}`.trim(), `ai:${msg.id}`, { buttons: [{ id: `act:${a.id}`, title: "تأكيد ✅" }, { id: `actx:${a.id}`, title: "إلغاء ❌" }] });
      } else {
        await sendWhatsApp(identity.id, phone, "assistant_reply", ai.reply.slice(0, 1500), `ai:${msg.id}`);
      }
      return finish(a ? "ai_proposal" : "ai_reply", identity.id);
    }
    await sendWhatsApp(identity.id, phone, "manual_fallback", "لم أجد مبلغًا. مثال: ٢٥ درهم قهوة أمس", `fb:${msg.id}`);
    return finish("no_amount", identity.id);
  }
  const drafts = await saveDrafts(ctx, channel, items, msg.id);
  if (identity.allowPreviews) {
    const lines = drafts.map((d, i) => `${i + 1}) ${fmt(d.amountMinor, d.currency)} · ${d.date ?? "—"} · ${d.description ?? ""}${d.missing.length ? " (ناقص)" : ""}`);
    const complete = drafts.every((d) => d.missing.length === 0);
    const canPost = complete && ctx.permissions.has("transactions:post");
    await sendWhatsApp(identity.id, phone, "draft_preview", `مسودة ثراء:\n${lines.join("\n")}\n${canPost ? "اضغط «ترحيل» للتسجيل أو «إلغاء»." : "راجعها وأكملها في التطبيق."}`, `preview:${msg.id}`, { buttons: draftButtons(drafts.map((d) => d.id), canPost) });
  }
  return finish("drafts_created", identity.id, drafts.length);
}

export interface WebhookDeps {
  fetchImpl?: typeof fetch;
  /** Vision transcriber for live image messages (tests inject one; default uses ANTHROPIC_API_KEY). */
  transcribe?: Transcribe | null;
  createMessage?: import("./agent").CreateMessage | null;
}

/**
 * Webhook entry point (route handler and simulator share it). Returns the HTTP
 * status: 503 channel not configured, 401 bad signature, 400 malformed, 200 ok.
 */
export async function handleWebhook(raw: string, signature: string | null, deps: WebhookDeps = {}): Promise<{ status: number; outcomes: string[] }> {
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
      for (const m of change.value?.messages ?? []) outcomes.push(await processMessage(m, deps));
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
export function buildInboundPayload(m: { from: string; id: string; type: "text" | "audio" | "interactive" | "image" | "document"; body?: string; transcript?: string; buttonId?: string; imageText?: string }) {
  const message: MetaMessage = { from: m.from.replace(/^\+/, ""), id: m.id, type: m.type };
  if (m.type === "text") message.text = { body: m.body ?? "" };
  else if (m.type === "interactive") message.interactive = { type: "button_reply", button_reply: { id: m.buttonId ?? "", title: m.body ?? "" } };
  else if (m.type === "image") {
    message.image = { id: `sim-image-${m.id}`, mime_type: "image/jpeg" };
    if (m.imageText) message.simulated_text = m.imageText;
  } else if (m.type === "document") message.document = { id: `sim-doc-${m.id}`, mime_type: "application/pdf", filename: "statement.pdf" };
  else {
    message.audio = { id: `sim-audio-${m.id}` };
    if (m.transcript) message.simulated_transcript = m.transcript;
  }
  return JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "simulation", changes: [{ field: "messages", value: { messaging_product: "whatsapp", messages: [{ ...message, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });
}

/** SIMULATION ONLY («محاكاة فقط»): signs a payload with the simulation secret and runs the real handler. */
export async function simulateInbound(m: Parameters<typeof buildInboundPayload>[0], opts: { forge?: boolean; deps?: WebhookDeps } = {}) {
  if (whatsappMode() !== "simulation") throw conflict("The simulator is disabled in live mode");
  const raw = buildInboundPayload(m);
  const secret = webhookSecret()!;
  const sig = opts.forge ? signPayload(raw, "forged-secret-0000000000") : signPayload(raw, secret);
  return handleWebhook(raw, sig, opts.deps);
}

export async function recentChannelLog(identityId: string | null) {
  const db = getDb();
  const inbound = identityId
    ? await db.select({ outcome: whatsappInboundEvents.outcome, type: whatsappInboundEvents.messageType, mode: whatsappInboundEvents.mode, at: whatsappInboundEvents.receivedAt, drafts: whatsappInboundEvents.draftCount }).from(whatsappInboundEvents).where(eq(whatsappInboundEvents.identityId, identityId)).orderBy(desc(whatsappInboundEvents.receivedAt)).limit(10)
    : [];
  const outbound = identityId
    ? await db.select({ purpose: whatsappOutboundMessages.purpose, status: whatsappOutboundMessages.status, mode: whatsappOutboundMessages.mode, error: whatsappOutboundMessages.errorCode, attempts: whatsappOutboundMessages.attempts, at: whatsappOutboundMessages.createdAt }).from(whatsappOutboundMessages).where(eq(whatsappOutboundMessages.identityId, identityId)).orderBy(desc(whatsappOutboundMessages.createdAt)).limit(10)
    : [];
  return { inbound, outbound };
}
