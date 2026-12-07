import "server-only";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { matchRule, type CompiledRule } from "@/lib/capture/merchant";
import { norm, parseCapture, todayIn, type ParseWarning } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { captureDrafts, categories, financialAccounts, spendCheckins } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { markOccurrencePaid, releaseOccurrenceDraft } from "./commitments";
import { compiledRules } from "./merchants";
import { parseAmountMinor, postCapturedTransaction, validateRate, workspaceMoneySettings } from "./ledger";

/**
 * ONE capture pipeline for every channel (typed text, microphone, chat,
 * WhatsApp text/voice, reminder call):
 *
 *   text ──parseCapture──▶ preview (nothing saved, every field editable,
 *        missing fields listed) ──user confirms──▶ draft (saved, no money
 *        effect) ──explicit "post"──▶ transaction + journal entry.
 *
 * Writes always go through WorkspaceContext permissions. A channel event id
 * makes draft creation idempotent; posting is idempotent per draft.
 */

export type Channel = "manual" | "voice" | "chat" | "whatsapp_text" | "whatsapp_voice" | "call" | "sms" | "screenshot" | "receipt";
export type MissingField = "amount" | "currency" | "date" | "category" | "account";

export interface PreviewItem {
  kind: "expense" | "income";
  amount: string | null;
  currency: string | null;
  date: string;
  categoryId: string | null;
  financialAccountId: string | null;
  description: string;
  warnings: (ParseWarning | "account_assumed" | "fx_rate_needed" | "rule_applied")[];
  missing: MissingField[];
}

export interface CaptureOptions {
  categories: { id: string; kind: "income" | "expense"; nameAr: string; nameEn: string; systemKey: string | null; parentId: string | null }[];
  accounts: { id: string; name: string; kind: string; currency: string }[];
  baseCurrency: string;
  timezone: string;
  /** User rules (M10-F06), applied before parser keywords. */
  rules?: CompiledRule[];
}

export async function captureOptions(ctx: WorkspaceContext, db: DbExecutor = getDb()): Promise<CaptureOptions> {
  if (!ctx.permissions.has("transactions:write")) assertPermission(ctx, "transactions:read");
  const { base, timezone } = await workspaceMoneySettings(ctx, db);
  const cats = await db
    .select({ id: categories.id, kind: categories.kind, nameAr: categories.nameAr, nameEn: categories.nameEn, systemKey: categories.systemKey, parentId: categories.parentId })
    .from(categories)
    .where(and(eq(categories.tenantId, ctx.tenantId), isNull(categories.archivedAt)))
    .orderBy(asc(categories.kind), asc(categories.sortOrder));
  const accs = await db
    .select({ id: financialAccounts.id, name: financialAccounts.name, kind: financialAccounts.kind, currency: financialAccounts.currency })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.tenantId, ctx.tenantId), isNull(financialAccounts.archivedAt)))
    .orderBy(asc(financialAccounts.displayOrder), asc(financialAccounts.createdAt));
  return { categories: cats, accounts: accs, baseCurrency: base, timezone, rules: await compiledRules(ctx, db) };
}

const HINT_KINDS: Record<string, string[]> = {
  cash: ["cash_wallet"],
  card: ["credit_card", "debit_card"],
  bank: ["bank_current", "bank_savings"],
};

export function missingOf(i: { amount: string | null; currency: string | null; date: string | null; categoryId: string | null; financialAccountId: string | null }): MissingField[] {
  const m: MissingField[] = [];
  if (!i.amount) m.push("amount");
  if (!i.currency) m.push("currency");
  if (!i.date) m.push("date");
  if (!i.categoryId) m.push("category");
  if (!i.financialAccountId) m.push("account");
  return m;
}

