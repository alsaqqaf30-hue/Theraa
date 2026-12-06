import "server-only";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { addDays, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { bizDocEvents, bizDocLines, bizDocs, businessSettings, categories, ledgerAccounts, parties, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { accountForPosting, parseAmountMinor, postTransaction, systemLedger, workspaceMoneySettings, type LineInput } from "./ledger";
import { ensureCategory, line } from "./loans";

/**
 * Business receivables (M20) and payables (M21), accrual basis.
 *
 * Invoice issued:  DR receivable (total) / CR income per line (net, its category) / CR VAT payable.
 * Bill approved:   DR expense per line (net) / DR VAT recoverable / CR payable (total). Cash unchanged.
 * Receipt:         DR bank / CR receivable (one payment may settle several invoices).
 * Bill payment:    DR payable / CR bank.
 * Credit note:     reverses part of the revenue (or cost) and the tax pro rata, against the open balance.
 * Write-off:       DR bad debt expense / CR receivable; reason required, audited.
 *
 * Every movement is its own posted transaction, so voiding it (normal void)
 * reopens the balance. Nothing is ever sent to a client or supplier.
 * Cash-basis reporting of invoices and bills is not built.
 */

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());

type Doc = typeof bizDocs.$inferSelect;
type DocKind = "invoice" | "bill";

const SYS = {
  accounts_receivable: { code: "1200", nameAr: "ذمم مدينة (عملاء)", nameEn: "Accounts receivable", accountClass: "asset", parent: "1000" },
  vat_recoverable: { code: "1300", nameAr: "ضريبة مدخلات قابلة للاسترداد", nameEn: "VAT recoverable", accountClass: "asset", parent: "1000" },
  accounts_payable: { code: "2500", nameAr: "ذمم دائنة (موردون)", nameEn: "Accounts payable", accountClass: "liability", parent: "2000" },
  vat_payable: { code: "2600", nameAr: "ضريبة مخرجات مستحقة", nameEn: "VAT payable", accountClass: "liability", parent: "2000" },
} as const;

/** Control accounts are created on first use (older workspaces do not have them). */
async function sysAccount(tx: DbExecutor, ctx: WorkspaceContext, key: keyof typeof SYS) {
  const [row] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ctx.tenantId), eq(ledgerAccounts.systemKey, key)));
  if (row) return row.id;
  const d = SYS[key];
  const { base } = await workspaceMoneySettings(ctx, tx);
  const [parent] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ctx.tenantId), eq(ledgerAccounts.code, d.parent)));
  const [la] = await tx
    .insert(ledgerAccounts)
    .values({ tenantId: ctx.tenantId, code: d.code, nameAr: d.nameAr, nameEn: d.nameEn, accountClass: d.accountClass, parentId: parent?.id ?? null, currency: base, systemKey: key })
    .onConflictDoNothing()
    .returning({ id: ledgerAccounts.id });
  if (la) return la.id;
  const [again] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ctx.tenantId), eq(ledgerAccounts.systemKey, key)));
  if (!again) throw conflict(`Ledger code ${d.code} is already used; cannot create ${d.nameEn}`);
  return again.id;
}

// ------------------------------------------------------------------ parties

export interface PartyInput {
  kind: "client" | "supplier";
  name: string;
  email?: string | null;
  phone?: string | null;
  taxId?: string | null;
  paymentTermsDays?: number | null;
  notes?: string | null;
}

export async function createParty(ctx: WorkspaceContext, input: PartyInput, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  return getDb().transaction(async (tx) => {
    const [p] = await tx
      .insert(parties)
      .values({ tenantId: ctx.tenantId, kind: input.kind, name: input.name.trim(), email: input.email?.trim() || null, phone: input.phone?.trim() || null, taxId: input.taxId?.trim() || null, paymentTermsDays: input.paymentTermsDays ?? 30, notes: input.notes?.trim() || null })
      .returning();
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: `${input.kind}.created`, entityType: "party", entityId: p.id, after: { name: p.name }, request });
    return p;
  });
}

export async function listParties(ctx: WorkspaceContext, kind: "client" | "supplier") {
  assertPermission(ctx, "transactions:read");
  return getDb().select().from(parties).where(and(eq(parties.tenantId, ctx.tenantId), eq(parties.kind, kind))).orderBy(asc(parties.name));
}

async function partyOf(tx: DbExecutor, ctx: WorkspaceContext, id: string, kind: "client" | "supplier", path = "partyId") {
  const [p] = await tx.select().from(parties).where(and(eq(parties.id, id), eq(parties.tenantId, ctx.tenantId)));
  if (!p || p.archivedAt) throw invalid(path, "Not found in this workspace", "not_found");
  if (p.kind !== kind) throw invalid(path, kind === "client" ? "Choose a client" : "Choose a supplier", "wrong_party");
  return p;
}

// -------------------------------------------------------------------- views

export type DocState = "draft" | "submitted" | "rejected" | "void" | "open" | "partially_paid" | "paid" | "overdue";

