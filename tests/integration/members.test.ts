import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as accountsGet, POST as accountsPost } from "@/app/api/v1/workspaces/[workspaceId]/accounts/route";
import { GET as activityGet } from "@/app/api/v1/workspaces/[workspaceId]/activity/route";
import { POST as assistantPost } from "@/app/api/v1/workspaces/[workspaceId]/assistant/route";
import { GET as draftsGet, POST as draftsPost } from "@/app/api/v1/workspaces/[workspaceId]/drafts/route";
import { POST as draftPostRoute } from "@/app/api/v1/workspaces/[workspaceId]/drafts/[draftId]/post/route";
import { GET as invitesGet, POST as invitePost } from "@/app/api/v1/workspaces/[workspaceId]/invitations/route";
import { DELETE as inviteDelete } from "@/app/api/v1/workspaces/[workspaceId]/invitations/[invitationId]/route";
import { GET as membersGet } from "@/app/api/v1/workspaces/[workspaceId]/members/route";
import { DELETE as memberDelete, PATCH as memberPatch } from "@/app/api/v1/workspaces/[workspaceId]/members/[membershipId]/route";
import { PUT as grantPut } from "@/app/api/v1/workspaces/[workspaceId]/members/[membershipId]/grants/route";
import { GET as summaryGet } from "@/app/api/v1/workspaces/[workspaceId]/reports/summary/route";
import { GET as txnsGet } from "@/app/api/v1/workspaces/[workspaceId]/transactions/route";
import { GET as invitationGet, POST as invitationAccept } from "@/app/api/v1/invitations/[token]/route";
import { closeDb, getDb } from "@/server/db/client";
import { categories } from "@/server/db/schema";
import { resolveWorkspaceAccess } from "@/server/authz/workspace-access";
import { acceptInvitation, createInvitation } from "@/server/services/members";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, latestMail, type TestUser } from "../helpers/users";

afterAll(closeDb);

let owner: TestUser;
let accountant: TestUser;
let contributor: TestUser;
let viewer: TestUser;
let admin: TestUser;
let outsider: TestUser;
let personal: string;
let biz: string;
let cash: string;
let supplies: string;
const membership: Record<string, string> = {};

const call = (h: Parameters<typeof callRoute>[0], u: TestUser, params: Record<string, string>, method = "GET", body?: unknown, query?: string) =>
  callRoute(h, "/api/v1/x", { method, cookie: u.cookie, params, body, query });
const W = () => ({ workspaceId: biz });

async function inviteAndAccept(u: TestUser, role: string) {
  const r = await call(invitePost, owner, W(), "POST", { email: u.email.toUpperCase(), role });
  expect(r.status).toBe(201);
  expect(JSON.stringify(r.body)).not.toMatch(/token/i);
  const mail = await latestMail(u.email.toLowerCase(), "workspace-invite");
  const token = mail.actionUrl.split("/invite/")[1];
  const preview = await call(invitationGet, u, { token });
  expect(preview.body.data).toMatchObject({ valid: true, role, emailMatches: true });
  const a = await call(invitationAccept, u, { token }, "POST");
  expect(a.status).toBe(200);
  membership[role] = a.body.data.membershipId;
  // Single use.
  const again = await call(invitationAccept, u, { token }, "POST");
  expect(again.status).toBe(404);
}

