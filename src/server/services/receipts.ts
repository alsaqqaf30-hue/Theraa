import "server-only";
import { and, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { readReceipt, type ReceiptFields } from "@/lib/capture/receipt";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { captureDrafts, categories, receipts, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { addDays } from "@/lib/capture/parse";
import { discardDraft, draftView, saveDrafts, type DraftView } from "./capture";
import { workspaceMoneySettings } from "./ledger";
import { applyRules } from "./merchants";
import { checkFile, runTranscriber, visionTranscriber, type MediaType, type Transcribe } from "./vision";

/**
 * M09 receipts. A receipt (typed/pasted text, a camera photo, an image or a PDF) is read into fields;
 * photos and PDFs are transcribed word for word by the vision model and read by the same deterministic reader.
 *
 *  F06 category  the user's own history first (the category most used for this merchant), then merchant words;
 *                always editable on the draft before posting.
 *  F07 matching  a posted expense with the same amount and currency within ±3 days (30 days back when the
 *                receipt has no date) is offered; attaching links the receipt and creates nothing, so a 105
 *                payment stays one expense. Without a match a draft expense is created (date left empty when
 *                the receipt has none, so the user must choose it).
 *  F08 archive   receipts are searchable and exportable as CSV. The files themselves are not kept until a
 *                storage provider is chosen (D09).
 */

const MAX_FILE = 5 * 1024 * 1024;
const MAX_TEXT = 8000;
const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);

const PROMPT =
  "This is a photo or file of a shop receipt or invoice. Copy its text line by line exactly as printed (Arabic or English, keep the digits as printed), " +
  "keeping each item and its amounts on one line. Do not add, total, translate or correct anything. Write [unreadable] for unreadable parts. Output only the text.";

export interface ReceiptView {
  id: string;
  source: string;
  fileName: string | null;
  status: string;
  fields: ReceiptFields;
  currency: string | null;
  suggestedCategoryId: string | null;
  suggestionReason: string | null;
  candidates: { id: string; date: string; amount: string; description: string | null }[];
  draft: DraftView | null;
  transactionId: string | null;
  createdAt: string;
}

async function suggestCategory(ctx: WorkspaceContext, f: ReceiptFields) {
  const rule = f.merchant ? await applyRules(ctx, f.merchant, "expense") : null;
  if (rule?.categoryId) return { id: rule.categoryId, reason: "rule" };
  const word = (f.merchant ?? "").split(/\s+/).find((w) => w.length >= 3);
  if (word) {
    const rows = (await getDb().execute(sql`
      select l.category_id as id, count(*)::int as n
      from journal_entry_lines l
      join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
      join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
      where l.tenant_id = ${ctx.tenantId} and l.category_id is not null and t.kind = 'expense'
        and t.status in ('posted', 'reconciled') and e.reversal_of_entry_id is null
        and t.description ilike ${`%${word.replace(/[%_]/g, "")}%`}
      group by l.category_id order by n desc limit 1`)) as unknown as { id: string; n: number }[];
    if (rows[0]) return { id: rows[0].id, reason: "history" };
  }
  if (f.categoryHint) {
    const [c] = await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ctx.tenantId), eq(categories.systemKey, f.categoryHint), sql`${categories.archivedAt} is null`));
    if (c) return { id: c.id, reason: "merchant_words" };
  }
  return { id: null, reason: null };
}