export interface DocView {
  id: string;
  kind: DocKind;
  number: string;
  partyId: string;
  partyName: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  status: Doc["status"];
  state: DocState;
  subtotal: string;
  tax: string;
  total: string;
  totalMinor: bigint;
  paid: string;
  credited: string;
  writtenOff: string;
  outstanding: string;
  outstandingMinor: bigint;
  daysOverdue: number;
  expectedDate: string | null;
  confidence: "high" | "medium" | "low";
  clientId: string | null;
  submittedByUserId: string | null;
  createdByUserId: string | null;
  lines: { description: string; quantity: string; unitPrice: string; taxRate: string; net: string; tax: string; categoryId: string }[];
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const POSTED = new Set(["issued", "approved"]);

async function loadDocs(db: DbExecutor, ctx: WorkspaceContext, where: { kind?: DocKind; ids?: string[] }) {
  const conds = [eq(bizDocs.tenantId, ctx.tenantId)];
  if (where.kind) conds.push(eq(bizDocs.kind, where.kind));
  if (where.ids) conds.push(inArray(bizDocs.id, where.ids.length ? where.ids : ["00000000-0000-0000-0000-000000000000"]));
  const rows = await db.select({ d: bizDocs, partyName: parties.name }).from(bizDocs).innerJoin(parties, eq(parties.id, bizDocs.partyId)).where(and(...conds)).orderBy(asc(bizDocs.dueDate), asc(bizDocs.number));
  const ids = rows.map((r) => r.d.id);
  if (!ids.length) return [];
  const lines = await db.select().from(bizDocLines).where(inArray(bizDocLines.docId, ids)).orderBy(asc(bizDocLines.lineNo));
  const events = await db
    .select({ e: bizDocEvents })
    .from(bizDocEvents)
    .innerJoin(transactions, and(eq(transactions.id, bizDocEvents.transactionId), eq(transactions.tenantId, bizDocEvents.tenantId)))
    .where(and(inArray(bizDocEvents.docId, ids), inArray(transactions.status, ["posted", "reconciled"])));
  const today = todayIn((await workspaceMoneySettings(ctx, db)).timezone);
  return rows.map(({ d, partyName }) => {
    const ev = events.map((x) => x.e).filter((e) => e.docId === d.id);
    const sum = (k: string) => ev.filter((e) => e.kind === k).reduce((s, e) => s + e.amountMinor, 0n);
    const paid = sum("payment");
    const credited = sum("credit_note");
    const writtenOff = sum("write_off");
    const posted = POSTED.has(d.status);
    const outstanding = posted ? d.totalMinor - paid - credited - writtenOff : 0n;
    const overdueDays = posted && outstanding > 0n && d.dueDate < today ? daysBetween(d.dueDate, today) : 0;
    const state: DocState = !posted
      ? (d.status as DocState)
      : outstanding <= 0n
        ? "paid"
        : overdueDays > 0
          ? "overdue"
          : paid + credited > 0n
            ? "partially_paid"
            : "open";
    const cur = d.currency;
    const view: DocView = {
      id: d.id,
      kind: d.kind,
      number: d.number,
      partyId: d.partyId,
      partyName,
      issueDate: d.issueDate,
      dueDate: d.dueDate,
      currency: cur,
      status: d.status,
      state,
      subtotal: dec(d.subtotalMinor, cur),
      tax: dec(d.taxMinor, cur),
      total: dec(d.totalMinor, cur),
      totalMinor: d.totalMinor,
      paid: dec(paid, cur),
      credited: dec(credited, cur),
      writtenOff: dec(writtenOff, cur),
      outstanding: dec(outstanding, cur),
      outstandingMinor: outstanding,
      daysOverdue: overdueDays,
      expectedDate: d.expectedDate,
      confidence: d.confidence,
      clientId: d.clientId,
      submittedByUserId: d.submittedByUserId,
      createdByUserId: d.createdByUserId,
      lines: lines
        .filter((l) => l.docId === d.id)
        .map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: dec(l.unitPriceMinor, cur), taxRate: (l.taxRateBp / 100).toFixed(2), net: dec(l.netMinor, cur), tax: dec(l.taxMinor, cur), categoryId: l.categoryId })),
    };
    return { view, doc: d, events: ev, lines: lines.filter((l) => l.docId === d.id) };
  });
}

export async function listDocs(ctx: WorkspaceContext, kind: DocKind) {
  assertPermission(ctx, "transactions:read");
  return (await loadDocs(getDb(), ctx, { kind })).map((x) => x.view);
}

export async function getDoc(ctx: WorkspaceContext, id: string) {
  assertPermission(ctx, "transactions:read");
  const [x] = await loadDocs(getDb(), ctx, { ids: [id] });
  if (!x) throw notFound("Document not found");
  return x.view;
}

// ------------------------------------------------------------------- create

