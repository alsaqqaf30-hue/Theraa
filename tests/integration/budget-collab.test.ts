import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as envPost } from "@/app/api/v1/workspaces/[workspaceId]/budget-plan/envelopes/route";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { categories } from "@/server/db/schema";
import { allocate, envelopeHistory, envelopes } from "@/server/services/budgetplan";
import { createAccount } from "@/server/services/ledger";
import { acceptInvitation, createInvitation } from "@/server/services/members";
import { createBusinessWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let owner: TestUser;
let admin: TestUser;
let ws: string;
let a: WorkspaceContext;
let b: WorkspaceContext;
let cat: string;
const MONTH = "2027-03";

afterAll(async () => {
  await closeDb();
});
beforeAll(async () => {
  owner = await createVerifiedUser("collab-owner");
  admin = await createVerifiedUser("collab-admin");
  ws = (await createBusinessWorkspace({ userId: owner.id, displayName: "Owner" }, { legalName: "Synthetic Collab LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })).id;
  a = (await resolveWorkspaceAccess(owner.id, ws))!;
  await createAccount(a, { kind: "bank_current", name: "بنك", currency: "AED", openingBalance: "5000", openingDate: "2026-01-01" });
  const inv = await createInvitation(a, { email: admin.email, role: "admin" });
  await acceptInvitation({ id: admin.id, email: admin.email, emailVerified: true }, inv.token);
  b = (await resolveWorkspaceAccess(admin.id, ws))!;
  cat = (await getDb().select().from(categories).where(and(eq(categories.tenantId, ws), eq(categories.kind, "expense"))))[0].id;
});

const allocated = async () => (await envelopes(a, MONTH)).rows.find((r) => r.categoryId === cat)?.allocated ?? "0.00";

describe("M24-F12 shared budget collaboration", () => {
  it("two members adding to the same envelope at the same time: both changes count", async () => {
    await Promise.all([allocate(a, { month: MONTH, categoryId: cat, amount: "100", mode: "add" }), allocate(b, { month: MONTH, categoryId: cat, amount: "150", mode: "add" })]);
    expect(await allocated()).toBe("250.00");
  });

  it("a set based on a stale amount is refused (409) instead of overwriting the other member", async () => {
    await allocate(a, { month: MONTH, categoryId: cat, amount: "300", expected: "250" });
    const r = await callRoute(envPost, `/api/v1/workspaces/${ws}/budget-plan/envelopes`, { method: "POST", cookie: admin.cookie, params: { workspaceId: ws }, body: { month: MONTH, categoryId: cat, amount: "400", expected: "250" } });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain("300.00");
    expect(await allocated()).toBe("300.00");
    // Two concurrent sets from the same starting amount: exactly one wins, the other gets 409.
    const res = await Promise.allSettled([allocate(a, { month: MONTH, categoryId: cat, amount: "320", expected: "300" }), allocate(b, { month: MONTH, categoryId: cat, amount: "330", expected: "300" })]);
    expect(res.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(res.filter((x) => x.status === "rejected")).toHaveLength(1);
    expect(["320.00", "330.00"]).toContain(await allocated());
  });

  it("every change is recorded with who, before and after", async () => {
    const h = await envelopeHistory(a, MONTH);
    expect(h.length).toBe(4);
    expect(new Set(h.map((x) => x.actor)).size).toBe(2);
    const adds = h.filter((x) => x.mode === "add");
    expect(adds).toHaveLength(2);
    expect(adds.map((x) => x.after)).toContain("250.00");
    expect(h.find((x) => x.after === "300.00")).toMatchObject({ before: "250.00", mode: "set" });
  });
});