async function findCandidates(ctx: WorkspaceContext, f: ReceiptFields, currency: string, grossMinor: bigint, today: string) {
  const from = f.date ? addDays(f.date, -3) : addDays(today, -30);
  const to = f.date ? addDays(f.date, 3) : today;
  const linked = getDb().select({ id: receipts.transactionId }).from(receipts).where(and(eq(receipts.tenantId, ctx.tenantId), sql`${receipts.transactionId} is not null`));
  const rows = await getDb()
    .select({ id: transactions.id, occurredAt: transactions.occurredAt, amountMinor: transactions.amountMinor, description: transactions.description })
    .from(transactions)
    .where(
      and(
        eq(transactions.tenantId, ctx.tenantId),
        eq(transactions.kind, "expense"),
        inArray(transactions.status, ["posted", "reconciled"]),
        eq(transactions.amountMinor, grossMinor),
        eq(transactions.currency, currency),
        gte(transactions.occurredAt, new Date(`${from}T00:00:00Z`)),
        lte(transactions.occurredAt, new Date(`${to}T23:59:59Z`)),
        sql`${transactions.id} not in (${linked})`,
      ),
    )
    .limit(10);
  const word = (f.merchant ?? "").toLowerCase().split(/\s+/).find((w) => w.length >= 3);
  return rows
    .map((r) => ({ ...r, score: (word && r.description?.toLowerCase().includes(word) ? 2 : 0) + (f.date && r.occurredAt.toISOString().slice(0, 10) === f.date ? 1 : 0) }))
    .sort((a, b) => b.score - a.score)
    .map((r) => r.id);
}

async function process(ctx: WorkspaceContext, f: ReceiptFields, source: "photo" | "image" | "pdf" | "text", fileName: string | null, request?: RequestMeta) {
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const currency = f.currency && isCurrencyCode(f.currency) ? f.currency : base;
  if (!f.currency) f.checks.notes.push("currency_assumed");
  let grossMinor: bigint | null = null;
  if (f.gross) {
    try {
      grossMinor = Money.parse(f.gross.replace(/^-/, ""), currency as CurrencyCode).amountMinor;
    } catch {
      f.checks.notes.push("total_unreadable");
    }
  }
  const sug = await suggestCategory(ctx, f);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: timezone });
  const candidates = grossMinor && grossMinor > 0n ? await findCandidates(ctx, f, currency, grossMinor, today) : [];
  const [r] = await getDb()
    .insert(receipts)
    .values({
      tenantId: ctx.tenantId,
      createdByUserId: ctx.userId,
      source,
      fileName: fileName?.slice(0, 200) ?? null,
      merchant: f.merchant,
      receiptDate: f.date,
      currency,
      grossMinor,
      fields: f,
      status: candidates.length ? "match_suggested" : "review",
      suggestedCategoryId: sug.id,
      suggestionReason: sug.reason,
      candidateTransactionIds: candidates,
    })
    .returning({ id: receipts.id });
  if (!candidates.length) await makeDraft(ctx, r.id, request);
  await recordAudit(getDb(), { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "receipt.read", entityType: "receipt", entityId: r.id, metadata: { source, candidates: candidates.length }, request });
  return getReceipt(ctx, r.id);
}

async function makeDraft(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  const [r] = await getDb().select().from(receipts).where(and(eq(receipts.id, id), eq(receipts.tenantId, ctx.tenantId)));
  const f = r.fields;
  const amount = r.grossMinor && r.currency && isCurrencyCode(r.currency) ? Money.ofMinor(r.grossMinor, r.currency as CurrencyCode).toDecimalString() : null;
  const [d] = await saveDrafts(
    ctx,
    "receipt",
    [{ kind: "expense", amount, currency: r.currency, date: f.date, categoryId: r.suggestedCategoryId, financialAccountId: null, description: (f.merchant ?? "إيصال").slice(0, 200) }],
    `receipt:${id}`,
    request,
  );
  await getDb().update(receipts).set({ draftId: d.id, status: "review", updatedAt: new Date() }).where(eq(receipts.id, id));
}

export async function readReceiptText(ctx: WorkspaceContext, input: { text: string }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const text = (input.text ?? "").trim();
  if (!text) throw invalid("text", "Type or paste the receipt", "required");
  if (text.length > MAX_TEXT) throw invalid("text", `At most ${MAX_TEXT} characters`, "too_big");
  return process(ctx, readReceipt(text), "text", null, request);
}