export interface DocLineInput {
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate?: string | null;
  categoryId: string;
}
export interface DocInput {
  kind: DocKind;
  partyId: string;
  number: string;
  issueDate: string;
  dueDate?: string | null;
  currency: string;
  lines: DocLineInput[];
  expectedDate?: string | null;
  confidence?: "high" | "medium" | "low" | null;
  clientId?: string | null;
  notes?: string | null;
  /** Bills: save even though this supplier reference already exists (after review). */
  allowDuplicate?: boolean;
}

function parseQty(q: string, path: string) {
  const s = q.trim().replace(",", ".");
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(s) || Number(s) <= 0) throw invalid(path, "Enter a quantity like 1 or 2.5", "invalid");
  const [i, f = ""] = s.split(".");
  return { text: s, milli: BigInt(i) * 1000n + BigInt((f + "000").slice(0, 3)) };
}
const roundDiv = (a: bigint, b: bigint) => (a * 2n + b) / (2n * b);

export async function createDoc(ctx: WorkspaceContext, input: DocInput, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const id = await getDb().transaction(async (tx) => {
    const { base } = await workspaceMoneySettings(ctx, tx);
    if (input.currency !== base) throw invalid("currency", `Invoices and bills are recorded in the workspace currency (${base})`, "currency_mismatch");
    const cur = base as CurrencyCode;
    const party = await partyOf(tx, ctx, input.partyId, input.kind === "invoice" ? "client" : "supplier");
    if (input.clientId) {
      if (input.kind !== "bill") throw invalid("clientId", "Only bills can be attributed to a client", "invalid");
      await partyOf(tx, ctx, input.clientId, "client", "clientId");
    }
    const number = input.number.trim();
    const dupes = await tx
      .select({ id: bizDocs.id })
      .from(bizDocs)
      .where(and(eq(bizDocs.tenantId, ctx.tenantId), eq(bizDocs.kind, input.kind), eq(bizDocs.number, number), ne(bizDocs.status, "void"), ...(input.kind === "bill" ? [eq(bizDocs.partyId, party.id)] : [])));
    if (dupes.length && (input.kind === "invoice" || !input.allowDuplicate)) {
      throw conflict(input.kind === "invoice" ? `Invoice number ${number} already exists in this workspace` : `Bill ${number} from this supplier already exists; review it or save as a confirmed duplicate`);
    }
    if (!input.lines.length || input.lines.length > 50) throw invalid("lines", "Between 1 and 50 lines", "invalid");
    const lines = [];
    for (const [i, l] of input.lines.entries()) {
      const q = parseQty(l.quantity, `lines.${i}.quantity`);
      const unit = parseAmountMinor(l.unitPrice, cur, `lines.${i}.unitPrice`);
      const bp = l.taxRate ? Math.round(Number(l.taxRate) * 100) : 0;
      if (!Number.isFinite(bp) || bp < 0 || bp > 10000) throw invalid(`lines.${i}.taxRate`, "Tax rate between 0 and 100%", "invalid");
      const [c] = await tx.select({ kind: categories.kind }).from(categories).where(and(eq(categories.id, l.categoryId), eq(categories.tenantId, ctx.tenantId)));
      const want = input.kind === "invoice" ? "income" : "expense";
      if (!c || c.kind !== want) throw invalid(`lines.${i}.categoryId`, `Choose an ${want} category`, "invalid_category");
      const net = roundDiv(q.milli * unit, 1000n);
      if (net <= 0n) throw invalid(`lines.${i}.unitPrice`, "Line amount must be more than zero", "too_small");
      const tax = roundDiv(net * BigInt(bp), 10000n);
      lines.push({ lineNo: i + 1, description: l.description.trim().slice(0, 200) || "-", quantity: q.text, unitPriceMinor: unit, taxRateBp: bp, categoryId: l.categoryId, netMinor: net, taxMinor: tax });
    }
    const subtotal = lines.reduce((s, l) => s + l.netMinor, 0n);
    const tax = lines.reduce((s, l) => s + l.taxMinor, 0n);
    const dueDate = input.dueDate || addDays(input.issueDate, party.paymentTermsDays);
    if (dueDate < input.issueDate) throw invalid("dueDate", "The due date cannot be before the issue date", "invalid_date");
    const [d] = await tx
      .insert(bizDocs)
      .values({
        tenantId: ctx.tenantId, kind: input.kind, partyId: party.id, number, issueDate: input.issueDate, dueDate, currency: cur, subtotalMinor: subtotal, taxMinor: tax, totalMinor: subtotal + tax,
        expectedDate: input.expectedDate || null, confidence: input.confidence ?? "medium", clientId: input.clientId || null, notes: input.notes?.trim() || null, createdByUserId: ctx.userId,
      })
      .returning({ id: bizDocs.id });
    await tx.insert(bizDocLines).values(lines.map((l) => ({ ...l, tenantId: ctx.tenantId, docId: d.id })));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: `${input.kind}.created`, entityType: "biz_doc", entityId: d.id, after: { number, total: dec(subtotal + tax, cur), duplicateConfirmed: dupes.length > 0 }, request });
    return d.id;
  });
  return getDoc(ctx, id);
}

