import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as accountsGet } from "@/app/api/v1/workspaces/[workspaceId]/accounts/route";
import { POST as hhAccountPost } from "@/app/api/v1/workspaces/[workspaceId]/household/accounts/route";
import { POST as contribPost } from "@/app/api/v1/workspaces/[workspaceId]/household/contributions/route";
import { GET as overviewGet } from "@/app/api/v1/workspaces/[workspaceId]/household/route";
import { POST as householdPost } from "@/app/api/v1/workspaces/households/route";
import { resolveWorkspaceAccess } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories, groupLinks, tenants } from "@/server/db/schema";
import { listAccounts } from "@/server/services/ledger";
import { acceptInvitation, createInvitation } from "@/server/services/members";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { buildAccountExport } from "@/server/services/account-data";
import { callRoute } from "../helpers/api";
import { postSyntheticExpense } from "../helpers/synthetic-ledger";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let mum: TestUser;
let dad: TestUser;
let kid: TestUser;
let home: string;
let mumPersonal: string;
let dadPersonal: string;
const settings = { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 } as const;
const MONTH = "2026-11";

afterAll(async () => {
  await closeDb();
});
beforeAll(async () => {
  [mum, dad, kid] = await Promise.all([createVerifiedUser("hh-mum"), createVerifiedUser("hh-dad"), createVerifiedUser("hh-kid")]);
  mumPersonal = (await createPersonalWorkspace({ userId: mum.id, displayName: "Mum" }, settings)).id;
  dadPersonal = (await createPersonalWorkspace({ userId: dad.id, displayName: "Dad" }, settings)).id;
  const r = await callRoute(householdPost, "/api/v1/workspaces/households", { method: "POST", cookie: mum.cookie, body: { displayName: "بيت العائلة" } });
  expect(r.status).toBe(201);
  home = r.body.data.id;
  const ctx = (await resolveWorkspaceAccess(mum.id, home))!;
  const inv = await createInvitation(ctx, { email: dad.email, role: "admin" });
  await acceptInvitation({ id: dad.id, email: dad.email, emailVerified: true }, inv.token);
  const inv2 = await createInvitation(ctx, { email: kid.email, role: "contributor" });
  await acceptInvitation({ id: kid.id, email: kid.email, emailVerified: true }, inv2.token);
});