/** A receipt already transcribed from a photo elsewhere (WhatsApp image, M11-F10): same reader, checks and matching. */
export async function readReceiptTranscript(ctx: WorkspaceContext, text: string, source: "photo" | "image" | "pdf", request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const f = readReceipt(text.slice(0, MAX_TEXT));
  if (/\[unreadable\]/i.test(text)) f.checks.notes.push("partly_unreadable");
  return process(ctx, f, source, null, request);
}

export const RECEIPT_PROMPT = PROMPT;

export async function readReceiptFile(
  ctx: WorkspaceContext,
  input: { fileBase64: string; mediaType: MediaType; fileName?: string | null; camera?: boolean },
  request?: RequestMeta,
  deps: { transcribe?: Transcribe | null } = {},
) {
  assertPermission(ctx, "transactions:write");
  checkFile(input.fileBase64, input.mediaType, MAX_FILE);
  const t = deps.transcribe === undefined ? visionTranscriber(PROMPT) : deps.transcribe;
  const text = await runTranscriber(t, input.fileBase64, input.mediaType, "Receipt");
  const f = readReceipt(text.slice(0, MAX_TEXT));
  if (/\[unreadable\]/i.test(text)) f.checks.notes.push("partly_unreadable");
  return process(ctx, f, input.mediaType === "application/pdf" ? "pdf" : input.camera ? "photo" : "image", input.fileName ?? null, request);
}

export async function getReceipt(ctx: WorkspaceContext, id: string): Promise<ReceiptView> {
  assertPermission(ctx, "transactions:read");
  const [r] = await getDb().select().from(receipts).where(and(eq(receipts.id, id), eq(receipts.tenantId, ctx.tenantId)));
  if (!r) throw notFound("Receipt not found");
  return (await views(ctx, [r]))[0];
}