async function lockDoc(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [d] = await tx.select().from(bizDocs).where(and(eq(bizDocs.id, id), eq(bizDocs.tenantId, ctx.tenantId))).for("update");
  if (!d) throw notFound("Document not found");
  return d;
}

// ------------------------------------------------------------ posting (F04, M21-F03)

/** Issue a draft invoice: posts the receivable once (accrual). */
export async function issueInvoice(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const d = await lockDoc(tx, ctx, id);
    if (d.kind !== "invoice") throw invalid("id", "Not an invoice", "invalid");
    if (d.status !== "draft") throw conflict("Only a draft invoice can be issued");
    const cur = d.currency as CurrencyCode;
    const docLines = await tx.select().from(bizDocLines).where(eq(bizDocLines.docId, d.id)).orderBy(asc(bizDocLines.lineNo));
    const income = (await systemLedger(tx, ctx.tenantId, "income")).id;
    const lines: LineInput[] = [line(await sysAccount(tx, ctx, "accounts_receivable"), "debit", d.totalMinor, cur)];
    for (const l of docLines) lines.push(line(income, "credit", l.netMinor, cur, l.categoryId));
    if (d.taxMinor > 0n) lines.push(line(await sysAccount(tx, ctx, "vat_payable"), "credit", d.taxMinor, cur));
    const posted = await postTransaction(tx, ctx, { kind: "adjustment", occurredOn: d.issueDate, description: `فاتورة ${d.number}`, amountMinor: d.totalMinor, currency: cur, sourceType: "manual", sourceMeta: { bizDocId: d.id }, idempotencyKey: `biz-issue:${d.id}`, lines });
    await tx.update(bizDocs).set({ status: "issued", postingTransactionId: posted.transactionId, updatedAt: new Date() }).where(eq(bizDocs.id, d.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "invoice.issued", entityType: "biz_doc", entityId: d.id, after: { number: d.number, total: dec(d.totalMinor, cur) }, request });
  });
  return getDoc(ctx, id);
}

export async function getBusinessSettings(ctx: WorkspaceContext) {
  const [s] = await getDb().select().from(businessSettings).where(eq(businessSettings.tenantId, ctx.tenantId));
  return { billApprovalRequired: s?.billApprovalRequired ?? false };
}

export async function setBusinessSettings(ctx: WorkspaceContext, input: { billApprovalRequired: boolean }, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  await getDb().transaction(async (tx) => {
    await tx.insert(businessSettings).values({ tenantId: ctx.tenantId, billApprovalRequired: input.billApprovalRequired }).onConflictDoUpdate({ target: businessSettings.tenantId, set: { billApprovalRequired: input.billApprovalRequired, updatedAt: new Date() } });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "business.settings_updated", entityType: "workspace", entityId: ctx.tenantId, after: input, request });
  });
  return getBusinessSettings(ctx);
}

/** M21-F07: hand a bill to an approver. */
export async function submitBill(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  await getDb().transaction(async (tx) => {
    const d = await lockDoc(tx, ctx, id);
    if (d.kind !== "bill") throw invalid("id", "Not a bill", "invalid");
    if (d.status !== "draft" && d.status !== "rejected") throw conflict("Only a draft or rejected bill can be submitted");
    await tx.update(bizDocs).set({ status: "submitted", submittedByUserId: ctx.userId, updatedAt: new Date() }).where(eq(bizDocs.id, d.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "bill.submitted", entityType: "biz_doc", entityId: d.id, request });
  });
  return getDoc(ctx, id);
}

/**
 * Approve = recognise the payable (accrual): DR expense / DR VAT recoverable /
 * CR payable. With approval required, the bill must be submitted and the
 * approver must be someone other than whoever created or submitted it.
 */
export async function approveBill(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  const { billApprovalRequired } = await getBusinessSettings(ctx);
  await getDb().transaction(async (tx) => {
    const d = await lockDoc(tx, ctx, id);
    if (d.kind !== "bill") throw invalid("id", "Not a bill", "invalid");
    if (billApprovalRequired) {
      if (d.status !== "submitted") throw conflict("Submit the bill for approval first");
      if (d.submittedByUserId === ctx.userId || d.createdByUserId === ctx.userId) throw validationFailed([{ path: ["id"], message: "Another person must approve this bill", code: "approver_required" }]);
    } else if (d.status !== "draft" && d.status !== "submitted") {
      throw conflict("This bill cannot be approved");
    }
    const cur = d.currency as CurrencyCode;
    const docLines = await tx.select().from(bizDocLines).where(eq(bizDocLines.docId, d.id)).orderBy(asc(bizDocLines.lineNo));
    const expense = (await systemLedger(tx, ctx.tenantId, "expense")).id;
    const lines: LineInput[] = docLines.map((l) => line(expense, "debit", l.netMinor, cur, l.categoryId));
    if (d.taxMinor > 0n) lines.push(line(await sysAccount(tx, ctx, "vat_recoverable"), "debit", d.taxMinor, cur));
    lines.push(line(await sysAccount(tx, ctx, "accounts_payable"), "credit", d.totalMinor, cur));
    const posted = await postTransaction(tx, ctx, { kind: "adjustment", occurredOn: d.issueDate, description: `فاتورة مورد ${d.number}`, amountMinor: d.totalMinor, currency: cur, sourceType: "manual", sourceMeta: { bizDocId: d.id }, idempotencyKey: `biz-approve:${d.id}`, lines });
    await tx.update(bizDocs).set({ status: "approved", approvedByUserId: ctx.userId, postingTransactionId: posted.transactionId, updatedAt: new Date() }).where(eq(bizDocs.id, d.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "bill.approved", entityType: "biz_doc", entityId: d.id, after: { total: dec(d.totalMinor, cur) }, request });
  });
  return getDoc(ctx, id);
}

