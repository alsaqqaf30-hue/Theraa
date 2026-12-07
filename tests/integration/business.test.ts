import { and, eq, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as docGet, POST as docPost } from "@/app/api/v1/workspaces/[workspaceId]/business/docs/[docId]/route";
import { GET as docsGet, POST as docsPost } from "@/app/api/v1/workspaces/[workspaceId]/business/docs/route";
import { POST as partiesPost } from "@/app/api/v1/workspaces/[workspaceId]/business/parties/route";
import { POST as payPost } from "@/app/api/v1/workspaces/[workspaceId]/business/payments/route";
import { GET as reportGet } from "@/app/api/v1/workspaces/[workspaceId]/business/reports/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, journalEntryLines, ledgerAccounts, notificationLog, notificationPrefs } from "@/server/db/schema";
import {
  aging,
  agingBucket,
  approveBill,
  bizCashForecast,
  bizDueBetween,
  clientProfitability,
  createDoc,
  createParty,
  creditNote,
  getDoc,
  issueInvoice,
  recordPayment,
  setBusinessSettings,
  setForecast,
  submitBill,
  vendorSpend,
  writeOffInvoice,
} from "@/server/services/business";
import { createAccount, listAccounts, periodSummary, voidTransaction } from "@/server/services/ledger";
import { acceptInvitation, createInvitation } from "@/server/services/members";
import { runNotifications, saveNotificationPrefs } from "@/server/services/notifications";
import { createBusinessWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let accountant: TestUser;
let stranger: TestUser;
let ws: string;
let otherWs: string;
let ctx: WorkspaceContext;
let actx: WorkspaceContext;
let today: string;
let bank: string;
let incomeCat: string;
let expenseCat: string;
let client: string;
let client2: string;
let supplier: string;
let n = 0;

const num = (p: string) => `${p}-${++n}`;
const balance = async (id: string) => (await listAccounts(ctx)).find((a) => a.id === id)!.balanceMinor!;
/** Debit-positive balance of a control account (AR/AP/VAT) from the journal. */
async function control(key: string) {
  const [la] = await getDb().select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ws), eq(ledgerAccounts.systemKey, key)));
  if (!la) return 0n;
  const [r] = await getDb()
    .select({ s: sql<string>`coalesce(sum(case when ${journalEntryLines.direction} = 'debit' then ${journalEntryLines.functionalAmountMinor} else -${journalEntryLines.functionalAmountMinor} end), 0)` })
    .from(journalEntryLines)
    .where(and(eq(journalEntryLines.tenantId, ws), eq(journalEntryLines.ledgerAccountId, la.id)));
  return BigInt(r.s);
}
const invoice = (amount: string, opts: { issueDate?: string; dueDate?: string; tax?: string; party?: string } = {}) =>
  createDoc(ctx, {
    kind: "invoice", partyId: opts.party ?? client, number: num("INV"), issueDate: opts.issueDate ?? today, dueDate: opts.dueDate ?? addDays(today, 30), currency: "AED",
    lines: [{ description: "خدمة تجريبية", quantity: "1", unitPrice: amount, taxRate: opts.tax ?? null, categoryId: incomeCat }],
  });
const bill = (amount: string, opts: { dueDate?: string; clientId?: string; c?: WorkspaceContext } = {}) =>
  createDoc(opts.c ?? ctx, {
    kind: "bill", partyId: supplier, number: num("SUP"), issueDate: today, dueDate: opts.dueDate ?? addDays(today, 15), currency: "AED", clientId: opts.clientId ?? null,
    lines: [{ description: "مواد", quantity: "1", unitPrice: amount, categoryId: expenseCat }],
  });

afterAll(async () => {
  await getDb().delete(notificationLog).where(eq(notificationLog.userId, owner.id));
  await getDb().delete(notificationPrefs).where(eq(notificationPrefs.userId, owner.id));
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("biz-owner");
  accountant = await createVerifiedUser("biz-accountant");
  stranger = await createVerifiedUser("biz-stranger");
  const input = { legalName: "Synthetic Trading LLC", baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" };
  ws = (await createBusinessWorkspace({ userId: owner.id, displayName: "Owner" }, input)).id;
  otherWs = (await createBusinessWorkspace({ userId: stranger.id, displayName: "S" }, { ...input, legalName: "Other Synthetic LLC" })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  const { token } = await createInvitation(ctx, { email: accountant.email, role: "accountant" });
  await acceptInvitation({ id: accountant.id, email: accountant.email, emailVerified: true }, token);
  actx = (await resolveWorkspaceAccess(accountant.id, ws))!;
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { name: "بنك الشركة", kind: "bank_current", currency: "AED", openingBalance: "10000" })).id;
  const cats = await getDb().select({ id: categories.id, kind: categories.kind }).from(categories).where(eq(categories.tenantId, ws));
  incomeCat = cats.find((c) => c.kind === "income")!.id;
  expenseCat = cats.find((c) => c.kind === "expense")!.id;
  const p = await callRoute(partiesPost, `/api/v1/workspaces/${ws}/business/parties`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { kind: "client", name: "عميل تجريبي", email: "client@example.test", paymentTermsDays: 30 } });
  expect(p.status).toBe(201);
  client = p.body.data.id;
  client2 = (await createParty(ctx, { kind: "client", name: "عميل ثاني" })).id;
  supplier = (await createParty(ctx, { kind: "supplier", name: "مورد تجريبي", paymentTermsDays: 15 })).id;
});

