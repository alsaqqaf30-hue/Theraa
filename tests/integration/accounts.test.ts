import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as historyGet } from "@/app/api/v1/workspaces/[workspaceId]/accounts/[accountId]/history/route";
import { POST as reconPost } from "@/app/api/v1/workspaces/[workspaceId]/accounts/[accountId]/reconciliations/route";
import { PATCH as accountPatch } from "@/app/api/v1/workspaces/[workspaceId]/accounts/[accountId]/route";
import { POST as debitPost } from "@/app/api/v1/workspaces/[workspaceId]/accounts/debit-cards/route";
import { POST as accountsPost } from "@/app/api/v1/workspaces/[workspaceId]/accounts/route";
import { POST as pendingPost } from "@/app/api/v1/workspaces/[workspaceId]/transactions/[transactionId]/pending/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, financialAccounts, transactions } from "@/server/db/schema";
import { accountBalances, balanceHistory, createDebitCard, listArchivedAccounts, moveAccount, reconcile, setArchived, setPending } from "@/server/services/accounts";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { createAccount, listAccounts, voidTransaction } from "@/server/services/ledger";
import { createTransfer, editTransaction } from "@/server/services/ledger-ops";
import { analytics } from "@/server/services/reports";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { and, eq, sql } from "drizzle-orm";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let bank: string;
let cash: string;
let wallet: string;

const catId = async (key: string) => (await getDb().select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, ws), eq(categories.systemKey, key))))[0].id;
async function spend(account: string, amount: string, date: string, key = "groceries") {
  const [d] = await saveDrafts(ctx, "manual", [{ kind: "expense", amount, currency: "AED", date, categoryId: await catId(key), financialAccountId: account, description: `acc ${amount}` }], `acc-${randomUUID()}`);
  return (await postDraft(ctx, d.id)).transactionId!;
}
const bal = async (id: string) => (await listAccounts(ctx)).find((a) => a.id === id)?.balanceMinor;
const status = async (id: string) => (await getDb().select({ s: transactions.status }).from(transactions).where(eq(transactions.id, id)))[0].s;

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("acc-owner");
  stranger = await createVerifiedUser("acc-stranger");
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Accounts owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  const r = await callRoute(accountsPost, `/api/v1/workspaces/${ws}/accounts`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { kind: "bank_current", name: "الحساب الجاري", currency: "AED", openingBalance: "5000", openingDate: "2026-01-01", institutionName: "بنك تجريبي", maskedIdentifier: "4321" } });
  expect(r.status).toBe(201);
  bank = (r.body as { data: { id: string } }).data.id;
  cash = (await createAccount(ctx, { kind: "cash_wallet", name: "نقد", currency: "AED" })).id;
  wallet = (await createAccount(ctx, { kind: "digital_wallet", name: "محفظة", currency: "AED" })).id;
});

describe("M05-F01 masked identifiers", () => {
  it("stores the last four digits only and refuses a full number", async () => {
    expect((await listAccounts(ctx)).find((a) => a.id === bank)).toMatchObject({ maskedIdentifier: "4321", institutionName: "بنك تجريبي" });
    const bad = await callRoute(accountsPost, `/api/v1/workspaces/${ws}/accounts`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { kind: "bank_savings", name: "x", currency: "AED", maskedIdentifier: "AE070331234567890123456" } });
    expect(bad.status).toBe(400);
    const patch = await callRoute(accountPatch, `/api/v1/workspaces/${ws}/accounts/${bank}`, { method: "PATCH", cookie: owner.cookie, params: { workspaceId: ws, accountId: bank }, body: { maskedIdentifier: "12345678" } });
    expect(patch.status).toBe(400);
    const [row] = await getDb().select({ m: financialAccounts.maskedIdentifier }).from(financialAccounts).where(eq(financialAccounts.id, bank));
    expect(row.m).toBe("4321");
  });
});

describe("M05-F02/F04 cash and wallets", () => {
  it("an ATM withdrawal and a wallet top-up are transfers, not spending or income", async () => {
    await createTransfer(ctx, { fromAccountId: bank, toAccountId: cash, amount: "300", date: "2026-01-05", eventKey: randomUUID() });
    await createTransfer(ctx, { fromAccountId: bank, toAccountId: wallet, amount: "200", date: "2026-01-05", eventKey: randomUUID() });
    expect(await bal(bank)).toBe(450000n);
    expect(await bal(cash)).toBe(30000n);
    expect(await bal(wallet)).toBe(20000n);
    const a = await analytics(ctx, "2026-01-01", "2026-01-31");
    expect([a.income, a.expense]).toEqual(["0.00", "0.00"]); // the opening balance is not income either (F05)
  });
});

describe("M05-F03 debit cards", () => {
  it("a card purchase moves the linked bank balance once; the card has no balance of its own", async () => {
    const r = await callRoute(debitPost, `/api/v1/workspaces/${ws}/accounts/debit-cards`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { name: "بطاقة الخصم", linkedAccountId: bank, maskedIdentifier: "9876" } });
    expect(r.status).toBe(201);
    const card = (r.body as { data: { id: string } }).data.id;
    const before = await bal(bank);
    await spend(card, "50", "2026-01-06");
    expect(before! - (await bal(bank))!).toBe(5000n);
    expect((await listAccounts(ctx)).find((a) => a.id === card)).toMatchObject({ kind: "debit_card", balanceMinor: null, linkedAccountId: bank });
    await expect(createTransfer(ctx, { fromAccountId: bank, toAccountId: card, amount: "1", date: "2026-01-06", eventKey: randomUUID() })).rejects.toMatchObject({ status: 400 });
    await expect(createDebitCard(ctx, { name: "x", linkedAccountId: cash })).rejects.toMatchObject({ status: 400 });
  });
});