export async function rejectBill(ctx: WorkspaceContext, id: string, reason: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const d = await lockDoc(tx, ctx, id);
    if (d.kind !== "bill" || d.status !== "submitted") throw conflict("Only a submitted bill can be rejected");
    await tx.update(bizDocs).set({ status: "rejected", updatedAt: new Date() }).where(eq(bizDocs.id, d.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "bill.rejected", entityType: "biz_doc", entityId: d.id, after: { reason }, request });
  });
  return getDoc(ctx, id);
}

/** Unposted documents only; a posted one is reduced with a credit note instead. */
export async function voidDoc(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  await getDb().transaction(async (tx) => {
    const d = await lockDoc(tx, ctx, id);
    if (POSTED.has(d.status)) throw conflict("A posted document is reduced with a credit note, not voided");
    if (d.status === "void") throw conflict("Already void");
    await tx.update(bizDocs).set({ status: "void", updatedAt: new Date() }).where(eq(bizDocs.id, d.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: `${d.kind}.voided`, entityType: "biz_doc", entityId: d.id, request });
  });
  return getDoc(ctx, id);
}

// ----------------------------------------------------------- movements (F05/F06)

/** One bank movement allocated to one or more invoices (receipt) or bills (payment). */
export async function recordPayment(ctx: WorkspaceContext, input: { kind: DocKind; accountId: string; date: string; allocations: { docId: string; amount: string }[]; note?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  if (!input.allocations.length || input.allocations.length > 50) throw invalid("allocations", "Between 1 and 50 documents", "invalid");
  const ids = input.allocations.map((a) => a.docId);
  if (new Set(ids).size !== ids.length) throw invalid("allocations", "Each document once", "invalid");
  await getDb().transaction(async (tx) => {
    for (const docId of [...ids].sort()) await lockDoc(tx, ctx, docId);
    const docs = await loadDocs(tx, ctx, { ids });
    const { base } = await workspaceMoneySettings(ctx, tx);
    const cur = base as CurrencyCode;
    const acc = await accountForPosting(tx, ctx, input.accountId, "accountId");
    if (acc.currency !== cur) throw invalid("accountId", `Choose a ${cur} account`, "currency_mismatch");
    let total = 0n;
    const allocs: { docId: string; amount: bigint }[] = [];
    for (const [i, a] of input.allocations.entries()) {
      const x = docs.find((d) => d.doc.id === a.docId);
      if (!x || x.doc.kind !== input.kind) throw invalid(`allocations.${i}.docId`, `Choose a ${input.kind}`, "not_found");
      if (!POSTED.has(x.doc.status)) throw invalid(`allocations.${i}.docId`, input.kind === "invoice" ? "Issue the invoice first" : "Approve the bill first", "not_posted");
      const amount = parseAmountMinor(a.amount, cur, `allocations.${i}.amount`);
      if (amount > x.view.outstandingMinor) throw invalid(`allocations.${i}.amount`, `Only ${x.view.outstanding} is open on ${x.doc.number}`, "too_big");
      total += amount;
      allocs.push({ docId: a.docId, amount });
    }
    const control = await sysAccount(tx, ctx, input.kind === "invoice" ? "accounts_receivable" : "accounts_payable");
    const lines =
      input.kind === "invoice" ? [line(acc.ledgerAccountId, "debit", total, cur), line(control, "credit", total, cur)] : [line(control, "debit", total, cur), line(acc.ledgerAccountId, "credit", total, cur)];
    const numbers = docs.map((d) => d.doc.number).join("، ");
    const posted = await postTransaction(tx, ctx, {
      kind: "adjustment",
      occurredOn: input.date,
      description: (input.kind === "invoice" ? `تحصيل: ${numbers}` : `سداد مورد: ${numbers}`).slice(0, 200),
      amountMinor: total,
      currency: cur,
      sourceType: "manual",
      sourceMeta: { bizPayment: input.kind },
      idempotencyKey: `biz-pay:${crypto.randomUUID()}`,
      lines,
    });
    await tx.insert(bizDocEvents).values(allocs.map((a) => ({ tenantId: ctx.tenantId, docId: a.docId, kind: "payment" as const, amountMinor: a.amount, occurredOn: input.date, transactionId: posted.transactionId, note: input.note?.trim() || null, createdByUserId: ctx.userId })));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: input.kind === "invoice" ? "invoice.payment_received" : "bill.payment_made", entityType: "transaction", entityId: posted.transactionId, after: { allocations: input.allocations }, request });
  });
  return Promise.all(ids.map((id) => getDoc(ctx, id)));
}

