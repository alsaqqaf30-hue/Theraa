import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as assetPost } from "@/app/api/v1/workspaces/[workspaceId]/assets/[assetId]/route";
import { GET as netWorthGet } from "@/app/api/v1/workspaces/[workspaceId]/assets/net-worth/route";
import { GET as assetsGet, POST as assetsPost } from "@/app/api/v1/workspaces/[workspaceId]/assets/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { sql } from "drizzle-orm";
import { addValuation, createAsset, getAsset, netWorth, recordTrade } from "@/server/services/assets";
import { createAccount, listAccounts, periodSummary, voidTransaction } from "@/server/services/ledger";
import { createLoan } from "@/server/services/loans";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let stranger: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let sctx: WorkspaceContext;
let today: string;
let bank: string;
let broker: string;

const balance = async (id: string) => (await listAccounts(ctx)).find((a) => a.id === id)!.balanceMinor!;
const summary = () => periodSummary(ctx, addDays(today, -400), today);

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  owner = await createVerifiedUser("assets-owner");
  stranger = await createVerifiedUser("assets-stranger");
  const settings = { baseCurrency: "AED" as const, timezone: "Asia/Dubai", fiscalYearStartMonth: 1 };
  ws = (await createPersonalWorkspace({ userId: owner.id, displayName: "Assets owner" }, settings)).id;
  const sws = (await createPersonalWorkspace({ userId: stranger.id, displayName: "S" }, settings)).id;
  ctx = (await resolveWorkspaceAccess(owner.id, ws))!;
  sctx = (await resolveWorkspaceAccess(stranger.id, sws))!;
  today = todayIn("Asia/Dubai");
  bank = (await createAccount(ctx, { name: "حساب جاري", kind: "bank_current", currency: "AED", openingBalance: "20000" })).id;
  broker = (await createAccount(ctx, { name: "حساب وساطة", kind: "investment", currency: "AED", openingBalance: "5000" })).id;
});

describe("M19-F01/F02/F07 holdings, buys and sells", () => {
  it("10 units at 50 record cost 500; a separate fee of 2 is an expense, not cost", async () => {
    const res = await callRoute(assetsPost, `/api/v1/workspaces/${ws}/assets`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws }, body: { kind: "stock", name: "سهم تجريبي", symbol: "demo", investmentAccountId: broker } });
    expect(res.status).toBe(201);
    const id = res.body.data.id;
    const exp = (await summary()).expenseMinor;
    const b = await callRoute(assetPost, `/api/v1/workspaces/${ws}/assets/${id}`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, assetId: id }, body: { action: "trade", kind: "buy", date: today, units: "10", price: "50", fees: "2" } });
    expect(b.status).toBe(200);
    expect(b.body.data).toMatchObject({ units: "10", cost: "500.00", fees: "2.00", symbol: "DEMO", group: "investments", valueBasis: "cost" });
    expect(await balance(broker)).toBe(500_000n - 50_200n);
    expect((await summary()).expenseMinor - exp).toBe(200n);
    // Holdings sit apart from cash.
    const nw = await netWorth(ctx);
    expect(nw.investmentCash).toBe("4498.00");
    expect(Number(nw.investments)).toBeGreaterThanOrEqual(500);
    expect(nw.cash).toBe("20000.00");
  });

  it("selling 4 of 10 bought at 50 for 70 each: units 6, cost 300, realized 80, cash +280", async () => {
    const a = await createAsset(ctx, { kind: "stock", name: "سهم البيع", investmentAccountId: broker });
    await recordTrade(ctx, a.id, { kind: "buy", date: today, units: "10", price: "50" });
    const before = await balance(broker);
    const inc = (await summary()).incomeMinor;
    const s = await recordTrade(ctx, a.id, { kind: "sell", date: today, units: "4", price: "70" });
    expect(s).toMatchObject({ units: "6", cost: "300.00", realized: "80.00" });
    expect((await balance(broker)) - before).toBe(28_000n);
    expect((await summary()).incomeMinor - inc).toBe(8_000n);
    await expect(recordTrade(ctx, a.id, { kind: "sell", date: today, units: "7", price: "70" })).rejects.toMatchObject({ status: 400 });
  });

  it("voiding a buy removes its units and cost", async () => {
    const a = await createAsset(ctx, { kind: "fund", name: "صندوق تجريبي", investmentAccountId: broker });
    await recordTrade(ctx, a.id, { kind: "buy", date: today, units: "2.5", price: "100" });
    expect((await getAsset(ctx, a.id)).units).toBe("2.5");
    const [t] = (await getDb().execute(sql`select transaction_id from asset_trades where asset_id = ${a.id}`)) as unknown as { transaction_id: string }[];
    await voidTransaction(ctx, t.transaction_id, "اختبار");
    expect(await getAsset(ctx, a.id)).toMatchObject({ units: "0", cost: "0.00" });
  });
});