/** Pure: resolves parsed words to this workspace's category/account ids. */
export function resolvePreview(text: string, opts: CaptureOptions, now?: Date): PreviewItem[] {
  const parsed = parseCapture(text, { timeZone: opts.timezone, defaultCurrency: opts.baseCurrency, now });
  return parsed.map((p) => {
    const warnings: PreviewItem["warnings"] = [...p.warnings];
    // A user rule wins over the parser's keyword guess; a rule category of the wrong kind is ignored.
    const rule = matchRule(opts.rules ?? [], p.description, p.kind);
    const ruleCat = rule?.categoryId ? opts.categories.find((c) => c.id === rule.categoryId && c.kind === p.kind) : undefined;
    const ruleAcc = rule?.accountId ? opts.accounts.find((a) => a.id === rule.accountId) : undefined;
    if (ruleCat || ruleAcc) warnings.push("rule_applied");
    const cat =
      ruleCat ??
      p.categoryKeys.map((k) => opts.categories.find((c) => c.systemKey === k && c.kind === p.kind)).find(Boolean) ??
      opts.categories.find((c) => c.kind === p.kind && p.description && norm(p.description).includes(norm(c.nameAr)));
    // Words the user said about the account beat the rule; the rule beats hints and assumptions.
    let account = opts.accounts.find((a) => p.accountWords.some((w) => w.length >= 3 && norm(a.name).includes(w))) ?? ruleAcc;
    if (!account && p.accountHint) {
      const byHint = opts.accounts.filter((a) => HINT_KINDS[p.accountHint!].includes(a.kind));
      if (byHint.length === 1) account = byHint[0];
    }
    if (!account && opts.accounts.length === 1) {
      account = opts.accounts[0];
      warnings.push("account_assumed");
    }
    if (p.currency && p.currency !== opts.baseCurrency) warnings.push("fx_rate_needed");
    const item = {
      kind: p.kind,
      amount: p.amount,
      currency: p.currency,
      date: p.date,
      categoryId: cat?.id ?? null,
      financialAccountId: account?.id ?? null,
      description: p.description,
      warnings,
    };
    return { ...item, missing: missingOf(item) };
  });
}

export async function previewCapture(ctx: WorkspaceContext, text: string): Promise<{ items: PreviewItem[] }> {
  assertPermission(ctx, "transactions:write");
  return { items: resolvePreview(text, await captureOptions(ctx)) };
}

// -------------------------------------------------------------------- drafts

export interface DraftInput {
  kind: "expense" | "income";
  amount?: string | null;
  currency?: string | null;
  date?: string | null;
  categoryId?: string | null;
  financialAccountId?: string | null;
  description?: string | null;
  fxRate?: string | null;
  /** Split across categories (M06-F05): decimal amounts in the draft currency, summing to `amount`. */
  splits?: { categoryId: string; amount: string }[] | null;
}

export interface DraftView {
  id: string;
  channel: string;
  status: string;
  kind: "expense" | "income";
  amount: string | null;
  amountMinor: bigint | null;
  currency: string | null;
  date: string | null;
  categoryId: string | null;
  financialAccountId: string | null;
  description: string | null;
  fxRate: string | null;
  splits: { categoryId: string; amount: string }[] | null;
  commitmentId: string | null;
  transactionId: string | null;
  createdByUserId: string;
  missing: MissingField[];
  version: number;
  createdAt: string;
}

function toView(d: typeof captureDrafts.$inferSelect): DraftView {
  const amount = d.amountMinor !== null && d.currency && isCurrencyCode(d.currency) ? Money.ofMinor(d.amountMinor, d.currency).toDecimalString() : null;
  const hasSplits = !!d.splits && d.splits.length > 1;
  const v = {
    id: d.id,
    channel: d.channel,
    status: d.status,
    kind: d.kind,
    amount,
    amountMinor: d.amountMinor,
    currency: d.currency,
    date: d.occurredOn,
    categoryId: hasSplits ? (d.categoryId ?? d.splits![0].categoryId) : d.categoryId,
    financialAccountId: d.financialAccountId,
    description: d.description,
    fxRate: d.fxRate,
    splits: d.splits ?? null,
    commitmentId: d.commitmentId,
    transactionId: d.transactionId,
    createdByUserId: d.createdByUserId,
    version: d.version,
    createdAt: d.createdAt.toISOString(),
  };
  return { ...v, missing: missingOf(v) };
}