describe("M20-F01/F02 clients and invoices", () => {
  it("a client in one workspace is invisible to another", async () => {
    const inv = await invoice("100");
    const other = (await resolveWorkspaceAccess(stranger.id, otherWs))!;
    await expect(getDoc(other, inv.id)).rejects.toMatchObject({ status: 404 });
    const res = await callRoute(docGet, `/api/v1/workspaces/${ws}/business/docs/${inv.id}`, { cookie: stranger.cookie, params: { workspaceId: ws, docId: inv.id } });
    expect([403, 404]).toContain(res.status);
    await expect(createDoc(other, { kind: "invoice", partyId: client, number: "X-1", issueDate: today, currency: "AED", lines: [{ description: "x", quantity: "1", unitPrice: "1", categoryId: incomeCat }] })).rejects.toMatchObject({ status: 400 });
  });

  it("an invoice number is unique in the workspace (409)", async () => {
    const body = { kind: "invoice", partyId: client, number: "INV-UNIQUE", issueDate: today, currency: "AED", lines: [{ description: "x", quantity: "2", unitPrice: "50", categoryId: incomeCat }] };
    const a = await callRoute(docsPost, `/api/v1/workspaces/${ws}/business/docs`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body });
    expect(a.status).toBe(201);
    expect(a.body.data).toMatchObject({ total: "100.00", status: "draft", dueDate: addDays(today, 30) });
    const b = await callRoute(docsPost, `/api/v1/workspaces/${ws}/business/docs`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body });
    expect(b.status).toBe(409);
  });
});

describe("M20-F04/F05/F06 accrual, receipts, credit notes", () => {
  it("issuing an unpaid 1000 invoice adds 1000 to receivables and income; cash unchanged", async () => {
    const before = { ar: await control("accounts_receivable"), bank: await balance(bank), inc: (await periodSummary(ctx, today, today)).incomeMinor };
    const inv = await invoice("1000");
    expect(await control("accounts_receivable")).toBe(before.ar);
    const r = await callRoute(docPost, `/api/v1/workspaces/${ws}/business/docs/${inv.id}`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, docId: inv.id }, body: { action: "issue" } });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ state: "open", outstanding: "1000.00" });
    expect((await control("accounts_receivable")) - before.ar).toBe(100_000n);
    expect((await periodSummary(ctx, today, today)).incomeMinor - before.inc).toBe(100_000n);
    expect(await balance(bank)).toBe(before.bank);
    // A 400 receipt leaves 600; a 100 credit note on the rest leaves 500 (the credit reduces 1000 to 900 billed).
    const pay = await callRoute(payPost, `/api/v1/workspaces/${ws}/business/payments`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { kind: "invoice", accountId: bank, date: today, allocations: [{ docId: inv.id, amount: "400" }] } });
    expect(pay.status).toBe(201);
    expect(pay.body.data[0]).toMatchObject({ outstanding: "600.00", state: "partially_paid" });
    expect((await balance(bank)) - before.bank).toBe(40_000n);
    const cn = await creditNote(ctx, inv.id, { amount: "100", date: today });
    expect(cn).toMatchObject({ credited: "100.00", outstanding: "500.00" });
    expect((await periodSummary(ctx, today, today)).incomeMinor - before.inc).toBe(90_000n);
    expect((await control("accounts_receivable")) - before.ar).toBe(50_000n);
    // Over-receipt is refused.
    await expect(recordPayment(ctx, { kind: "invoice", accountId: bank, date: today, allocations: [{ docId: inv.id, amount: "501" }] })).rejects.toMatchObject({ status: 400 });
  });

  it("one receipt can settle two invoices; voiding the receipt reopens both", async () => {
    const a = await issueInvoice(ctx, (await invoice("200")).id);
    const b = await issueInvoice(ctx, (await invoice("300", { party: client2 })).id);
    const [pa, pb] = await recordPayment(ctx, { kind: "invoice", accountId: bank, date: today, allocations: [{ docId: a.id, amount: "200" }, { docId: b.id, amount: "300" }] });
    expect([pa.state, pb.state]).toEqual(["paid", "paid"]);
    const [ev] = await getDb().execute<{ transaction_id: string }>(sql`select transaction_id from biz_doc_events where doc_id = ${a.id} and kind = 'payment'`);
    await voidTransaction(ctx, ev.transaction_id, "اختبار");
    expect((await getDoc(ctx, a.id)).outstanding).toBe("200.00");
    expect((await getDoc(ctx, b.id)).outstanding).toBe("300.00");
  });

  it("VAT: 1000 + 5% posts 1050 receivable and 50 VAT payable, income stays 1000", async () => {
    const vat = await control("vat_payable");
    const inc = (await periodSummary(ctx, today, today)).incomeMinor;
    const inv = await issueInvoice(ctx, (await invoice("1000", { tax: "5" })).id);
    expect(inv).toMatchObject({ tax: "50.00", total: "1050.00" });
    expect((await control("vat_payable")) - vat).toBe(-5_000n);
    expect((await periodSummary(ctx, today, today)).incomeMinor - inc).toBe(100_000n);
  });

  it("write-off needs a reason, books bad debt, not cash", async () => {
    const inv = await issueInvoice(ctx, (await invoice("250")).id);
    const b = await balance(bank);
    const w = await writeOffInvoice(ctx, inv.id, { date: today, reason: "العميل أغلق نشاطه" });
    expect(w).toMatchObject({ writtenOff: "250.00", outstanding: "0.00", state: "paid" });
    expect(await balance(bank)).toBe(b);
    const s = await callRoute(docPost, `/api/v1/workspaces/${ws}/business/docs/${inv.id}`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, docId: inv.id }, body: { action: "write_off", date: today, reason: "" } });
    expect(s.status).toBe(400);
  });
});

