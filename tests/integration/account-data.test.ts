import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DELETE as delCancel, GET as delGet, POST as delPost } from "@/app/api/v1/me/deletion/route";
import { GET as exportGet, POST as exportPost } from "@/app/api/v1/me/export/route";
import { resolveWorkspaceAccess } from "@/server/authz/workspace-access";
import { closeDb, getDb } from "@/server/db/client";
import { accountDeletionRequests, auditEvents, authSessions, journalEntryLines, memberships, tenants, userProfiles, users } from "@/server/db/schema";
import { runAccountDeletions } from "@/server/services/account-deletion";
import { createAccount } from "@/server/services/ledger";
import { acceptInvitation, createInvitation } from "@/server/services/members";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, latestMail, signIn, type TestUser } from "../helpers/users";

let alice: TestUser; // will delete her account
let bob: TestUser; // owns a business where alice is an accountant
let carol: TestUser; // owns a business with a member: blocked from deleting
let alicePersonal: string;
let bobBiz: string;
let carolBiz: string;

const ageSession = (u: TestUser, minutes: number) =>
  getDb().update(authSessions).set({ createdAt: new Date(Date.now() - minutes * 60_000) }).where(eq(authSessions.userId, u.id));

afterAll(async () => {
  await closeDb();
});
beforeAll(async () => {
  [alice, bob, carol] = await Promise.all([createVerifiedUser("del-alice"), createVerifiedUser("del-bob"), createVerifiedUser("del-carol")]);
  const settings = { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 } as const;
  alicePersonal = (await createPersonalWorkspace({ userId: alice.id, displayName: "Alice" }, settings)).id;
  await createPersonalWorkspace({ userId: bob.id, displayName: "Bob" }, settings);
  const ac = (await resolveWorkspaceAccess(alice.id, alicePersonal))!;
  await createAccount(ac, { kind: "bank_current", name: "بنك أليس", currency: "AED", openingBalance: "1200", openingDate: "2026-01-01" });
  bobBiz = (await createBusinessWorkspace({ userId: bob.id, displayName: "Bob" }, { legalName: "Synthetic Bob LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })).id;
  const bc = (await resolveWorkspaceAccess(bob.id, bobBiz))!;
  await createAccount(bc, { kind: "bank_current", name: "بنك بوب", currency: "AED", openingBalance: "9000", openingDate: "2026-01-01" });
  const inv = await createInvitation(bc, { email: alice.email, role: "accountant" });
  await acceptInvitation({ id: alice.id, email: alice.email, emailVerified: true }, inv.token);
  carolBiz = (await createBusinessWorkspace({ userId: carol.id, displayName: "Carol" }, { legalName: "Synthetic Carol LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })).id;
  const cc = (await resolveWorkspaceAccess(carol.id, carolBiz))!;
  const inv2 = await createInvitation(cc, { email: bob.email, role: "viewer" });
  await acceptInvitation({ id: bob.id, email: bob.email, emailVerified: true }, inv2.token);
});

describe("M25-F12 data export", () => {
  it("needs a sign-in from the last 15 minutes (step-up)", async () => {
    await ageSession(alice, 20);
    const r = await callRoute(exportPost, "/api/v1/me/export", { method: "POST", cookie: alice.cookie, body: {} });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("REAUTH_REQUIRED");
    const s = await callRoute(exportGet, "/api/v1/me/export", { cookie: alice.cookie });
    expect(s.body.data.stepUp.recent).toBe(false);
    await ageSession(alice, 0);
  });

  it("exports only the selected workspaces' rows plus own settings; no secrets", async () => {
    const r = await callRoute(exportPost, "/api/v1/me/export", { method: "POST", cookie: alice.cookie, body: { workspaceIds: [alicePersonal] } });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toMatch(/attachment; filename="tharaa-export-/);
    const data = r.body;
    expect(data).toMatchObject({ format: "tharaa-export", version: 1, user: { id: alice.id } });
    expect(data.workspaces).toHaveLength(1);
    const w = data.workspaces[0];
    expect(w.tables.journal_entry_lines.length).toBeGreaterThan(0);
    expect(w.tables.financial_accounts.some((a: { name: string }) => a.name === "بنك أليس")).toBe(true);
    for (const rows of Object.values(w.tables) as { tenant_id?: string }[][]) for (const row of rows) if ("tenant_id" in row) expect(row.tenant_id).toBe(alicePersonal);
    const text = JSON.stringify(data);
    expect(text).not.toContain("بنك بوب");
    expect(text).not.toContain(bobBiz);
    expect(text).not.toMatch(/"(password|token|token_hash|secret|p256dh)"/);
    expect(data.settings.user_profiles[0].user_id).toBe(alice.id);
  });

  it("a member without export permission is skipped by default and refused when asked by id", async () => {
    const s = await callRoute(exportGet, "/api/v1/me/export", { cookie: bob.cookie });
    expect(s.body.data.workspaces.find((w: { id: string }) => w.id === carolBiz).canExport).toBe(false);
    const all = await callRoute(exportPost, "/api/v1/me/export", { method: "POST", cookie: bob.cookie, body: {} });
    expect(all.status).toBe(200);
    expect(all.body.skipped.map((x: { id: string }) => x.id)).toContain(carolBiz);
    expect(all.body.workspaces.map((x: { id: string }) => x.id)).not.toContain(carolBiz);
    const one = await callRoute(exportPost, "/api/v1/me/export", { method: "POST", cookie: bob.cookie, body: { workspaceIds: [carolBiz] } });
    expect(one.status).toBe(403);
  });
});

describe("M25-F11 account deletion", () => {
  it("an owner whose business has other members is blocked (409) with the workspace named", async () => {
    const r = await callRoute(delPost, "/api/v1/me/deletion", { method: "POST", cookie: carol.cookie, body: { confirmEmail: carol.email } });
    expect(r.status).toBe(409);
    expect(r.body.error.details.blockers[0]).toMatchObject({ id: carolBiz, reason: "owner_with_members" });
  });

  it("needs the typed email and a recent sign-in; request → grace period → cancel", async () => {
    const wrong = await callRoute(delPost, "/api/v1/me/deletion", { method: "POST", cookie: alice.cookie, body: { confirmEmail: "someone@example.test" } });
    expect(wrong.status).toBe(400);
    await ageSession(alice, 30);
    const stale = await callRoute(delPost, "/api/v1/me/deletion", { method: "POST", cookie: alice.cookie, body: { confirmEmail: alice.email } });
    expect(stale.status).toBe(403);
    await ageSession(alice, 0);
    const ok = await callRoute(delPost, "/api/v1/me/deletion", { method: "POST", cookie: alice.cookie, body: { confirmEmail: alice.email.toUpperCase() } });
    expect(ok.status).toBe(200);
    expect(ok.body.data.request.status).toBe("pending");
    const days = (new Date(ok.body.data.request.scheduledFor).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect((await latestMail(alice.email.toLowerCase(), "account-deletion")).to).toBe(alice.email.toLowerCase());
    const st = await callRoute(delGet, "/api/v1/me/deletion", { cookie: alice.cookie });
    expect(st.body.data.plan.purge.map((w: { id: string }) => w.id)).toEqual([alicePersonal]);
    expect(st.body.data.plan.leave.map((w: { id: string }) => w.id)).toEqual([bobBiz]);
    expect((await runAccountDeletions(new Date())).length).toBe(0); // not due yet
    const c = await callRoute(delCancel, "/api/v1/me/deletion", { method: "DELETE", cookie: alice.cookie });
    expect(c.body.data.request.status).toBe("cancelled");
    expect((await runAccountDeletions(new Date(Date.now() + 8 * 86_400_000))).filter((x) => x.id === c.body.data.request.id)).toHaveLength(0);
  });

  it("when due: own workspace purged (ledger + its log), shared membership revoked, sign-in removed, user anonymised; runs once", async () => {
    const ok = await callRoute(delPost, "/api/v1/me/deletion", { method: "POST", cookie: alice.cookie, body: { confirmEmail: alice.email } });
    const id = ok.body.data.request.id as string;
    const later = new Date(Date.now() + 8 * 86_400_000);
    const res = await runAccountDeletions(later);
    expect(res.find((x) => x.id === id)?.outcome).toBe("completed");
    const db = getDb();
    expect(await db.select().from(tenants).where(eq(tenants.id, alicePersonal))).toHaveLength(0);
    expect(await db.select().from(journalEntryLines).where(eq(journalEntryLines.tenantId, alicePersonal))).toHaveLength(0);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.tenantId, alicePersonal))).toHaveLength(0);
    const [m] = await db.select().from(memberships).where(and(eq(memberships.tenantId, bobBiz), eq(memberships.userId, alice.id)));
    expect(m.status).toBe("revoked");
    expect((await db.select().from(tenants).where(eq(tenants.id, bobBiz)))[0].status).toBe("active");
    expect(await db.select().from(authSessions).where(eq(authSessions.userId, alice.id))).toHaveLength(0);
    expect(await db.select().from(userProfiles).where(eq(userProfiles.userId, alice.id))).toHaveLength(0);
    const [u] = await db.select().from(users).where(eq(users.id, alice.id));
    expect(u.email).not.toContain("example.test");
    expect(u.name).toBe("Deleted user");
    expect((await signIn(alice.email, alice.password)).status).not.toBe(200);
    const [req] = await db.select().from(accountDeletionRequests).where(eq(accountDeletionRequests.id, id));
    expect(req.status).toBe("completed");
    expect(req.backupExpiryAt!.getTime() - later.getTime()).toBe(35 * 86_400_000);
    expect((await runAccountDeletions(later)).filter((x) => x.id === id)).toHaveLength(0);
    // The security log keeps the account-level event, with an id only.
    const [ev] = await db.select().from(auditEvents).where(and(eq(auditEvents.actorUserId, alice.id), eq(auditEvents.action, "account.deleted")));
    expect(JSON.stringify(ev, (_k, v) => (typeof v === "bigint" ? String(v) : v))).not.toContain("example.test");
    // Audit rows of live workspaces can still never be deleted.
    const err = await db.execute(sql`delete from audit_events where tenant_id = ${bobBiz}`).then(() => null, (e: { cause?: { message?: string } }) => e);
    expect(err?.cause?.message).toMatch(/append-only/);
  });
});