/** Credit note against an open invoice or bill: reverses revenue/cost and tax pro rata; no cash moves. */
export async function creditNote(ctx: WorkspaceContext, id: string, input: { amount: string; date: string; note?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    await lockDoc(tx, ctx, id);
    const [x] = await loadDocs(tx, ctx, { ids: [id] });
    const d = x.doc;
    if (!POSTED.has(d.status)) throw conflict("Only an issued invoice or approved bill can be credited");
    const cur = d.currency as CurrencyCode;
    const amount = parseAmountMinor(input.amount, cur, "amount");
    if (amount > x.view.outstandingMinor) throw invalid("amount", `Only ${x.view.outstanding} is open`, "too_big");
    const taxPart = d.taxMinor === 0n ? 0n : roundDiv(amount * d.taxMinor, d.totalMinor);
    const netPart = amount - taxPart;
    const cat = x.lines[0].categoryId;
    let lines: LineInput[];
    if (d.kind === "invoice") {
      lines = [line((await systemLedger(tx, ctx.tenantId, "income")).id, "debit", netPart, cur, cat)];
      if (taxPart > 0n) lines.push(line(await sysAccount(tx, ctx, "vat_payable"), "debit", taxPart, cur));
      lines.push(line(await sysAccount(tx, ctx, "accounts_receivable"), "credit", amount, cur));
    } else {
      lines = [line(await sysAccount(tx, ctx, "accounts_payable"), "debit", amount, cur), line((await systemLedger(tx, ctx.tenantId, "expense")).id, "credit", netPart, cur, cat)];
      if (taxPart > 0n) lines.push(line(await sysAccount(tx, ctx, "vat_recoverable"), "credit", taxPart, cur));
    }
    const posted = await postTransaction(tx, ctx, { kind: "adjustment", occurredOn: input.date, description: `إشعار دائن ${d.number}`, amountMinor: amount, currency: cur, sourceType: "manual", sourceMeta: { bizDocId: d.id, creditNote: true }, idempotencyKey: `biz-credit:${d.id}:${crypto.randomUUID()}`, lines });
    await tx.insert(bizDocEvents).values({ tenantId: ctx.tenantId, docId: d.id, kind: "credit_note", amountMinor: amount, occurredOn: input.date, transactionId: posted.transactionId, note: input.note?.trim() || null, createdByUserId: ctx.userId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: `${d.kind}.credit_note`, entityType: "biz_doc", entityId: d.id, after: { amount: input.amount }, request });
  });
  return getDoc(ctx, id);
}

/** Approved bad debt on an invoice: an expense, never a cash receipt. */
export async function writeOffInvoice(ctx: WorkspaceContext, id: string, input: { amount?: string | null; date: string; reason: string }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  assertPermission(ctx, "accounts:write");
  await getDb().transaction(async (tx) => {
    await lockDoc(tx, ctx, id);
    const [x] = await loadDocs(tx, ctx, { ids: [id] });
    if (x.doc.kind !== "invoice" || x.doc.status !== "issued") throw conflict("Only an issued invoice can be written off");
    const cur = x.doc.currency as CurrencyCode;
    const amount = input.amount ? parseAmountMinor(input.amount, cur, "amount") : x.view.outstandingMinor;
    if (amount <= 0n || amount > x.view.outstandingMinor) throw invalid("amount", `Only ${x.view.outstanding} is open`, "too_big");
    const badDebt = await ensureCategory(tx, ctx.tenantId, "bad_debt", "expense", "ديون معدومة", "Bad debt written off");
    const posted = await postTransaction(tx, ctx, {
      kind: "adjustment", occurredOn: input.date, description: `شطب فاتورة ${x.doc.number}`, amountMinor: amount, currency: cur, sourceType: "manual", sourceMeta: { bizDocId: id, writeOff: true },
      idempotencyKey: `biz-wo:${id}:${crypto.randomUUID()}`,
      lines: [line((await systemLedger(tx, ctx.tenantId, "expense")).id, "debit", amount, cur, badDebt), line(await sysAccount(tx, ctx, "accounts_receivable"), "credit", amount, cur)],
    });
    await tx.insert(bizDocEvents).values({ tenantId: ctx.tenantId, docId: id, kind: "write_off", amountMinor: amount, occurredOn: input.date, transactionId: posted.transactionId, note: input.reason.trim(), createdByUserId: ctx.userId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "invoice.written_off", entityType: "biz_doc", entityId: id, after: { amount: dec(amount, cur), reason: input.reason.trim() }, request });
  });
  return getDoc(ctx, id);
}