describe("M20-F07 / M21-F06 aging", () => {
  it("buckets by days overdue", () => {
    expect([0, 1, 30, 31, 45, 60, 61, 65, 90, 91].map(agingBucket)).toEqual(["current", "d1_30", "d1_30", "d31_60", "d31_60", "d31_60", "d61_90", "d61_90", "d61_90", "d90_plus"]);
  });
  it("an invoice 45 days overdue is in 31-60 and one 65 days overdue is in 61-90", async () => {
    const a = await issueInvoice(ctx, (await invoice("111", { issueDate: addDays(today, -80), dueDate: addDays(today, -45) })).id);
    const b = await issueInvoice(ctx, (await invoice("222", { issueDate: addDays(today, -100), dueDate: addDays(today, -65) })).id);
    expect(a).toMatchObject({ state: "overdue", daysOverdue: 45 });
    const r = await aging(ctx, "invoice");
    expect(r.documents.find((d) => d.id === a.id)?.bucket).toBe("d31_60");
    expect(r.documents.find((d) => d.id === b.id)?.bucket).toBe("d61_90");
    const api = await callRoute(reportGet, `/api/v1/workspaces/${ws}/business/reports?report=aging_receivables`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(api.status).toBe(200);
    expect(Number(api.body.data.total.d61_90)).toBeGreaterThanOrEqual(222);
  });
});

describe("M21 payables", () => {
  it("an approved 1000 bill is an expense and a payable; cash unchanged until paid; 300 paid leaves 700", async () => {
    const before = { ap: await control("accounts_payable"), bank: await balance(bank), exp: (await periodSummary(ctx, today, today)).expenseMinor };
    const b = await approveBill(ctx, (await bill("1000")).id);
    expect(b).toMatchObject({ status: "approved", outstanding: "1000.00" });
    expect((await control("accounts_payable")) - before.ap).toBe(-100_000n);
    expect((await periodSummary(ctx, today, today)).expenseMinor - before.exp).toBe(100_000n);
    expect(await balance(bank)).toBe(before.bank);
    const [p] = await recordPayment(ctx, { kind: "bill", accountId: bank, date: today, allocations: [{ docId: b.id, amount: "300" }] });
    expect(p.outstanding).toBe("700.00");
    expect(before.bank - (await balance(bank))).toBe(30_000n);
    // A supplier credit of 100 reduces the liability, not cash.
    const bankNow = await balance(bank);
    const c = await creditNote(ctx, b.id, { amount: "100", date: today });
    expect(c.outstanding).toBe("600.00");
    expect(await balance(bank)).toBe(bankNow);
    expect((await control("accounts_payable")) - before.ap).toBe(-60_000n);
  });

  it("a duplicate supplier reference is held unless confirmed", async () => {
    const first = await bill("50");
    const again = { kind: "bill", partyId: supplier, number: first.number, issueDate: today, currency: "AED", lines: [{ description: "x", quantity: "1", unitPrice: "50", categoryId: expenseCat }] };
    const r = await callRoute(docsPost, `/api/v1/workspaces/${ws}/business/docs`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: again });
    expect(r.status).toBe(409);
    const ok = await callRoute(docsPost, `/api/v1/workspaces/${ws}/business/docs`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { ...again, allowDuplicate: true } });
    expect(ok.status).toBe(201);
  });

  it("M21-F07 with approval on, the creator cannot approve their own bill; another member can", async () => {
    await setBusinessSettings(ctx, { billApprovalRequired: true });
    try {
      const b = await bill("400", { c: actx });
      await expect(approveBill(ctx, b.id)).rejects.toMatchObject({ status: 409 }); // not submitted yet
      await submitBill(actx, b.id);
      await expect(approveBill(actx, b.id)).rejects.toMatchObject({ status: 400 });
      const ok = await approveBill(ctx, b.id);
      expect(ok.status).toBe("approved");
    } finally {
      await setBusinessSettings(ctx, { billApprovalRequired: false });
    }
  });
});

