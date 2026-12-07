import "server-only";
import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { readAlert, redact, splitMessages, type AlertFields } from "@/lib/capture/sms";
import { westernDigits } from "@/lib/import/normalize";
import { getEnv } from "@/server/env";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { captureDrafts, financialAccounts, smsExtractions, smsSettings, type SmsFields } from "../db/schema";
import { AppError, conflict, notFound, validationFailed } from "../errors";
import { draftView, saveDrafts, updateDraft, type DraftView } from "./capture";

/**
 * M08 bank alerts → reviewable drafts. The user pastes alert text (no inbox access is ever asked for)
 * or uploads a screenshot, which a vision model transcribes; the same text reader then runs on it.
 *
 *  purchase → expense draft, deposit → income draft. Drafts never post on their own: posting is the
 *  usual explicit step, so a questionable amount is always reviewed (F08).
 *  refund / transfer / ATM withdrawal → kept for review with guidance (they are not plain spending).
 *  OTP, balance-only and promotional messages → no transaction (F05). OTP text and hash are not kept.
 *  Account (F06): the last four digits are matched against the masked identifiers the user saved on
 *  accounts and cards. One match is used; several matches ask the user to choose; none leaves it empty.
 *  Storage (F09): only the redacted snippet is stored and it is deleted after the retention period.
 */

const MAX_TEXT = 5000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);

async function retentionDays(tenantId: string) {
  const [s] = await getDb().select({ d: smsSettings.retentionDays }).from(smsSettings).where(eq(smsSettings.tenantId, tenantId));
  return s?.d ?? 30;
}

/** Deletes expired alert snippets everywhere (called on every read and by the reminders job). */
export async function purgeExpiredSms(now: Date = new Date()) {
  const r = await getDb().delete(smsExtractions).where(lt(smsExtractions.expiresAt, now)).returning({ id: smsExtractions.id });
  return r.length;
}

const hashOf = (m: string) => createHash("sha256").update(westernDigits(m).toLowerCase().replace(/\s+/g, " ").trim()).digest("hex");

export interface ExtractionView {
  id: string;
  source: string;
  kind: string;
  status: string;
  snippet: string | null;
  fields: SmsFields;
  candidates: { id: string; name: string }[];
  draft: DraftView | null;
  createdAt: string;
  expiresAt: string;
}

type Deps = { now?: Date };

export async function extractFromText(ctx: WorkspaceContext, input: { text: string; source?: "paste" | "screenshot" }, request?: RequestMeta, deps: Deps = {}) {
  assertPermission(ctx, "transactions:write");
  const text = (input.text ?? "").trim();
  if (!text) throw invalid("text", "Paste the bank message", "required");
  if (text.length > MAX_TEXT) throw invalid("text", `At most ${MAX_TEXT} characters`, "too_big");
  const now = deps.now ?? new Date();
  await purgeExpiredSms(now);
  const source = input.source ?? "paste";
  const channel = source === "paste" ? "sms" : "screenshot";
  const days = await retentionDays(ctx.tenantId);
  const expiresAt = new Date(now.getTime() + days * 86_400_000);
  const accounts = await getDb()
    .select({ id: financialAccounts.id, name: financialAccounts.name, currency: financialAccounts.currency, masked: financialAccounts.maskedIdentifier })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.tenantId, ctx.tenantId), isNull(financialAccounts.archivedAt)));

  const ids: string[] = [];
  let otp = 0;
  for (const message of splitMessages(text)) {
    const a: AlertFields = readAlert(message);
    if (a.kind === "otp") {
      // Nothing about the message is kept beyond the fact that one was skipped.
      otp++;
      const [row] = await getDb()
        .insert(smsExtractions)
        .values({ tenantId: ctx.tenantId, createdByUserId: ctx.userId, source, messageHash: null, snippet: null, kind: "otp", fields: { amount: null, currency: null, merchant: null, last4: null, date: null, reference: null, confidence: { amount: null, date: null, merchant: null } }, status: "no_transaction", expiresAt })
        .returning({ id: smsExtractions.id });
      ids.push(row.id);
      continue;
    }
    const hash = hashOf(message);
    const [existing] = await getDb().select({ id: smsExtractions.id }).from(smsExtractions).where(and(eq(smsExtractions.tenantId, ctx.tenantId), eq(smsExtractions.messageHash, hash)));
    if (existing) {
      ids.push(existing.id);
      continue;
    }
    const fields: SmsFields = { amount: a.amount, currency: a.currency, merchant: a.merchant, last4: a.last4, date: a.date, reference: a.reference, confidence: a.confidence };
    const candidates = a.last4 ? accounts.filter((x) => x.masked === a.last4) : [];
    let status: string;
    let draftId: string | null = null;
    if (a.noTransaction) status = "no_transaction";
    else if (a.kind === "purchase" || a.kind === "deposit") {
      const account = candidates.length === 1 ? candidates[0] : null;
      // A missing currency is taken from the matched account only; otherwise it stays empty.
      const currency = a.currency ?? account?.currency ?? null;
      const [d] = await saveDrafts(
        ctx,
        channel,
        [{ kind: a.kind === "purchase" ? "expense" : "income", amount: a.amount, currency, date: a.date, financialAccountId: account?.id ?? null, description: (a.merchant ?? (a.kind === "deposit" ? "إيداع" : "عملية بطاقة")).slice(0, 200) }],
        `sms:${hash}`,
        request,
      );
      draftId = d.id;
      status = candidates.length > 1 ? "needs_account" : "draft";
    } else status = "needs_review";
    const [row] = await getDb()
      .insert(smsExtractions)
      .values({ tenantId: ctx.tenantId, createdByUserId: ctx.userId, source, messageHash: hash, snippet: redact(message), kind: a.kind, fields, status, candidateAccountIds: candidates.map((c) => c.id), draftId, expiresAt })
      .onConflictDoNothing()
      .returning({ id: smsExtractions.id });
    if (row) ids.push(row.id);
  }
  await recordAudit(getDb(), { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "sms.extracted", entityType: "sms_extraction", entityId: ids[0] ?? null, metadata: { source, messages: ids.length, otpSkipped: otp }, request });
  return { items: await viewsOf(ctx, ids) };
}

