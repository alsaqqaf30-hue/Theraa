import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUT as costClassPut } from "@/app/api/v1/workspaces/[workspaceId]/business/cost-classes/route";
import { PUT as settingsPut } from "@/app/api/v1/workspaces/[workspaceId]/business/finance-settings/route";
import { POST as ownerPost } from "@/app/api/v1/workspaces/[workspaceId]/business/owner/route";
import { GET as statementsGet } from "@/app/api/v1/workspaces/[workspaceId]/business/statements/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories } from "@/server/db/schema";
import { createDoc, createParty, issueInvoice, recordPayment } from "@/server/services/business";
import {
  assignDimensions, balanceSheet, createDimension, depreciationSchedule, listFixedAssets, listReimbursements, ownerContribution, ownerWithdrawal,
  profitAndLoss, recordReimbursable, registerFixedAsset, runDepreciation, setFinanceSettings, settleReimbursement,
} from "@/server/services/bizfinance";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { createAccount, listAccounts } from "@/server/services/ledger";
import { acceptInvitation, createInvitation } from "@/server/services/members";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let accountant: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let actx: WorkspaceContext;
let bank: string;
let sales: string;
let materials: string;
let office: string;

const cat = async (nameAr: string, nameEn: string, kind: "income" | "expense") =>
  (await getDb().insert(categories).values({ tenantId: ws, nameAr, nameEn, kind }).returning({ id: categories.id }))[0].id;