beforeAll(async () => {
  owner = await createVerifiedUser("m-owner");
  accountant = await createVerifiedUser("m-accountant");
  contributor = await createVerifiedUser("m-staff");
  viewer = await createVerifiedUser("m-viewer");
  admin = await createVerifiedUser("m-admin");
  outsider = await createVerifiedUser("m-outsider");
  personal = (await createPersonalWorkspace({ userId: owner.id, displayName: "Owner" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  biz = (await createBusinessWorkspace({ userId: owner.id, displayName: "Owner" }, { legalName: "Synthetic Roles LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" })).id;
  cash = (await call(accountsPost, owner, W(), "POST", { kind: "cash_wallet", name: "Petty cash", currency: "AED", openingBalance: "500" })).body.data.id;
  const cats = await getDb().select().from(categories).where(eq(categories.tenantId, biz));
  supplies = cats.find((c) => c.systemKey === "suppliers")!.id;
});

describe("M24-F01 invitations", () => {
  it("a personal workspace cannot be shared", async () => {
    const r = await call(invitePost, owner, { workspaceId: personal }, "POST", { email: outsider.email, role: "viewer" });
    expect(r.status).toBe(403);
  });

  it("owner role cannot be invited", async () => {
    const r = await call(invitePost, owner, W(), "POST", { email: outsider.email, role: "owner" });
    expect(r.status).toBe(400);
  });

  it("invited members join only the selected workspace", async () => {
    await inviteAndAccept(accountant, "accountant");
    await inviteAndAccept(contributor, "contributor");
    await inviteAndAccept(viewer, "viewer");
    await inviteAndAccept(admin, "admin");
    const r = await call(membersGet, owner, W());
    expect(r.body.data.map((m: { role: string }) => m.role).sort()).toEqual(["accountant", "admin", "contributor", "owner", "viewer"]);
    // The owner's personal workspace stays invisible (404, not 403).
    for (const u of [accountant, contributor, viewer, admin]) {
      expect((await call(accountsGet, u, { workspaceId: personal })).status).toBe(404);
    }
  });

  it("an expired invitation cannot be used", async () => {
    const ctx = (await resolveWorkspaceAccess(owner.id, biz))!;
    const { token } = await createInvitation(ctx, { email: outsider.email, role: "viewer" }, undefined, new Date(Date.now() - 8 * 24 * 3600 * 1000));
    const p = await call(invitationGet, outsider, { token });
    expect(p.body.data.valid).toBe(false);
    expect((await call(invitationAccept, outsider, { token }, "POST")).status).toBe(404);
  });

  it("an invitation for another email is refused", async () => {
    const ctx = (await resolveWorkspaceAccess(owner.id, biz))!;
    const { token } = await createInvitation(ctx, { email: "someone-else@example.test", role: "viewer" });
    const r = await call(invitationAccept, outsider, { token }, "POST");
    expect(r.status).toBe(403);
  });

  it("a revoked invitation cannot be used", async () => {
    const ctx = (await resolveWorkspaceAccess(owner.id, biz))!;
    const { token, invitation } = await createInvitation(ctx, { email: outsider.email, role: "viewer" });
    const list = await call(invitesGet, owner, W());
    expect(list.body.data.some((i: { id: string }) => i.id === invitation.id)).toBe(true);
    expect((await call(inviteDelete, owner, { workspaceId: biz, invitationId: invitation.id }, "DELETE")).status).toBe(200);
    await expect(acceptInvitation({ id: outsider.id, email: outsider.email, emailVerified: true }, token)).rejects.toMatchObject({ status: 404 });
  });
});

describe("M24-F05/F09 staff contributor and approval", () => {
  let draftId: string;
  it("contributor records a draft but cannot post it", async () => {
    const d = await call(draftsPost, contributor, W(), "POST", {
      channel: "manual",
      eventKey: randomUUID(),
      items: [{ kind: "expense", amount: "75", currency: "AED", date: "2026-11-20", categoryId: supplies, financialAccountId: cash, description: "Synthetic paper" }],
    });
    expect(d.status).toBe(201);
    draftId = d.body.data[0].id;
    expect((await call(draftPostRoute, contributor, { workspaceId: biz, draftId }, "POST")).status).toBe(403);
    const s = await call(summaryGet, owner, W(), "GET", undefined, "?from=2026-11-01&to=2026-11-30");
    expect(s.body.data.expenseMinor).toBe("0");
  });

  it("contributor cannot see balances, reports or the transaction list", async () => {
    const acc = await call(accountsGet, contributor, W());
    expect(acc.status).toBe(200);
    expect(acc.body.data[0].balanceMinor).toBeNull();
    expect((await call(summaryGet, contributor, W(), "GET", undefined, "?from=2026-11-01&to=2026-11-30")).status).toBe(403);
    expect((await call(txnsGet, contributor, W())).status).toBe(403);
    const a = await call(assistantPost, contributor, W(), "POST", { text: "كم صرفت هذا الشهر؟", locale: "ar" });
    expect(a.body.data.intent).toBe("refused");
  });

  it("the pending staff expense stays unposted until an authorised approval", async () => {
    const r = await call(draftPostRoute, accountant, { workspaceId: biz, draftId }, "POST");
    expect(r.status).toBe(200);
    const s = await call(summaryGet, owner, W(), "GET", undefined, "?from=2026-11-01&to=2026-11-30");
    expect(s.body.data.expenseMinor).toBe("7500");
  });

  it("a contributor sees only their own drafts", async () => {
    await call(draftsPost, owner, W(), "POST", { channel: "manual", eventKey: randomUUID(), items: [{ kind: "expense", amount: "1", currency: "AED", date: "2026-11-20", description: "owner draft" }] });
    await call(draftsPost, contributor, W(), "POST", { channel: "manual", eventKey: randomUUID(), items: [{ kind: "expense", amount: "2", currency: "AED", date: "2026-11-20", description: "staff draft" }] });
    const mine = (await call(draftsGet, contributor, W())).body.data;
    expect(mine.every((d: { createdByUserId: string }) => d.createdByUserId === contributor.id)).toBe(true);
    const all = (await call(draftsGet, owner, W())).body.data;
    expect(all.some((d: { createdByUserId: string }) => d.createdByUserId === owner.id)).toBe(true);
  });
});

describe("M24-F03/F04/F06/F08 roles and exceptions are enforced by the server", () => {
  it("viewer: any write is rejected", async () => {
    const r = await call(draftsPost, viewer, W(), "POST", { channel: "manual", eventKey: randomUUID(), items: [{ kind: "expense", amount: "1", currency: "AED" }] });
    expect(r.status).toBe(403);
    expect((await call(accountsPost, viewer, W(), "POST", { kind: "cash_wallet", name: "x", currency: "AED" })).status).toBe(403);
    expect((await call(summaryGet, viewer, W(), "GET", undefined, "?from=2026-11-01&to=2026-11-30")).status).toBe(200);
  });

  it("accountant and admin cannot manage members or ownership", async () => {
    for (const u of [accountant, admin]) {
      expect((await call(invitePost, u, W(), "POST", { email: outsider.email, role: "viewer" })).status).toBe(403);
      expect((await call(memberPatch, u, { workspaceId: biz, membershipId: membership.viewer }, "PATCH", { role: "admin" })).status).toBe(403);
    }
  });

  it("a deny exception removes a role permission; clearing it restores it", async () => {
    const deny = await call(grantPut, owner, { workspaceId: biz, membershipId: membership.accountant }, "PUT", { permission: "reports:read", effect: "deny" });
    expect(deny.status).toBe(200);
    expect((await call(summaryGet, accountant, W(), "GET", undefined, "?from=2026-11-01&to=2026-11-30")).status).toBe(403);
    await call(grantPut, owner, { workspaceId: biz, membershipId: membership.accountant }, "PUT", { permission: "reports:read", effect: null });
    expect((await call(summaryGet, accountant, W(), "GET", undefined, "?from=2026-11-01&to=2026-11-30")).status).toBe(200);
  });

  it("owner-only permissions cannot be granted as exceptions", async () => {
    const r = await call(grantPut, owner, { workspaceId: biz, membershipId: membership.admin }, "PUT", { permission: "members:manage", effect: "allow" });
    expect(r.status).toBe(400);
  });

  it("role change takes effect on the next request", async () => {
    expect((await call(memberPatch, owner, { workspaceId: biz, membershipId: membership.viewer }, "PATCH", { role: "contributor" })).status).toBe(200);
    expect((await call(summaryGet, viewer, W(), "GET", undefined, "?from=2026-11-01&to=2026-11-30")).status).toBe(403);
  });
});

describe("M24-F02/F11 revoke and last owner", () => {
  it("a removed member cannot read with their still-valid session", async () => {
    const r = await call(memberDelete, owner, { workspaceId: biz, membershipId: membership.viewer }, "DELETE");
    expect(r.status).toBe(200);
    expect((await call(accountsGet, viewer, W())).status).toBe(404);
  });

  it("the owner cannot be removed or demoted through member management", async () => {
    const members = (await call(membersGet, owner, W())).body.data;
    const own = members.find((m: { role: string }) => m.role === "owner");
    expect((await call(memberDelete, owner, { workspaceId: biz, membershipId: own.membershipId }, "DELETE")).status).toBe(403);
    expect((await call(memberPatch, owner, { workspaceId: biz, membershipId: own.membershipId }, "PATCH", { role: "viewer" })).status).toBe(403);
  });
});

describe("M24-F10 activity attribution", () => {
  it("shows who created and who approved the staff expense", async () => {
    const r = await call(activityGet, owner, W());
    expect(r.status).toBe(200);
    const items = r.body.data as { action: string; actorName: string }[];
    expect(items.find((e) => e.action === "draft.posted")?.actorName).toBe(accountant.name);
    expect(items.some((e) => e.action === "draft.created" && e.actorName === contributor.name)).toBe(true);
    expect(items.some((e) => e.action === "member.joined")).toBe(true);
    expect((await call(activityGet, contributor, W())).status).toBe(403);
  });
});