async function viewsOf(ctx: WorkspaceContext, ids: string[]): Promise<ExtractionView[]> {
  if (!ids.length) return [];
  const rows = await getDb().select().from(smsExtractions).where(and(eq(smsExtractions.tenantId, ctx.tenantId), inArray(smsExtractions.id, ids)));
  return toViews(ctx, rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)));
}

async function toViews(ctx: WorkspaceContext, rows: (typeof smsExtractions.$inferSelect)[]): Promise<ExtractionView[]> {
  const accIds = [...new Set(rows.flatMap((r) => r.candidateAccountIds))];
  const accs = accIds.length ? await getDb().select({ id: financialAccounts.id, name: financialAccounts.name }).from(financialAccounts).where(and(eq(financialAccounts.tenantId, ctx.tenantId), inArray(financialAccounts.id, accIds))) : [];
  const draftIds = rows.map((r) => r.draftId).filter((x): x is string => !!x);
  const drafts = draftIds.length ? await getDb().select().from(captureDrafts).where(and(eq(captureDrafts.tenantId, ctx.tenantId), inArray(captureDrafts.id, draftIds))) : [];
  return rows.map((r) => ({
    id: r.id,
    source: r.source,
    kind: r.kind,
    status: r.status,
    snippet: r.snippet,
    fields: r.fields,
    candidates: r.candidateAccountIds.map((id) => accs.find((a) => a.id === id)).filter((a): a is { id: string; name: string } => !!a),
    draft: (() => {
      const d = drafts.find((x) => x.id === r.draftId);
      return d ? draftView(d) : null;
    })(),
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
  }));
}

export async function listExtractions(ctx: WorkspaceContext) {
  assertPermission(ctx, "transactions:write");
  await purgeExpiredSms();
  const rows = await getDb().select().from(smsExtractions).where(and(eq(smsExtractions.tenantId, ctx.tenantId), sql`${smsExtractions.status} <> 'dismissed'`)).orderBy(desc(smsExtractions.createdAt)).limit(100);
  return { retentionDays: await retentionDays(ctx.tenantId), items: await toViews(ctx, rows) };
}

/** F06: the user picks one of the accounts sharing the last four digits. */
export async function chooseAccount(ctx: WorkspaceContext, id: string, accountId: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const [r] = await getDb().select().from(smsExtractions).where(and(eq(smsExtractions.id, id), eq(smsExtractions.tenantId, ctx.tenantId)));
  if (!r) throw notFound("Alert not found");
  if (!r.candidateAccountIds.includes(accountId)) throw invalid("accountId", "Choose one of the matching accounts", "not_candidate");
  if (!r.draftId) throw conflict("This alert has no draft");
  const [d] = await getDb().select().from(captureDrafts).where(eq(captureDrafts.id, r.draftId));
  if (!d || d.status !== "draft") throw conflict("The draft is no longer editable");
  const [acc] = await getDb().select({ currency: financialAccounts.currency }).from(financialAccounts).where(eq(financialAccounts.id, accountId));
  const v = draftView(d);
  await updateDraft(ctx, d.id, d.version, { kind: v.kind, amount: v.amount, currency: v.currency ?? acc.currency, date: v.date, categoryId: v.categoryId, financialAccountId: accountId, description: v.description, fxRate: v.fxRate }, request);
  await getDb().update(smsExtractions).set({ status: "draft" }).where(eq(smsExtractions.id, id));
  return (await viewsOf(ctx, [id]))[0];
}