describe("M05-F07 pending and cleared", () => {
  it("a pending debit moves to cleared without a second posting", async () => {
    const t = await spend(bank, "120", "2026-01-10");
    const r = await callRoute(pendingPost, `/api/v1/workspaces/${ws}/transactions/${t}/pending`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, transactionId: t }, body: { pending: true } });
    expect(r.status).toBe(200);
    let b = await accountBalances(ctx, bank);
    expect(b.pending).toBe("-120.00");
    expect(b.cleared).toBe("4450.00");
    expect(b.projected).toBe("4330.00");
    const entries = async () => ((await getDb().execute(sql`select count(*)::int as n from journal_entries where transaction_id = ${t}`)) as unknown as { n: number }[])[0].n;
    const n = await entries();
    await setPending(ctx, t, false);
    b = await accountBalances(ctx, bank);
    expect([b.cleared, b.pending, b.projected]).toEqual(["4330.00", "0.00", "4330.00"]);
    expect(await entries()).toBe(n);
    expect((await analytics(ctx, "2026-01-01", "2026-01-31")).expense).toBe("170.00");
  });
});

describe("M05-F09 balance history", () => {
  it("a later entry does not change an earlier balance; a back-dated one shows on its own date", async () => {
    const h1 = await balanceHistory(ctx, bank, "2026-01-01", "2026-01-31");
    const on5 = h1.items.filter((x) => x.date === "2026-01-05").at(-1)!.balance;
    await spend(bank, "30", "2026-01-20");
    const h2 = await balanceHistory(ctx, bank, "2026-01-01", "2026-01-31");
    expect(h2.items.filter((x) => x.date === "2026-01-05").at(-1)!.balance).toBe(on5);
    expect(h2.closing).toBe("4300.00");
    const r = await callRoute(historyGet, `/api/v1/workspaces/${ws}/accounts/${bank}/history`, { cookie: owner.cookie, params: { workspaceId: ws, accountId: bank }, query: "?from=2026-01-06&to=2026-01-31" });
    expect((r.body as { data: { opening: string } }).data.opening).toBe("4500.00");
    const s = await callRoute(historyGet, `/api/v1/workspaces/${ws}/accounts/${bank}/history`, { cookie: stranger.cookie, params: { workspaceId: ws, accountId: bank }, query: "?from=2026-01-06&to=2026-01-31" });
    expect(s.status).toBe(404);
  });
});

describe("M05-F08 reconciliation", () => {
  it("a matching statement closes with difference zero, records the date and locks the covered entries", async () => {
    const t = await spend(bank, "10", "2026-01-25");
    const r = await callRoute(reconPost, `/api/v1/workspaces/${ws}/accounts/${bank}/reconciliations`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, accountId: bank }, body: { statementDate: "2026-01-31", statementBalance: "4290" } });
    expect(r.status).toBe(201);
    const rec = (r.body as { data: { status: string; difference: string; reconciledAt: string | null } }).data;
    expect(rec).toMatchObject({ status: "closed", difference: "0.00" });
    expect(rec.reconciledAt).not.toBeNull();
    expect(await status(t)).toBe("reconciled");
    await expect(voidTransaction(ctx, t, "x")).rejects.toMatchObject({ status: 409 });
    await expect(editTransaction(ctx, t, { version: 1, amount: "11", date: "2026-01-25", financialAccountId: bank, categoryId: await catId("groceries"), reason: "x" })).rejects.toMatchObject({ status: 409 });
    expect((await analytics(ctx, "2026-01-01", "2026-01-31")).expense).toBe("210.00"); // reconciled still counts
  });

  it("a difference stays open, and can be resolved with a labelled adjustment", async () => {
    await spend(bank, "40", "2026-02-03");
    const open = await reconcile(ctx, bank, { statementDate: "2026-02-28", statementBalance: "4245" });
    expect(open).toMatchObject({ status: "open", difference: "-5.00", recorded: "4250.00" });
    const fixed = await reconcile(ctx, bank, { statementDate: "2026-02-28", statementBalance: "4245", adjust: true });
    expect(fixed).toMatchObject({ status: "closed", difference: "0.00", recorded: "4245.00" });
    expect(fixed.adjustmentTransactionId).not.toBeNull();
    expect(await bal(bank)).toBe(424500n);
  });
});

describe("M05-F10/F11 archive and order", () => {
  it("archiving hides the account from pickers but keeps its history; order changes leave balances alone", async () => {
    const before = (await listAccounts(ctx)).map((a) => [a.id, a.balanceMinor]);
    const ids = await moveAccount(ctx, wallet, "up");
    expect(ids.indexOf(wallet)).toBeLessThan(ids.indexOf(cash));
    const after = await listAccounts(ctx);
    expect(after.map((a) => a.id).indexOf(wallet)).toBeLessThan(after.map((a) => a.id).indexOf(cash));
    expect(new Map(after.map((a) => [a.id, a.balanceMinor]))).toEqual(new Map(before as [string, bigint | null][]));
    await setArchived(ctx, cash, true);
    expect((await listAccounts(ctx)).some((a) => a.id === cash)).toBe(false);
    expect((await listArchivedAccounts(ctx)).map((a) => a.id)).toContain(cash);
    await expect(spend(cash, "1", "2026-02-10")).rejects.toMatchObject({ status: 400 });
    const h = await balanceHistory(ctx, cash, "2026-01-01", "2026-12-31");
    expect(h.closing).toBe("300.00");
    expect(await analytics(ctx, "2026-01-01", "2026-01-31")).toMatchObject({ expense: "210.00" });
    await setArchived(ctx, cash, false);
    expect((await listAccounts(ctx)).some((a) => a.id === cash)).toBe(true);
  });
});