describe("M24-F07 / M02-F09 family space", () => {
  it("is its own workspace kind with family categories; the personal space still cannot be shared", async () => {
    const [t] = await getDb().select().from(tenants).where(eq(tenants.id, home));
    expect(t.kind).toBe("household");
    const keys = (await getDb().select({ k: categories.systemKey }).from(categories).where(eq(categories.tenantId, home))).map((c) => c.k);
    expect(keys).toEqual(expect.arrayContaining(["member_contributions", "pocket_money", "groceries"]));
    const personalCtx = (await resolveWorkspaceAccess(mum.id, mumPersonal))!;
    await expect(createInvitation(personalCtx, { email: dad.email, role: "viewer" })).rejects.toMatchObject({ status: 403 });
  });

  it("a shared account is seen by every adult; a private one goes to the creator's personal space and nobody else sees it", async () => {
    const shared = await callRoute(hhAccountPost, `/api/v1/workspaces/${home}/household/accounts`, { method: "POST", cookie: mum.cookie, params: { workspaceId: home }, body: { visibility: "shared", kind: "bank_current", name: "حساب البيت", currency: "AED", openingBalance: "2000", openingDate: "2026-11-01" } });
    expect(shared.status).toBe(201);
    expect(shared.body.data.workspaceId).toBe(home);
    const priv = await callRoute(hhAccountPost, `/api/v1/workspaces/${home}/household/accounts`, { method: "POST", cookie: mum.cookie, params: { workspaceId: home }, body: { visibility: "private", kind: "bank_current", name: "حسابي الخاص", currency: "AED", openingBalance: "5000", openingDate: "2026-11-01" } });
    expect(priv.status).toBe(201);
    expect(priv.body.data.workspaceId).toBe(mumPersonal);
    const dadView = await callRoute(accountsGet, `/api/v1/workspaces/${home}/accounts`, { cookie: dad.cookie, params: { workspaceId: home } });
    const names = dadView.body.data.map((a: { name: string }) => a.name);
    expect(names).toContain("حساب البيت");
    expect(names).not.toContain("حسابي الخاص");
    const peek = await callRoute(accountsGet, `/api/v1/workspaces/${mumPersonal}/accounts`, { cookie: dad.cookie, params: { workspaceId: mumPersonal } });
    expect(peek.status).toBe(404);
    // Export of the family space by another adult never includes the private account.
    const exp = await buildAccountExport(dad.id, { workspaceIds: [home] });
    expect(JSON.stringify(exp, (_k, v) => (typeof v === "bigint" ? String(v) : v))).not.toContain("حسابي الخاص");
  });

  it("a member puts money in from a private account: both sides posted and linked; the family sees only its side", async () => {
    const mumCtx = (await resolveWorkspaceAccess(mum.id, mumPersonal))!;
    const homeCtx = (await resolveWorkspaceAccess(mum.id, home))!;
    const from = (await listAccounts(mumCtx)).find((a) => a.name === "حسابي الخاص")!;
    const to = (await listAccounts(homeCtx)).find((a) => a.name === "حساب البيت")!;
    const r = await callRoute(contribPost, `/api/v1/workspaces/${home}/household/contributions`, { method: "POST", cookie: mum.cookie, params: { workspaceId: home }, body: { fromAccountId: from.id, toAccountId: to.id, amount: "750", date: `${MONTH}-10` } });
    expect(r.status).toBe(201);
    expect((await listAccounts(mumCtx)).find((a) => a.id === from.id)!.balanceMinor).toBe(425000n);
    expect((await listAccounts(homeCtx)).find((a) => a.id === to.id)!.balanceMinor).toBe(275000n);
    const [link] = await getDb().select().from(groupLinks).where(eq(groupLinks.id, r.body.data.linkId));
    expect(link).toMatchObject({ aTenantId: mumPersonal, bTenantId: home, kind: "transfer" });
    // Using someone else's private account as the source is impossible: it is not in your personal space.
    const bad = await callRoute(contribPost, `/api/v1/workspaces/${home}/household/contributions`, { method: "POST", cookie: dad.cookie, params: { workspaceId: home }, body: { fromAccountId: from.id, toAccountId: to.id, amount: "10", date: `${MONTH}-10` } });
    expect(bad.status).toBe(400);
  });

  it("the overview shows who paid shared costs and who put money in; a child cannot see totals", async () => {
    const groceries = (await getDb().select().from(categories).where(and(eq(categories.tenantId, home), eq(categories.systemKey, "groceries"))))[0].id;
    await postSyntheticExpense({ tenantId: home, userId: dad.id, categoryId: groceries, amountMinor: 32000n, date: `${MONTH}-12` });
    await postSyntheticExpense({ tenantId: home, userId: mum.id, categoryId: groceries, amountMinor: 18000n, date: `${MONTH}-15` });
    const r = await callRoute(overviewGet, `/api/v1/workspaces/${home}/household`, { cookie: dad.cookie, params: { workspaceId: home }, query: `?month=${MONTH}` });
    expect(r.status).toBe(200);
    const o = r.body.data;
    expect(o).toMatchObject({ spent: "500.00", contributed: "750.00" });
    const by = Object.fromEntries(o.members.map((m: { userId: string }) => [m.userId, m]));
    expect(by[dad.id]).toMatchObject({ paid: "320.00", contributed: "0.00" });
    expect(by[mum.id]).toMatchObject({ paid: "180.00", contributed: "750.00" });
    expect(o.categories[0]).toMatchObject({ categoryId: groceries, amount: "500.00" });
    const kidView = await callRoute(overviewGet, `/api/v1/workspaces/${home}/household`, { cookie: kid.cookie, params: { workspaceId: home }, query: `?month=${MONTH}` });
    expect(kidView.status).toBe(403);
  });

  it("a private account needs a personal space; family endpoints refuse other workspace kinds", async () => {
    const r = await callRoute(hhAccountPost, `/api/v1/workspaces/${home}/household/accounts`, { method: "POST", cookie: kid.cookie, params: { workspaceId: home }, body: { visibility: "private", kind: "cash_wallet", name: "x", currency: "AED" } });
    expect(r.status).toBe(403); // contributor has no accounts:write
    const notHome = await callRoute(overviewGet, `/api/v1/workspaces/${dadPersonal}/household`, { cookie: dad.cookie, params: { workspaceId: dadPersonal }, query: `?month=${MONTH}` });
    expect(notHome.status).toBe(409);
  });
});