export async function dismissExtraction(ctx: WorkspaceContext, id: string) {
  assertPermission(ctx, "transactions:write");
  const r = await getDb().update(smsExtractions).set({ status: "dismissed", snippet: null }).where(and(eq(smsExtractions.id, id), eq(smsExtractions.tenantId, ctx.tenantId))).returning({ id: smsExtractions.id });
  if (!r.length) throw notFound("Alert not found");
  return { id };
}

/** F09 retention: 1–365 days; existing alerts follow the new period at once. */
export async function setRetention(ctx: WorkspaceContext, days: number, request?: RequestMeta) {
  assertPermission(ctx, "workspace:update");
  if (!Number.isInteger(days) || days < 1 || days > 365) throw invalid("retentionDays", "Between 1 and 365 days", "out_of_range");
  await getDb().insert(smsSettings).values({ tenantId: ctx.tenantId, retentionDays: days }).onConflictDoUpdate({ target: smsSettings.tenantId, set: { retentionDays: days, updatedAt: new Date() } });
  await getDb().execute(sql`update sms_extractions set expires_at = created_at + make_interval(days => ${days}) where tenant_id = ${ctx.tenantId}`);
  await recordAudit(getDb(), { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "sms.retention_set", entityType: "workspace", entityId: ctx.tenantId, after: { retentionDays: days }, request });
  const purged = await purgeExpiredSms();
  return { retentionDays: days, purged };
}

// ------------------------------------------------------------------ F01/F03 screenshots

export type Transcribe = (imageBase64: string, mediaType: "image/png" | "image/jpeg" | "image/webp") => Promise<string>;

const TRANSCRIBE_PROMPT =
  "This image is a phone screenshot of bank SMS alerts. Copy the text of each alert exactly as written (Arabic or English, keep the digits as shown). " +
  "Put a blank line between alerts. Do not summarise, translate, correct or add anything. If a part is unreadable write [unreadable]. Output only the text.";

let client: Anthropic | null = null;
function defaultTranscriber(): Transcribe | null {
  const key = getEnv().ANTHROPIC_API_KEY;
  if (!key) return null;
  client ??= new Anthropic({ apiKey: key, maxRetries: 1, timeout: 60_000 });
  const c = client;
  return async (data, mediaType) => {
    const res = await c.messages.create({
      model: getEnv().AI_MODEL,
      max_tokens: 2000,
      messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: mediaType, data } }, { type: "text", text: TRANSCRIBE_PROMPT }] }],
    });
    return res.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
  };
}

/** The image is sent to the vision model once and never stored; only the extracted alerts are kept (redacted). */
export async function extractFromScreenshot(
  ctx: WorkspaceContext,
  input: { imageBase64: string; mediaType: "image/png" | "image/jpeg" | "image/webp" },
  request?: RequestMeta,
  deps: Deps & { transcribe?: Transcribe | null } = {},
) {
  assertPermission(ctx, "transactions:write");
  const bytes = Buffer.from(input.imageBase64 ?? "", "base64");
  if (!bytes.length) throw invalid("imageBase64", "Choose an image", "required");
  if (bytes.length > MAX_IMAGE_BYTES) throw invalid("imageBase64", "Images up to 4 MB", "too_big");
  const magic = bytes.subarray(0, 12).toString("hex");
  const ok = (input.mediaType === "image/png" && magic.startsWith("89504e47")) || (input.mediaType === "image/jpeg" && magic.startsWith("ffd8ff")) || (input.mediaType === "image/webp" && magic.startsWith("52494646") && magic.endsWith("57454250"));
  if (!ok) throw invalid("imageBase64", "The file is not a PNG, JPEG or WebP image", "bad_image");
  const transcribe = deps.transcribe === undefined ? defaultTranscriber() : deps.transcribe;
  if (!transcribe) throw new AppError("UNAVAILABLE", 503, "Screenshot reading is not configured on this server (ANTHROPIC_API_KEY). Paste the message text instead.");
  let text: string;
  try {
    text = await transcribe(input.imageBase64, input.mediaType);
  } catch {
    throw new AppError("UNAVAILABLE", 503, "The screenshot could not be read right now. Paste the message text instead.");
  }
  if (!text.trim() || /^\s*\[unreadable\]\s*$/i.test(text)) return { items: [], unreadable: true };
  const r = await extractFromText(ctx, { text: text.slice(0, MAX_TEXT), source: "screenshot" }, request, deps);
  return { ...r, unreadable: /\[unreadable\]/i.test(text) };
}