/** M20-F09: the expected date and confidence are a forecast only; nothing posts. */
export async function setForecast(ctx: WorkspaceContext, id: string, input: { expectedDate: string | null; confidence: "high" | "medium" | "low" }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  await getDb().transaction(async (tx) => {
    await lockDoc(tx, ctx, id);
    await tx.update(bizDocs).set({ expectedDate: input.expectedDate, confidence: input.confidence, updatedAt: new Date() }).where(eq(bizDocs.id, id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "biz_doc.forecast_set", entityType: "biz_doc", entityId: id, after: input, request });
  });
  return getDoc(ctx, id);
}

// ------------------------------------------------------------------ reports

export const AGING_BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;
export function agingBucket(daysOverdue: number): (typeof AGING_BUCKETS)[number] {
  if (daysOverdue <= 0) return "current";
  if (daysOverdue <= 30) return "d1_30";
  if (daysOverdue <= 60) return "d31_60";
  if (daysOverdue <= 90) return "d61_90";
  return "d90_plus";
}

/** M20-F07 / M21-F06: open balances by due-date bucket, per party and in total. */
export async function aging(ctx: WorkspaceContext, kind: DocKind) {
  const { base } = await workspaceMoneySettings(ctx);
  const open = (await listDocs(ctx, kind)).filter((d) => d.outstandingMinor > 0n);
  const zero = () => Object.fromEntries(AGING_BUCKETS.map((b) => [b, 0n])) as Record<(typeof AGING_BUCKETS)[number], bigint>;
  const total = zero();
  const byParty = new Map<string, { partyName: string; buckets: ReturnType<typeof zero> }>();
  for (const d of open) {
    const b = agingBucket(d.daysOverdue);
    total[b] += d.outstandingMinor;
    const p = byParty.get(d.partyId) ?? { partyName: d.partyName, buckets: zero() };
    p.buckets[b] += d.outstandingMinor;
    byParty.set(d.partyId, p);
  }
  const fmt = (r: ReturnType<typeof zero>) => Object.fromEntries(AGING_BUCKETS.map((b) => [b, dec(r[b], base)]));
  return {
    currency: base,
    total: fmt(total),
    parties: [...byParty.entries()].map(([partyId, p]) => ({ partyId, partyName: p.partyName, buckets: fmt(p.buckets) })),
    documents: open.map((d) => ({ id: d.id, number: d.number, partyName: d.partyName, dueDate: d.dueDate, daysOverdue: d.daysOverdue, bucket: agingBucket(d.daysOverdue), outstanding: d.outstanding })),
  };
}

/** M20-F09 / M21-F08: expected receipts and payments by month (forecast only; settled documents drop out). */
export async function bizCashForecast(ctx: WorkspaceContext) {
  const { base } = await workspaceMoneySettings(ctx);
  const months = new Map<string, { inMinor: bigint; outMinor: bigint; inByConfidence: Record<string, bigint> }>();
  const add = (date: string, kind: DocKind, amount: bigint, confidence: string) => {
    const m = date.slice(0, 7);
    const row = months.get(m) ?? { inMinor: 0n, outMinor: 0n, inByConfidence: { high: 0n, medium: 0n, low: 0n } };
    if (kind === "invoice") {
      row.inMinor += amount;
      row.inByConfidence[confidence] += amount;
    } else row.outMinor += amount;
    months.set(m, row);
  };
  const invoices = (await listDocs(ctx, "invoice")).filter((d) => d.outstandingMinor > 0n);
  const bills = (await listDocs(ctx, "bill")).filter((d) => d.outstandingMinor > 0n);
  for (const d of invoices) add(d.expectedDate ?? d.dueDate, "invoice", d.outstandingMinor, d.confidence);
  for (const d of bills) add(d.expectedDate ?? d.dueDate, "bill", d.outstandingMinor, d.confidence);
  return {
    currency: base,
    months: [...months.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([month, r]) => ({
      month,
      expectedIn: dec(r.inMinor, base),
      expectedInMinor: r.inMinor,
      expectedOut: dec(r.outMinor, base),
      net: dec(r.inMinor - r.outMinor, base),
      inByConfidence: { high: dec(r.inByConfidence.high, base), medium: dec(r.inByConfidence.medium, base), low: dec(r.inByConfidence.low, base) },
    })),
    upcomingBills: bills.map((d) => ({ id: d.id, number: d.number, supplier: d.partyName, dueDate: d.dueDate, outstanding: d.outstanding })),
    unpaidBillsTotal: dec(bills.reduce((s, d) => s + d.outstandingMinor, 0n), base),
  };
}