/** Validates the supplied fields against THIS workspace; incomplete drafts are allowed. */
async function normalizeDraft(ctx: WorkspaceContext, input: DraftInput, db: DbExecutor) {
  const out: Partial<typeof captureDrafts.$inferInsert> = { kind: input.kind };
  const currency = input.currency ? input.currency.toUpperCase() : null;
  if (currency && !isCurrencyCode(currency)) throw validationFailed([{ path: ["currency"], message: "Unsupported currency", code: "invalid_currency" }]);
  out.currency = currency;
  out.amountMinor = input.amount && currency ? parseAmountMinor(input.amount, currency as CurrencyCode) : null;
  if (input.amount && !currency) out.amountMinor = null;
  if (input.date && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw validationFailed([{ path: ["date"], message: "Expected YYYY-MM-DD", code: "invalid_date" }]);
  out.occurredOn = input.date || null;
  out.description = input.description?.trim().slice(0, 200) || null;
  out.fxRate = input.fxRate ? validateRate(input.fxRate) : null;
  if (input.categoryId) {
    const [c] = await db.select({ kind: categories.kind }).from(categories).where(and(eq(categories.id, input.categoryId), eq(categories.tenantId, ctx.tenantId), isNull(categories.archivedAt)));
    if (!c) throw validationFailed([{ path: ["categoryId"], message: "Category not found in this workspace", code: "not_found" }]);
    if (c.kind !== input.kind) throw validationFailed([{ path: ["categoryId"], message: "Category kind does not match", code: "invalid_category" }]);
  }
  out.categoryId = input.categoryId || null;
  if (input.splits && input.splits.length > 1) {
    if (!currency || out.amountMinor === null) throw validationFailed([{ path: ["splits"], message: "Amount and currency are required to split", code: "missing" }]);
    let sum = 0n;
    const clean: { categoryId: string; amount: string }[] = [];
    for (const [i, sp] of input.splits.entries()) {
      const minor = parseAmountMinor(sp.amount, currency as CurrencyCode, `splits.${i}.amount`);
      sum += minor;
      const [c] = await db.select({ kind: categories.kind }).from(categories).where(and(eq(categories.id, sp.categoryId), eq(categories.tenantId, ctx.tenantId), isNull(categories.archivedAt)));
      if (!c || c.kind !== input.kind) throw validationFailed([{ path: ["splits", i, "categoryId"], message: "Category not found in this workspace", code: "not_found" }]);
      clean.push({ categoryId: sp.categoryId, amount: Money.ofMinor(minor, currency as CurrencyCode).toDecimalString() });
    }
    if (sum !== out.amountMinor) throw validationFailed([{ path: ["splits"], message: "Split amounts must add up to the total", code: "split_mismatch" }]);
    out.splits = clean;
    out.categoryId = clean[0].categoryId;
  } else {
    out.splits = null;
  }
  if (input.financialAccountId) {
    const [a] = await db.select({ id: financialAccounts.id }).from(financialAccounts).where(and(eq(financialAccounts.id, input.financialAccountId), eq(financialAccounts.tenantId, ctx.tenantId), isNull(financialAccounts.archivedAt)));
    if (!a) throw validationFailed([{ path: ["financialAccountId"], message: "Account not found in this workspace", code: "not_found" }]);
  }
  out.financialAccountId = input.financialAccountId || null;
  return out;
}

/**
 * Saves confirmed preview items as drafts. `eventKey` (client request id or
 * provider message id) makes a repeated submission return the SAME drafts.
 */
export async function saveDrafts(
  ctx: WorkspaceContext,
  channel: Channel,
  items: DraftInput[],
  eventKey: string | null,
  request?: RequestMeta,
): Promise<DraftView[]> {
  assertPermission(ctx, "transactions:write");
  if (items.length === 0 || items.length > 5) throw validationFailed([{ path: ["items"], message: "Between 1 and 5 items", code: "invalid" }]);
  return getDb().transaction(async (tx) => {
    const out: DraftView[] = [];
    for (let i = 0; i < items.length; i++) {
      const key = eventKey ? `${eventKey}#${i}` : null;
      const values = await normalizeDraft(ctx, items[i], tx);
      const inserted = await tx
        .insert(captureDrafts)
        .values({ ...values, kind: items[i].kind, tenantId: ctx.tenantId, createdByUserId: ctx.userId, channel, sourceEventKey: key })
        .onConflictDoNothing()
        .returning();
      if (inserted[0]) {
        out.push(toView(inserted[0]));
        await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "draft.created", entityType: "capture_draft", entityId: inserted[0].id, metadata: { channel }, request });
      } else {
        const [existing] = await tx.select().from(captureDrafts).where(and(eq(captureDrafts.tenantId, ctx.tenantId), eq(captureDrafts.channel, channel), eq(captureDrafts.sourceEventKey, key!)));
        out.push(toView(existing));
      }
    }
    return out;
  });
}

/**
 * Open drafts. Members who can read transactions see all of them (to review
 * and approve); a contributor (write without read) sees only their own.
 */
export async function listDrafts(ctx: WorkspaceContext, db: DbExecutor = getDb()): Promise<DraftView[]> {
  if (!ctx.permissions.has("transactions:read")) assertPermission(ctx, "transactions:write");
  const own = ctx.permissions.has("transactions:read") ? undefined : eq(captureDrafts.createdByUserId, ctx.userId);
  const rows = await db
    .select()
    .from(captureDrafts)
    .where(and(eq(captureDrafts.tenantId, ctx.tenantId), eq(captureDrafts.status, "draft"), own))
    .orderBy(desc(captureDrafts.createdAt))
    .limit(50);
  return rows.map(toView);
}