async function views(ctx: WorkspaceContext, rows: (typeof receipts.$inferSelect)[]): Promise<ReceiptView[]> {
  const txIds = [...new Set(rows.flatMap((r) => r.candidateTransactionIds))];
  const txs = txIds.length ? await getDb().select().from(transactions).where(and(eq(transactions.tenantId, ctx.tenantId), inArray(transactions.id, txIds))) : [];
  const dIds = rows.map((r) => r.draftId).filter((x): x is string => !!x);
  const drafts = dIds.length ? await getDb().select().from(captureDrafts).where(and(eq(captureDrafts.tenantId, ctx.tenantId), inArray(captureDrafts.id, dIds))) : [];
  return rows.map((r) => {
    const d = drafts.find((x) => x.id === r.draftId);
    return {
      id: r.id,
      source: r.source,
      fileName: r.fileName,
      status: r.status,
      fields: r.fields,
      currency: r.currency,
      suggestedCategoryId: r.suggestedCategoryId,
      suggestionReason: r.suggestionReason,
      candidates: r.status === "match_suggested"
        ? r.candidateTransactionIds
            .map((id) => txs.find((t) => t.id === id))
            .filter((t): t is typeof transactions.$inferSelect => !!t)
            .map((t) => ({ id: t.id, date: t.occurredAt.toISOString().slice(0, 10), amount: isCurrencyCode(t.currency) ? Money.ofMinor(t.amountMinor, t.currency as CurrencyCode).toDecimalString() : t.amountMinor.toString(), description: t.description }))
        : [],
      draft: d ? draftView(d) : null,
      transactionId: r.transactionId ?? d?.transactionId ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

/** F07: link the receipt to an existing expense; any draft made from it is discarded, so nothing is duplicated. */
export async function attachReceipt(ctx: WorkspaceContext, id: string, transactionId: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const [r] = await getDb().select().from(receipts).where(and(eq(receipts.id, id), eq(receipts.tenantId, ctx.tenantId)));
  if (!r) throw notFound("Receipt not found");
  if (r.status === "matched") throw conflict("This receipt is already attached");
  const [t] = await getDb().select().from(transactions).where(and(eq(transactions.id, transactionId), eq(transactions.tenantId, ctx.tenantId)));
  if (!t || t.kind !== "expense" || !["posted", "reconciled"].includes(t.status)) throw invalid("transactionId", "Choose a posted expense of this workspace", "not_found");
  const [other] = await getDb().select({ id: receipts.id }).from(receipts).where(and(eq(receipts.tenantId, ctx.tenantId), eq(receipts.transactionId, transactionId)));
  if (other) throw conflict("That expense already has a receipt");
  if (r.draftId) {
    const [d] = await getDb().select({ status: captureDrafts.status }).from(captureDrafts).where(eq(captureDrafts.id, r.draftId));
    if (d?.status === "posted") throw conflict("A draft from this receipt was already posted");
    if (d?.status === "draft") await discardDraft(ctx, r.draftId, request);
  }
  await getDb().update(receipts).set({ status: "matched", transactionId, updatedAt: new Date() }).where(eq(receipts.id, id));
  await recordAudit(getDb(), { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "receipt.attached", entityType: "receipt", entityId: id, metadata: { transactionId }, request });
  return getReceipt(ctx, id);
}

/** None of the suggested payments is this receipt: make a draft expense instead. */
export async function receiptNoMatch(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const [r] = await getDb().select().from(receipts).where(and(eq(receipts.id, id), eq(receipts.tenantId, ctx.tenantId)));
  if (!r) throw notFound("Receipt not found");
  if (r.status !== "match_suggested") throw conflict("Nothing to decline");
  await makeDraft(ctx, id, request);
  return getReceipt(ctx, id);
}

export async function dismissReceipt(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const [r] = await getDb().select().from(receipts).where(and(eq(receipts.id, id), eq(receipts.tenantId, ctx.tenantId)));
  if (!r) throw notFound("Receipt not found");
  if (r.status === "matched") throw conflict("Detach is not supported; the receipt is part of that expense's record");
  if (r.draftId) {
    const [d] = await getDb().select({ status: captureDrafts.status }).from(captureDrafts).where(eq(captureDrafts.id, r.draftId));
    if (d?.status === "draft") await discardDraft(ctx, r.draftId, request);
  }
  await getDb().update(receipts).set({ status: "dismissed", updatedAt: new Date() }).where(eq(receipts.id, id));
  return { id };
}

/** F08: search by merchant/reference text and date range. */
export async function listReceipts(ctx: WorkspaceContext, q: { q?: string | null; from?: string | null; to?: string | null } = {}) {
  assertPermission(ctx, "transactions:read");
  const conds = [eq(receipts.tenantId, ctx.tenantId), sql`${receipts.status} <> 'dismissed'`];
  if (q.q?.trim()) {
    const like = `%${q.q.trim().replace(/[%_]/g, "")}%`;
    conds.push(or(ilike(receipts.merchant, like), sql`${receipts.fields}->>'reference' ilike ${like}`)!);
  }
  if (q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) conds.push(gte(receipts.receiptDate, q.from));
  if (q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) conds.push(lte(receipts.receiptDate, q.to));
  const rows = await getDb().select().from(receipts).where(and(...conds)).orderBy(desc(receipts.createdAt)).limit(200);
  return views(ctx, rows);
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Neutralise spreadsheet formulas in exported text.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** F08 export: the receipt records (files are not stored yet, D09). Needs data:export. */
export async function exportReceiptsCsv(ctx: WorkspaceContext, q: { q?: string | null; from?: string | null; to?: string | null } = {}) {
  assertPermission(ctx, "data:export");
  const list = await listReceipts(ctx, q);
  const head = ["date", "merchant", "reference", "currency", "subtotal", "vat", "tip", "discount", "total", "status", "transaction_id", "source", "file_name"];
  const lines = list.map((r) => [r.fields.date, r.fields.merchant, r.fields.reference, r.currency, r.fields.subtotal, r.fields.vat, r.fields.tip, r.fields.discount, r.fields.gross, r.status, r.transactionId, r.source, r.fileName].map(csvCell).join(","));
  return `﻿${[head.join(","), ...lines].join("\n")}\n`;
}