describe("M20-F08/F09/F10, M21-F08/F09/F10", () => {
  it("a paid invoice drops out of reminders; an open one is reminded once, internally", async () => {
    const open = await issueInvoice(ctx, (await invoice("70", { dueDate: addDays(today, 1) })).id);
    const paid = await issueInvoice(ctx, (await invoice("80", { dueDate: addDays(today, 1) })).id);
    await recordPayment(ctx, { kind: "invoice", accountId: bank, date: today, allocations: [{ docId: paid.id, amount: "80" }] });
    const due = await bizDueBetween(ctx, today, addDays(today, 3));
    expect(due.map((d) => d.id)).toContain(open.id);
    expect(due.map((d) => d.id)).not.toContain(paid.id);
    await saveNotificationPrefs(owner.id, { tenantId: ws, budgetAlerts: false, summaryFrequency: "off", channel: "push", billReminders: true, billDaysBefore: 3 });
    await runNotifications();
    await runNotifications();
    const logs = await getDb().select().from(notificationLog).where(and(eq(notificationLog.userId, owner.id), like(notificationLog.dedupeKey, "biz:%")));
    expect(logs.filter((l) => l.dedupeKey.includes(open.id))).toHaveLength(1);
    expect(logs.filter((l) => l.dedupeKey.includes(paid.id))).toHaveLength(0);
  });

  it("changing an expected date only changes the forecast, never posts", async () => {
    const inv = await issueInvoice(ctx, (await invoice("500", { dueDate: addDays(today, 10) })).id);
    const ar = await control("accounts_receivable");
    const later = addDays(today, 70);
    await setForecast(ctx, inv.id, { expectedDate: later, confidence: "low" });
    expect(await control("accounts_receivable")).toBe(ar);
    const f = await bizCashForecast(ctx);
    const month = f.months.find((m) => m.month === later.slice(0, 7));
    expect(month).toBeTruthy();
    expect(Number(month!.inByConfidence.low)).toBeGreaterThanOrEqual(500);
  });

  it("client profitability reconciles: revenue net of credits minus attributed bills", async () => {
    const c = (await createParty(ctx, { kind: "client", name: "عميل الربحية" })).id;
    const inv = await issueInvoice(ctx, (await invoice("2000", { party: c })).id);
    await creditNote(ctx, inv.id, { amount: "200", date: today });
    await approveBill(ctx, (await bill("700", { clientId: c })).id);
    const r = await clientProfitability(ctx);
    expect(r.clients.find((x) => x.clientId === c)).toMatchObject({ accrued: "1800.00", costs: "700.00", profit: "1100.00", collected: "0.00" });
    const v = await vendorSpend(ctx, today, today);
    expect(v.suppliers.find((s) => s.supplierId === supplier)!.bills).toBeGreaterThan(0);
  });

  it("lists are filtered by kind", async () => {
    const r = await callRoute(docsGet, `/api/v1/workspaces/${ws}/business/docs?kind=bill`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(r.status).toBe(200);
    expect(r.body.data.every((d: { kind: string }) => d.kind === "bill")).toBe(true);
  });
});
