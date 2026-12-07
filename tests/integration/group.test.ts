import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as linksPost } from "@/app/api/v1/combined/links/route";
import { GET as reportGet } from "@/app/api/v1/combined/report/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories } from "@/server/db/schema";
import { createAsset } from "@/server/services/assets";
import { ownerContribution, ownerWithdrawal } from "@/server/services/bizfinance";
import { postDraft, saveDrafts } from "@/server/services/capture";
import { addRate, consolidate, createLink, setOwnership } from "@/server/services/group";
import { createAccount } from "@/server/services/ledger";
import { acceptInvitation, createInvitation, removeMember } from "@/server/services/members";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

const D = { from: "2026-04-01", to: "2026-04-30", asOf: "2026-04-30" };
let u: TestUser;
let other: TestUser;
let P: WorkspaceContext;
let A: WorkspaceContext;
let B: WorkspaceContext;
let bankP: string;
let bankA: string;
let bankB: string;

const biz = (userId: string, name: string, cur: "AED" | "USD" = "AED") =>
  createBusinessWorkspace({ userId, displayName: name }, { legalName: `${name} Synthetic LLC`, baseCurrency: cur, timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" });
const cat = async (tenantId: string, kind: "income" | "expense") =>
  (await getDb().insert(categories).values({ tenantId, nameAr: `فئة ${kind}`, nameEn: `G ${kind} ${randomUUID().slice(0, 6)}`, kind }).returning({ id: categories.id }))[0].id;
async function post(c: WorkspaceContext, kind: "income" | "expense", account: string, amount: string, date: string, currency = "AED") {
  const [d] = await saveDrafts(c, "manual", [{ kind, amount, currency, date, categoryId: await cat(c.tenantId, kind), financialAccountId: account, description: `g ${kind} ${amount}` }], `g-${randomUUID()}`);
  return (await postDraft(c, d.id)).transactionId!;
}
const report = (q: Partial<Parameters<typeof consolidate>[1]> = {}) => consolidate(u.id, { ...D, ...q });
const ent = (r: Awaited<ReturnType<typeof consolidate>>, id: string) => r.entities.find((e) => e.id === id)!;

afterAll(async () => {
  await closeDb();
});

beforeAll(async () => {
  u = await createVerifiedUser("group-owner");
  other = await createVerifiedUser("group-other");
  const p = await createPersonalWorkspace({ userId: u.id, displayName: "Me" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 });
  P = (await resolveWorkspaceAccess(u.id, p.id))!;
  A = (await resolveWorkspaceAccess(u.id, (await biz(u.id, "Alpha")).id))!;
  B = (await resolveWorkspaceAccess(u.id, (await biz(u.id, "Beta")).id))!;
  bankP = (await createAccount(P, { name: "بنك شخصي", kind: "bank_current", currency: "AED", openingBalance: "20000", openingDate: "2026-01-01" })).id;
  bankA = (await createAccount(A, { name: "بنك ألفا", kind: "bank_current", currency: "AED", openingBalance: "5000", openingDate: "2026-01-01" })).id;
  bankB = (await createAccount(B, { name: "بنك بيتا", kind: "bank_current", currency: "AED", openingBalance: "5000", openingDate: "2026-01-01" })).id;
});

describe("M04-F02 all-business scope", () => {
  it("a personal expense does not change the all-business expense total", async () => {
    const before = (await report({ scope: "businesses" })).combined.expense;
    await post(P, "expense", bankP, "77", "2026-04-02");
    expect((await report({ scope: "businesses" })).combined.expense).toBe(before);
    expect((await report({ scope: "businesses" })).entities.every((e) => e.kind === "business")).toBe(true);
  });
});

describe("M04-F03/F05 internal funding", () => {
  it("a linked 1000 from Personal to Business A gives zero combined external flow and no group income", async () => {
    const base = await report();
    const out = await post(P, "expense", bankP, "1000", "2026-04-05");
    const inn = (await ownerContribution(A, { accountId: bankA, amount: "1000", date: "2026-04-05", as: "equity" })).transactionId;
    const unlinked = await report();
    expect(Number(unlinked.combined.externalCashOut) - Number(base.combined.externalCashOut)).toBe(1000);
    await createLink(u.id, { kind: "owner_contribution", aTransactionId: out, bTransactionId: inn });
    const r = await report();
    expect(r.combined.externalCashIn).toBe(base.combined.externalCashIn);
    expect(r.combined.externalCashOut).toBe(base.combined.externalCashOut);
    expect(r.combined.income).toBe(base.combined.income);
    expect(r.combined.expense).toBe(base.combined.expense);
    expect(r.ownerFlows.contributions).toBe("1000.00");
    expect(r.reconciles).toBe(true);
  });
});

describe("M04-F06 distributions", () => {
  it("a 500 distribution stays visible but is not group income", async () => {
    const base = await report();
    const out = (await ownerWithdrawal(A, { accountId: bankA, amount: "500", date: "2026-04-10" })).transactionId;
    const inn = await post(P, "income", bankP, "500", "2026-04-10");
    await createLink(u.id, { kind: "owner_distribution", aTransactionId: out, bTransactionId: inn });
    const r = await report();
    expect(r.combined.income).toBe(base.combined.income);
    expect(r.ownerFlows.distributions).toBe("500.00");
    expect(ent(r, P.tenantId).income).not.toBe(ent(base, P.tenantId).income); // still visible on the entity line
  });
});

describe("M04-F04 intercompany", () => {
  it("a matched 500 between two businesses is eliminated once", async () => {
    const base = await report();
    const sale = await post(A, "income", bankA, "500", "2026-04-12");
    const cost = await post(B, "expense", bankB, "500", "2026-04-12");
    await createLink(u.id, { kind: "intercompany", aTransactionId: sale, bTransactionId: cost });
    const r = await report();
    expect(r.combined.income).toBe(base.combined.income);
    expect(r.combined.expense).toBe(base.combined.expense);
    expect(r.eliminations.rows.filter((x) => x.kind === "intercompany")).toHaveLength(1);
    expect(r.eliminations.rows.find((x) => x.kind === "intercompany")!.amount).toBe("500.00");
    await expect(createLink(u.id, { kind: "intercompany", aTransactionId: sale, bTransactionId: cost })).rejects.toMatchObject({ status: 409 });
  });
});

describe("M04-F07 currency", () => {
  it("a USD business is flagged until a rate exists, then converted; the original currency is kept", async () => {
    const usd = (await resolveWorkspaceAccess(u.id, (await biz(u.id, "Gamma", "USD")).id))!;
    const acc = (await createAccount(usd, { name: "USD bank", kind: "bank_current", currency: "USD" })).id;
    await post(usd, "income", acc, "100", "2026-04-15", "USD");
    let r = await report();
    expect(r.complete).toBe(false);
    expect(r.missingRates.some((m) => m.currency === "USD")).toBe(true);
    await addRate(u.id, { from: "USD", to: "AED", rate: "3.6725", asOf: "2026-01-01", source: "test rate" });
    r = await report();
    expect(r.complete).toBe(true);
    const g = ent(r, usd.tenantId);
    expect(g).toMatchObject({ baseCurrency: "USD", income: "367.25" });
    expect(g.netWorthLocal).toBe("100.00");
  });
});

describe("M04-F08/F09 ownership and net worth", () => {
  it("40% of 10000 net assets shows 4000 when selected; a mapped stake is not counted twice", async () => {
    const e = (await resolveWorkspaceAccess(u.id, (await biz(u.id, "Delta")).id))!;
    await createAccount(e, { name: "بنك دلتا", kind: "bank_current", currency: "AED", openingBalance: "10000", openingDate: "2026-01-01" });
    await setOwnership(u.id, { workspaceId: e.tenantId, ownershipPct: "40" });
    expect(ent(await report({ view: "ownership" }), e.tenantId).netWorth).toBe("4000.00");
    expect(ent(await report(), e.tenantId).netWorth).toBe("10000.00");
    const personalBefore = Number(ent(await report(), P.tenantId).netWorth);
    const stake = await createAsset(P, { kind: "business_equity", name: "حصة دلتا", ownershipPercent: "40", cost: "4000", acquiredOn: "2026-01-02" });
    const stakeId = (stake as { id: string }).id;
    expect(Number(ent(await report(), P.tenantId).netWorth)).toBe(personalBefore + 4000);
    await setOwnership(u.id, { workspaceId: e.tenantId, ownershipPct: "40", stakeAssetId: stakeId });
    const r = await report({ view: "ownership" });
    expect(Number(ent(r, P.tenantId).netWorth)).toBe(personalBefore);
    expect(ent(r, P.tenantId).excludedStake).toBe("4000.00");
    await expect(setOwnership(u.id, { workspaceId: P.tenantId, ownershipPct: "40" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("M04-F01/F10 scope and reconciliation", () => {
  it("a revoked workspace drops out immediately; entities − eliminations = combined", async () => {
    const owned = await biz(other.id, "Foreign");
    const octx = (await resolveWorkspaceAccess(other.id, owned.id))!;
    const { token } = await createInvitation(octx, { email: u.email, role: "accountant" });
    const m = await acceptInvitation({ id: u.id, email: u.email, emailVerified: true }, token);
    expect((await report()).entities.some((x) => x.id === owned.id)).toBe(true);
    await removeMember(octx, (m as { membershipId: string }).membershipId);
    expect((await report()).entities.some((x) => x.id === owned.id)).toBe(false);
    const r = await report();
    const sum = (k: "income" | "cashIn") => r.entities.reduce((s, x) => s + Number(x[k]), 0);
    expect(Math.round((sum("income") - Number(r.eliminations.income)) * 100)).toBe(Math.round(Number(r.combined.income) * 100));
    expect(Math.round((sum("cashIn") - Number(r.eliminations.cashIn)) * 100)).toBe(Math.round(Number(r.combined.externalCashIn) * 100));
    expect(r.label).toContain("إداري");
  });
});

describe("combined API", () => {
  it("validates input and only links the caller's own transactions", async () => {
    const ok = await callRoute(reportGet, "/api/v1/combined/report", { cookie: u.cookie, query: `?from=${D.from}&to=${D.to}` });
    expect(ok.status).toBe(200);
    expect((await callRoute(reportGet, "/api/v1/combined/report", { cookie: u.cookie, query: "?from=2026-05-02&to=2026-05-01" })).status).toBe(400);
    const t1 = await post(A, "expense", bankA, "5", "2026-04-20");
    const t2 = await post(A, "expense", bankA, "6", "2026-04-20");
    const same = await callRoute(linksPost, "/api/v1/combined/links", { method: "POST", cookie: u.cookie, body: { kind: "transfer", aTransactionId: t1, bTransactionId: t2 } });
    expect(same.status).toBe(400);
    const t3 = await post(B, "income", bankB, "5", "2026-04-20");
    const foreign = await callRoute(linksPost, "/api/v1/combined/links", { method: "POST", cookie: other.cookie, body: { kind: "transfer", aTransactionId: t1, bTransactionId: t3 } });
    expect(foreign.status).toBe(400);
    expect((await consolidate(other.id, D)).entities.some((x) => x.id === A.tenantId)).toBe(false);
  });
});