async function post(c: WorkspaceContext, kind: "income" | "expense", categoryId: string, amount: string, date: string) {
  const [d] = await saveDrafts(c, "manual", [{ kind, amount, currency: "AED", date, categoryId, financialAccountId: bank, description: `bf ${kind} ${amount}` }], `bf-${randomUUID()}`);
  return (await postDraft(c, d.id)).transactionId!;
}
const bankBalance = async () => (await listAccounts(ctx)).find((a) => a.id === bank)!.balanceMinor;
const stmt = (u: TestUser, q: string) => callRoute(statementsGet, `/api/v1/workspaces/${ws}/business/statements`, { cookie: u.cookie, params: { workspaceId: ws }, query: q });

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("bf-owner");
  accountant = await createVerifiedUser("bf-accountant");
  stranger = await createVerifiedUser("bf-stranger");
  ws = (await createBusinessWorkspace({ userId: owner.id, displayName: "Owner" }, { legalName: "Synthetic Finance LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  const { token } = await createInvitation(ctx, { email: accountant.email, role: "accountant" });
  await acceptInvitation({ id: accountant.id, email: accountant.email, emailVerified: true }, token);
  actx = (await resolveWorkspaceAccess(accountant.id, ws))!;
  bank = (await createAccount(ctx, { name: "بنك المالية", kind: "bank_current", currency: "AED", openingBalance: "10000", openingDate: "2024-12-31" })).id;
  sales = await cat("مبيعات خدمات", "BF services", "income");
  materials = await cat("مواد مباشرة", "BF materials", "expense");
  office = await cat("مصاريف مكتب", "BF office", "expense");
});

describe("M03-F11/F12 owner money", () => {
  it("owner deposit 1000 raises cash and equity by 1000 with no revenue; as a loan it is a liability", async () => {
    const before = await bankBalance();
    const r = await callRoute(ownerPost, `/api/v1/workspaces/${ws}/business/owner`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { action: "contribution", accountId: bank, amount: "1000", date: "2026-02-10", as: "equity" } });
    expect(r.status).toBe(201);
    expect((await bankBalance())! - before!).toBe(100000n);
    const bs = await balanceSheet(ctx, "2026-02-28");
    expect(bs.equity.rows.find((x) => x.code === "3200")?.amount).toBe("1000.00");
    expect(bs.balanced).toBe(true);
    expect((await profitAndLoss(ctx, { from: "2026-02-01", to: "2026-02-28" })).revenue.total).toBe("0.00");
    await ownerContribution(ctx, { accountId: bank, amount: "500", date: "2026-02-11", as: "loan" });
    expect((await balanceSheet(ctx, "2026-02-28")).liabilities.rows.find((x) => x.code === "2300")?.amount).toBe("500.00");
  });

  it("owner draw 200 lowers cash and equity without changing operating profit; dividends when configured", async () => {
    const pl = (await profitAndLoss(ctx, { from: "2026-02-01", to: "2026-02-28" })).operatingProfit;
    await ownerWithdrawal(ctx, { accountId: bank, amount: "200", date: "2026-02-12" });
    expect((await profitAndLoss(ctx, { from: "2026-02-01", to: "2026-02-28" })).operatingProfit).toBe(pl);
    expect((await balanceSheet(ctx, "2026-02-28")).equity.rows.find((x) => x.code === "3300")?.amount).toBe("-200.00");
    await setFinanceSettings(ctx, { ownerDrawAs: "dividends" });
    expect((await ownerWithdrawal(ctx, { accountId: bank, amount: "50", date: "2026-02-13" })).as).toBe("dividends");
    expect((await balanceSheet(ctx, "2026-02-28")).equity.rows.find((x) => x.code === "3400")?.amount).toBe("-50.00");
    await setFinanceSettings(ctx, { ownerDrawAs: "drawings" });
  });

  it("is refused in a personal workspace", async () => {
    const pws = (await createPersonalWorkspace({ userId: stranger.id, displayName: "P" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
    const pctx = (await resolveWorkspaceAccess(stranger.id, pws))!;
    const acc = (await createAccount(pctx, { name: "ب", kind: "bank_current", currency: "AED" })).id;
    await expect(ownerContribution(pctx, { accountId: acc, amount: "10", date: "2026-02-10", as: "equity" })).rejects.toMatchObject({ status: 409 });
  });
});

describe("M03-F07/F08/F09/F18 P&L with direct costs, projects and cost centres", () => {
  it("revenue 1000, direct 400, overhead 100 → gross 600, operating 500; reconciles to the journal", async () => {
    const r = await callRoute(costClassPut, `/api/v1/workspaces/${ws}/business/cost-classes`, { method: "PUT", cookie: owner.cookie, params: { workspaceId: ws }, body: { categoryId: materials, costClass: "direct" } });
    expect(r.status).toBe(200);
    const pA = await createDimension(ctx, { kind: "project", name: "مشروع أ" });
    const pB = await createDimension(ctx, { kind: "project", name: "مشروع ب" });
    const ops = await createDimension(ctx, { kind: "cost_center", name: "العمليات" });
    const admin = await createDimension(ctx, { kind: "cost_center", name: "الإدارة" });
    await expect(createDimension(ctx, { kind: "project", name: "مشروع أ" })).rejects.toMatchObject({ status: 409 });
    const i1 = await post(ctx, "income", sales, "600", "2026-03-05");
    const i2 = await post(ctx, "income", sales, "400", "2026-03-06");
    const d1 = await post(ctx, "expense", materials, "250", "2026-03-07");
    const d2 = await post(ctx, "expense", materials, "150", "2026-03-08");
    const o1 = await post(ctx, "expense", office, "100", "2026-03-09");
    await assignDimensions(ctx, i1, { projectId: pA.id, costCenterId: ops.id });
    await assignDimensions(ctx, d1, { projectId: pA.id, costCenterId: ops.id });
    await assignDimensions(ctx, i2, { projectId: pB.id, costCenterId: ops.id });
    await assignDimensions(ctx, d2, { projectId: pB.id, costCenterId: ops.id });
    await assignDimensions(ctx, o1, { costCenterId: admin.id });
    await expect(assignDimensions(ctx, o1, { projectId: ops.id })).rejects.toMatchObject({ status: 400 });

    const pl = await profitAndLoss(ctx, { from: "2026-03-01", to: "2026-03-31", by: "project" });
    expect(pl).toMatchObject({ basis: "accrual", grossProfit: "600.00", operatingProfit: "500.00", netProfit: "500.00", reconciles: true });
    expect(pl.revenue.total).toBe("1000.00");
    expect(pl.costOfSales.total).toBe("400.00");
    expect(pl.overhead.total).toBe("100.00");
    const a = pl.byDimension!.find((x) => x.id === pA.id)!;
    const b = pl.byDimension!.find((x) => x.id === pB.id)!;
    expect([a.revenue, a.costOfSales, a.grossProfit]).toEqual(["600.00", "250.00", "350.00"]);
    expect([b.revenue, b.costOfSales, b.grossProfit]).toEqual(["400.00", "150.00", "250.00"]);
    expect(pl.byDimension!.find((x) => x.id === null)!.overhead).toBe("100.00");

    const cc = await profitAndLoss(ctx, { from: "2026-03-01", to: "2026-03-31", by: "cost_center" });
    const sum = cc.byDimension!.reduce((s, x) => s + Number(x.operatingProfit), 0);
    expect(sum).toBe(500);
    expect(cc.byDimension!.find((x) => x.id === admin.id)!.operatingProfit).toBe("-100.00");
  });
});

describe("M03-F13 reimbursement", () => {
  it("reimbursing a 300 cost clears the payable without a second expense", async () => {
    const id = await recordReimbursable(ctx, { payee: "موظف تجريبي", categoryId: office, amount: "300", date: "2026-05-04" });
    expect((await balanceSheet(ctx, "2026-05-31")).liabilities.rows.find((x) => x.code === "2400")?.amount).toBe("300.00");
    const before = await bankBalance();
    const r = await settleReimbursement(ctx, id, { accountId: bank, date: "2026-05-10" });
    expect(r.open).toBe(false);
    expect((await bankBalance())! - before!).toBe(-30000n);
    expect((await balanceSheet(ctx, "2026-05-31")).liabilities.rows.find((x) => x.code === "2400")).toBeUndefined();
    expect((await profitAndLoss(ctx, { from: "2026-05-01", to: "2026-05-31" })).overhead.total).toBe("300.00");
    expect((await profitAndLoss(ctx, { from: "2026-05-01", to: "2026-05-31", basis: "cash" })).overhead.total).toBe("300.00");
    await expect(settleReimbursement(ctx, id, { accountId: bank, date: "2026-05-11" })).rejects.toMatchObject({ status: 409 });
    expect((await listReimbursements(ctx)).filter((x) => x.open)).toHaveLength(0);
  });
});

describe("M03-F10 cash vs accrual", () => {
  it("an unpaid issued invoice counts on accrual but not on cash; a receipt counts on cash", async () => {
    const client = (await createParty(ctx, { kind: "client", name: "عميل المالية" })).id;
    const inv = await createDoc(ctx, { kind: "invoice", partyId: client, number: "BF-1", issueDate: "2026-07-03", dueDate: "2026-08-03", currency: "AED", lines: [{ description: "خدمة", quantity: "1", unitPrice: "500", categoryId: sales }] });
    await issueInvoice(ctx, inv.id);
    const q = { from: "2026-07-01", to: "2026-07-31" };
    expect((await profitAndLoss(ctx, q)).revenue.total).toBe("500.00");
    expect((await profitAndLoss(ctx, { ...q, basis: "cash" })).revenue.total).toBe("0.00");
    await recordPayment(ctx, { kind: "invoice", accountId: bank, date: "2026-07-20", allocations: [{ docId: inv.id, amount: "200" }] });
    expect((await profitAndLoss(ctx, { ...q, basis: "cash" })).revenue.total).toBe("200.00");
    expect((await profitAndLoss(ctx, q)).revenue.total).toBe("500.00");
    const r = await stmt(owner, "?report=pnl&from=2026-07-01&to=2026-07-31&basis=cash");
    expect(r.status).toBe(200);
    expect(r.body.data.label).toContain("نقدي");
  });
});

describe("M03-F15 fixed assets", () => {
  it("a 1200 asset over 12 months posts 100 a month, once; the purchase is not an expense", async () => {
    expect(depreciationSchedule(120000n, 0n, 12).every((x) => x === 10000n)).toBe(true);
    expect(depreciationSchedule(100000n, 0n, 3)).toEqual([33333n, 33333n, 33334n]);
    const id = await registerFixedAsset(ctx, { name: "حاسوب", cost: "1200", lifeMonths: 12, acquiredOn: "2025-01-10", paidFromAccountId: bank });
    expect((await profitAndLoss(ctx, { from: "2025-01-01", to: "2025-01-31", basis: "cash" })).overhead.total).toBe("0.00");
    expect((await runDepreciation(ctx, "2025-03")).posted).toBe(3);
    expect((await runDepreciation(ctx, "2025-03")).posted).toBe(0);
    const pl = await profitAndLoss(ctx, { from: "2025-02-01", to: "2025-02-28" });
    expect(pl.overhead.total).toBe("100.00");
    expect(pl.overhead.rows[0].nameEn).toBe("Depreciation");
    expect((await profitAndLoss(ctx, { from: "2025-02-01", to: "2025-02-28", basis: "cash" })).overhead.total).toBe("0.00");
    const a = (await listFixedAssets(ctx)).find((x) => x.id === id)!;
    expect(a).toMatchObject({ cost: "1200.00", monthly: "100.00", accumulated: "300.00", netBookValue: "900.00", monthsDone: 3 });
    const bs = await balanceSheet(ctx, "2025-03-31");
    expect(bs.assets.rows.find((x) => x.code === "1590")?.amount).toBe("-300.00");
    expect(bs.balanced).toBe(true);
  });
});

describe("M03-F16 period lock", () => {
  it("an ordinary member cannot post into a locked period; the owner can; only periods:manage can lock", async () => {
    await expect(setFinanceSettings(actx, { lockedThrough: "2026-02-28" })).rejects.toMatchObject({ status: 403 });
    const put = await callRoute(settingsPut, `/api/v1/workspaces/${ws}/business/finance-settings`, { method: "PUT", cookie: owner.cookie, params: { workspaceId: ws }, body: { lockedThrough: "2026-02-28" } });
    expect(put.status).toBe(200);
    expect(put.body.data.lockedThrough).toBe("2026-02-28");
    await expect(post(actx, "expense", office, "10", "2026-02-15")).rejects.toMatchObject({ status: 409 });
    await expect(post(actx, "expense", office, "10", "2026-02-28")).rejects.toMatchObject({ status: 409 });
    expect(await post(actx, "expense", office, "10", "2026-03-01")).toBeTruthy();
    expect(await post(ctx, "expense", office, "10", "2026-02-15")).toBeTruthy();
    await setFinanceSettings(ctx, { lockedThrough: null });
    expect(await post(actx, "expense", office, "10", "2026-02-15")).toBeTruthy();
  });
});

describe("M03-F17 balance sheet and API", () => {
  it("balances against the posted journal; validates input; strangers are kept out", async () => {
    const r = await stmt(owner, "?report=balance-sheet&asOf=2026-12-31");
    expect(r.status).toBe(200);
    expect(r.body.data.balanced).toBe(true);
    expect((await stmt(owner, "?report=balance-sheet")).status).toBe(400);
    expect((await stmt(owner, "?report=pnl&from=2026-05-02&to=2026-05-01")).status).toBe(400);
    expect((await stmt(owner, "?report=vat&from=2026-01-01&to=2026-12-31")).status).toBe(200);
    expect((await stmt(stranger, "?report=pnl&from=2026-01-01&to=2026-12-31")).status).toBeGreaterThanOrEqual(403);
  });
});