/** Credit notes on a document, net of their pro-rata tax share (same per-event rounding as posting). */
function netCredits(x: { doc: { taxMinor: bigint; totalMinor: bigint }; events: { kind: string; amountMinor: bigint }[] }) {
  return x.events
    .filter((e) => e.kind === "credit_note")
    .reduce((s, e) => s + e.amountMinor - (x.doc.taxMinor === 0n ? 0n : roundDiv(e.amountMinor * x.doc.taxMinor, x.doc.totalMinor)), 0n);
}

/** M20-F10: accrued and collected revenue vs attributed direct costs per client (accrual basis, net of tax). */
export async function clientProfitability(ctx: WorkspaceContext) {
  const { base } = await workspaceMoneySettings(ctx);
  const db = getDb();
  const inv = (await loadDocs(db, ctx, { kind: "invoice" })).filter((x) => x.doc.status === "issued");
  const bills = (await loadDocs(db, ctx, { kind: "bill" })).filter((x) => x.doc.status === "approved" && x.doc.clientId);
  const rows = new Map<string, { name: string; accrued: bigint; collected: bigint; costs: bigint }>();
  const row = (id: string, name: string) => rows.get(id) ?? { name, accrued: 0n, collected: 0n, costs: 0n };
  for (const x of inv) {
    const r = row(x.doc.partyId, x.view.partyName);
    const credits = netCredits(x);
    r.accrued += x.doc.subtotalMinor - credits;
    r.collected += x.events.filter((e) => e.kind === "payment").reduce((s, e) => s + e.amountMinor, 0n);
    rows.set(x.doc.partyId, r);
  }
  const clients = await listParties(ctx, "client");
  for (const x of bills) {
    const c = clients.find((p) => p.id === x.doc.clientId);
    const r = row(x.doc.clientId!, c?.name ?? "-");
    const credits = netCredits(x);
    r.costs += x.doc.subtotalMinor - credits;
    rows.set(x.doc.clientId!, r);
  }
  return {
    currency: base,
    basis: "استحقاق، صافي الضريبة. التكاليف المباشرة = فواتير الموردين المنسوبة للعميل",
    clients: [...rows.entries()].map(([clientId, r]) => ({ clientId, name: r.name, accrued: dec(r.accrued, base), accruedMinor: r.accrued, collected: dec(r.collected, base), costs: dec(r.costs, base), costsMinor: r.costs, profit: dec(r.accrued - r.costs, base) })),
  };
}

/** M21-F09: supplier costs (net of tax, approved bills, by issue date) by supplier and by category. */
export async function vendorSpend(ctx: WorkspaceContext, from: string, to: string) {
  const { base } = await workspaceMoneySettings(ctx);
  const xs = (await loadDocs(getDb(), ctx, { kind: "bill" })).filter((x) => x.doc.status === "approved" && x.doc.issueDate >= from && x.doc.issueDate <= to);
  const cats = await getDb().select({ id: categories.id, nameAr: categories.nameAr }).from(categories).where(eq(categories.tenantId, ctx.tenantId));
  const bySupplier = new Map<string, { name: string; minor: bigint; bills: number }>();
  const byCategory = new Map<string, bigint>();
  for (const x of xs) {
    const credits = netCredits(x);
    const s = bySupplier.get(x.doc.partyId) ?? { name: x.view.partyName, minor: 0n, bills: 0 };
    s.minor += x.doc.subtotalMinor - credits;
    s.bills++;
    bySupplier.set(x.doc.partyId, s);
    for (const [i, l] of x.lines.entries()) byCategory.set(l.categoryId, (byCategory.get(l.categoryId) ?? 0n) + l.netMinor - (i === 0 ? credits : 0n));
  }
  return {
    currency: base,
    from,
    to,
    suppliers: [...bySupplier.entries()].map(([id, s]) => ({ supplierId: id, name: s.name, total: dec(s.minor, base), totalMinor: s.minor, bills: s.bills })).sort((a, b) => Number(b.totalMinor - a.totalMinor)),
    categories: [...byCategory.entries()].map(([id, m]) => ({ categoryId: id, name: cats.find((c) => c.id === id)?.nameAr ?? "-", total: dec(m, base) })),
  };
}

/** Open invoices/bills due in [from, to] (or overdue) for internal reminders (M20-F08, M21-F10). Paid ones never appear. */
export async function bizDueBetween(ctx: WorkspaceContext, from: string, to: string) {
  if (!ctx.permissions.has("transactions:read")) return [];
  const out: { id: string; kind: DocKind; number: string; partyName: string; dueDate: string; outstanding: string; currency: string }[] = [];
  for (const kind of ["invoice", "bill"] as const) {
    for (const d of await listDocs(ctx, kind)) {
      if (d.outstandingMinor <= 0n || d.dueDate < from || d.dueDate > to) continue;
      out.push({ id: d.id, kind, number: d.number, partyName: d.partyName, dueDate: d.dueDate, outstanding: d.outstanding, currency: d.currency });
    }
  }
  return out;
}