async function lockDraft(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [d] = await tx.select().from(captureDrafts).where(and(eq(captureDrafts.id, id), eq(captureDrafts.tenantId, ctx.tenantId))).for("update");
  if (!d) throw notFound("Draft not found");
  // A contributor (no transactions:read) can only touch their own drafts.
  if (!ctx.permissions.has("transactions:read") && d.createdByUserId !== ctx.userId) throw notFound("Draft not found");
  return d;
}

export async function updateDraft(ctx: WorkspaceContext, id: string, version: number, input: DraftInput, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  return getDb().transaction(async (tx) => {
    const d = await lockDraft(tx, ctx, id);
    if (d.status !== "draft") throw conflict("Draft is no longer editable");
    if (d.version !== version) throw conflict("Draft was modified elsewhere; reload and try again");
    const values = await normalizeDraft(ctx, input, tx);
    const [u] = await tx
      .update(captureDrafts)
      .set({ ...values, version: d.version + 1, updatedAt: new Date() })
      .where(eq(captureDrafts.id, id))
      .returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "draft.updated", entityType: "capture_draft", entityId: id, request });
    return toView(u);
  });
}

export async function discardDraft(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  return getDb().transaction(async (tx) => {
    const d = await lockDraft(tx, ctx, id);
    if (d.status === "posted") throw conflict("A posted draft cannot be discarded; void the transaction instead");
    if (d.status === "discarded") return toView(d);
    const [u] = await tx.update(captureDrafts).set({ status: "discarded", version: d.version + 1, updatedAt: new Date() }).where(eq(captureDrafts.id, id)).returning();
    await releaseOccurrenceDraft(tx, id);
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "draft.discarded", entityType: "capture_draft", entityId: id, request });
    return toView(u);
  });
}

/** The explicit, separate posting step. Posting the same draft twice returns the first result. */
export async function postDraft(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  return getDb().transaction(async (tx) => {
    const d = await lockDraft(tx, ctx, id);
    if (d.status === "posted") return toView(d);
    if (d.status === "discarded") throw conflict("A discarded draft cannot be posted");
    const missing = missingOf({ amount: d.amountMinor ? "x" : null, currency: d.currency, date: d.occurredOn, categoryId: d.categoryId, financialAccountId: d.financialAccountId });
    if (missing.length) throw validationFailed(missing.map((m) => ({ path: [m], message: `${m} is required to post`, code: "missing" })));
    const { transactionId } = await postCapturedTransaction(tx, ctx, {
      id: d.id,
      kind: d.kind,
      amountMinor: d.amountMinor!,
      currency: d.currency as CurrencyCode,
      occurredOn: d.occurredOn!,
      categoryId: d.categoryId,
      splits: d.splits && d.splits.length > 1 ? d.splits.map((sp) => ({ categoryId: sp.categoryId, amountMinor: parseAmountMinor(sp.amount, d.currency as CurrencyCode) })) : null,
      financialAccountId: d.financialAccountId!,
      description: d.description,
      fxRate: d.fxRate,
      channel: d.channel,
    });
    const [u] = await tx.update(captureDrafts).set({ status: "posted", transactionId, version: d.version + 1, updatedAt: new Date() }).where(eq(captureDrafts.id, id)).returning();
    if (d.commitmentId && d.commitmentDueDate) await markOccurrencePaid(tx, ctx, d.commitmentId, d.commitmentDueDate, transactionId);
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "draft.posted", entityType: "capture_draft", entityId: id, metadata: { transactionId, channel: d.channel }, request });
    return toView(u);
  });
}

/** Follow-up answer "I didn't spend anything today" (once per user, workspace and local day). */
export async function recordNoSpend(ctx: WorkspaceContext, channel: Channel, now: Date = new Date()) {
  assertPermission(ctx, "transactions:write");
  const { timezone } = await workspaceMoneySettings(ctx);
  const localDate = todayIn(timezone, now);
  const rows = await getDb()
    .insert(spendCheckins)
    .values({ userId: ctx.userId, tenantId: ctx.tenantId, localDate, channel })
    .onConflictDoNothing()
    .returning({ id: spendCheckins.id });
  return { localDate, recorded: rows.length > 0 };
}

/** Read model of a stored draft (used by other capture sources). */
export const draftView = toView;