describe("M19-F08/F09/F11 income, valuation history, returns", () => {
  it("a cash dividend of 100 is investment income, not disposal proceeds", async () => {
    const a = await createAsset(ctx, { kind: "stock", name: "سهم توزيعات", investmentAccountId: broker });
    await recordTrade(ctx, a.id, { kind: "buy", date: today, units: "1", price: "100" });
    const inc = (await summary()).incomeMinor;
    const d = await recordTrade(ctx, a.id, { kind: "dividend", date: today, amount: "100" });
    expect(d).toMatchObject({ dividends: "100.00", realized: "0.00", units: "1", cost: "100.00" });
    expect((await summary()).incomeMinor - inc).toBe(10_000n);
  });

  it("bought at 100 and valued at 120: 20 unrealized gain before fees; as-of uses the latest valuation on or before the date", async () => {
    const a = await createAsset(ctx, { kind: "stock", name: "سهم التقييم", investmentAccountId: broker });
    await recordTrade(ctx, a.id, { kind: "buy", date: addDays(today, -20), units: "1", price: "100", fees: "1" });
    await addValuation(ctx, a.id, { date: addDays(today, -10), value: "110" });
    const r = await callRoute(assetPost, `/api/v1/workspaces/${ws}/assets/${a.id}`, { method: "POST", cookie: owner.cookie, params: { workspaceId: ws, assetId: a.id }, body: { action: "valuation", date: today, value: "120" } });
    expect(r.body.data).toMatchObject({ value: "120.00", unrealized: "20.00", valueBasis: "valuation", fees: "1.00", totalReturn: "19.00" });
    expect(r.body.data.valuations).toHaveLength(2);
    const past = await getAsset(ctx, a.id, addDays(today, -5));
    expect(past).toMatchObject({ value: "110.00", valuedOn: addDays(today, -10) });
    expect((await getAsset(ctx, a.id, addDays(today, -15))).valueBasis).toBe("cost");
    expect((await getAsset(ctx, a.id, addDays(today, 40))).stale).toBe(true);
  });
});

describe("M19-F03/F04/F05/F06 property, vehicles, gold, business equity", () => {
  it("a revaluation updates value without income or cash", async () => {
    const v = await createAsset(ctx, { kind: "vehicle", name: "سيارة", cost: "60000", acquiredOn: addDays(today, -30) });
    const cash = await balance(bank);
    const inc = (await summary()).incomeMinor;
    const after = await addValuation(ctx, v.id, { date: today, value: "52000" });
    expect(after).toMatchObject({ value: "52000.00", cost: "60000.00", unrealized: "-8000.00" });
    expect(await balance(bank)).toBe(cash);
    expect((await summary()).incomeMinor).toBe(inc);
  });

  it("gold uses explicit grams and purity: 10 g at 0.916 × 300/g = 2748, with the quote date", async () => {
    const g = await createAsset(ctx, { kind: "gold", name: "ذهب", weightGrams: "10", purity: "0.916", value: "300" });
    expect(g).toMatchObject({ value: "2748.00", weightGrams: "10.000", purity: "0.9160", valuedOn: today, unitPrice: "300.00" });
    await expect(createAsset(ctx, { kind: "gold", name: "ذهب بدون وزن", purity: "22k" })).rejects.toMatchObject({ status: 400 });
    const k = await createAsset(ctx, { kind: "gold", name: "ذهب عيار", weightGrams: "24", purity: "18k", value: "300" });
    expect(k.value).toBe("5400.00");
  });

  it("a 30% holding is a valuation/exposure: 30% of 1,000,000", async () => {
    const e = await createAsset(ctx, { kind: "business_equity", name: "حصة في شركة", ownershipPercent: "30", value: "1000000" });
    expect(e).toMatchObject({ value: "300000.00", companyValue: "1000000.00", ownershipPercent: "30", group: "investments", valueBasis: "valuation" });
  });

  it("a property with a mortgage gives net equity and counts the debt once; net worth reconciles", async () => {
    const before = await netWorth(ctx);
    const loan = await createLoan(ctx, { direction: "borrowed", counterparty: "بنك الرهن", amount: "600000", currency: "AED", termMonths: 240, startDate: today });
    const p = await createAsset(ctx, { kind: "property", name: "شقة", cost: "900000", acquiredOn: today, linkedLoanId: loan.id, value: "1000000" });
    expect(p).toMatchObject({ value: "1000000.00", linkedDebt: "600000.00", netEquity: "400000.00" });
    const after = await netWorth(ctx);
    expect(after.reconciles).toBe(true);
    expect(Number(after.liabilities) - Number(before.liabilities)).toBe(600000);
    expect(Number(after.otherAssets) - Number(before.otherAssets)).toBe(1000000);
    // Opening-equity funding: net worth changes by value − debt.
    expect(Number(after.netWorth) - Number(before.netWorth)).toBe(400000);
    const api = await callRoute(netWorthGet, `/api/v1/workspaces/${ws}/assets/net-worth`, { cookie: owner.cookie, params: { workspaceId: ws } });
    expect(api.status).toBe(200);
    const d = api.body.data;
    const sum = ["cash", "investmentCash", "investments", "otherAssets", "receivables"].reduce((s, k) => s + Number(d[k]), 0) - Number(d.liabilities);
    expect(sum.toFixed(2)).toBe(d.netWorth);
  });

  it("selling a vehicle disposes of it and books the result", async () => {
    const v = await createAsset(ctx, { kind: "vehicle", name: "سيارة للبيع", cost: "30000", accountId: bank });
    const cash = await balance(bank);
    const s = await recordTrade(ctx, v.id, { kind: "sell", date: today, amount: "25000", accountId: bank });
    expect(s).toMatchObject({ closed: true, realized: "-5000.00", value: "0.00" });
    expect((await balance(bank)) - cash).toBe(2_500_000n);
  });
});

describe("isolation", () => {
  it("another workspace cannot read or trade an asset", async () => {
    const a = await createAsset(ctx, { kind: "other", name: "لوحة", cost: "1000" });
    await expect(getAsset(sctx, a.id)).rejects.toMatchObject({ status: 404 });
    await expect(recordTrade(sctx, a.id, { kind: "dividend", date: today, amount: "1" })).rejects.toMatchObject({ status: 404 });
    const r = await callRoute(assetsGet, `/api/v1/workspaces/${ws}/assets`, { cookie: stranger.cookie, params: { workspaceId: ws } });
    expect([403, 404]).toContain(r.status);
  });
});
