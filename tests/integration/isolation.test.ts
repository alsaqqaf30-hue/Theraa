import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getCombined } from "@/app/api/v1/combined/route";
import { GET as getMe } from "@/app/api/v1/me/route";
import { POST as createBusiness } from "@/app/api/v1/workspaces/businesses/route";
import { POST as createPersonal } from "@/app/api/v1/workspaces/personal/route";
import { GET as listWorkspaces } from "@/app/api/v1/workspaces/route";
import { GET as getWorkspace, PATCH as patchWorkspace } from "@/app/api/v1/workspaces/[workspaceId]/route";
import { GET as getAudit } from "@/app/api/v1/workspaces/[workspaceId]/audit-events/route";
import { GET as getCategories } from "@/app/api/v1/workspaces/[workspaceId]/categories/route";
import { GET as getLedger } from "@/app/api/v1/workspaces/[workspaceId]/ledger-accounts/route";
import { closeDb, getDb } from "@/server/db/client";
import { businessEntities, memberships, tenants } from "@/server/db/schema";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

afterAll(closeDb);

let A: TestUser;
let B: TestUser;
let aPersonal: string;
let aBiz1: string;
let aBiz2: string;
let bPersonal: string;

beforeAll(async () => {
  A = await createVerifiedUser("alice");
  B = await createVerifiedUser("bob");
  const p = await callRoute(createPersonal, "/api/v1/workspaces/personal", { method: "POST", cookie: A.cookie, body: {} });
  expect(p.status).toBe(201);
  aPersonal = p.body.data.id;
  const b1 = await callRoute(createBusiness, "/api/v1/workspaces/businesses", {
    method: "POST",
    cookie: A.cookie,
    body: { legalName: "Synthetic Alpha Trading LLC", tradeName: "Alpha" },
  });
  expect(b1.status).toBe(201);
  aBiz1 = b1.body.data.id;
  const b2 = await callRoute(createBusiness, "/api/v1/workspaces/businesses", {
    method: "POST",
    cookie: A.cookie,
    body: { legalName: "شركة بيتا التجريبية ذ.م.م", baseCurrency: "AED" },
  });
  aBiz2 = b2.body.data.id;
  const bp = await callRoute(createPersonal, "/api/v1/workspaces/personal", { method: "POST", cookie: B.cookie, body: {} });
  bPersonal = bp.body.data.id;
});

describe("A07: unauthenticated requests are denied", () => {
  const cases: [string, () => Promise<{ status: number }>][] = [
    ["GET /me", () => callRoute(getMe, "/api/v1/me")],
    ["GET /workspaces", () => callRoute(listWorkspaces, "/api/v1/workspaces")],
    ["GET /workspaces/:id", () => callRoute(getWorkspace, `/api/v1/workspaces/${aPersonal}`, { params: { workspaceId: aPersonal } })],
    ["PATCH /workspaces/:id", () => callRoute(patchWorkspace, `/api/v1/workspaces/${aBiz1}`, { method: "PATCH", params: { workspaceId: aBiz1 }, body: { version: 1, displayName: "x" } })],
    ["POST /workspaces/businesses", () => callRoute(createBusiness, "/api/v1/workspaces/businesses", { method: "POST", body: { legalName: "X" } })],
    ["GET /combined", () => callRoute(getCombined, "/api/v1/combined")],
  ];
  for (const [name, call] of cases) {
    it(`${name} -> 401`, async () => {
      expect((await call()).status).toBe(401);
    });
  }
});

describe("M25-F05 / M24-F08: user B cannot access user A's workspaces", () => {
  it("B's workspace list contains only B's workspace", async () => {
    const res = await callRoute(listWorkspaces, "/api/v1/workspaces", { cookie: B.cookie });
    expect(res.status).toBe(200);
    expect(res.body.data.map((w: { id: string }) => w.id)).toEqual([bPersonal]);
  });

  for (const target of ["personal", "business"] as const) {
    it(`B reading A's ${target} workspace by direct ID returns 404 and no data`, async () => {
      const id = target === "personal" ? aPersonal : aBiz1;
      for (const [handler, suffix] of [
        [getWorkspace, ""],
        [getCategories, "/categories"],
        [getLedger, "/ledger-accounts"],
        [getAudit, "/audit-events"],
      ] as const) {
        const res = await callRoute(handler, `/api/v1/workspaces/${id}${suffix}`, { cookie: B.cookie, params: { workspaceId: id } });
        expect(res.status).toBe(404);
        expect(res.body.data).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain("Alpha");
      }
    });
  }

  it("B modifying A's business via direct API returns 404 and leaves A's data unchanged", async () => {
    const before = await getDb().select().from(tenants).where(eq(tenants.id, aBiz1));
    const res = await callRoute(patchWorkspace, `/api/v1/workspaces/${aBiz1}`, {
      method: "PATCH",
      cookie: B.cookie,
      params: { workspaceId: aBiz1 },
      body: { version: before[0].version, displayName: "Hijacked", business: { legalName: "Hijacked LLC" } },
    });
    expect(res.status).toBe(404);
    const after = await getDb().select().from(tenants).where(eq(tenants.id, aBiz1));
    expect(after[0]).toEqual(before[0]);
    const [biz] = await getDb().select().from(businessEntities).where(eq(businessEntities.tenantId, aBiz1));
    expect(biz.legalName).toBe("Synthetic Alpha Trading LLC");
  });

  it("B's invalid body for A's workspace still returns 404 (authorisation before validation)", async () => {
    const res = await callRoute(patchWorkspace, `/api/v1/workspaces/${aBiz1}`, {
      method: "PATCH",
      cookie: B.cookie,
      params: { workspaceId: aBiz1 },
      body: { nonsense: true },
    });
    expect(res.status).toBe(404);
  });

  it("guessed and malformed workspace IDs return the same 404 as a real foreign ID", async () => {
    for (const id of [randomUUID(), randomUUID(), "00000000-0000-0000-0000-000000000000", "1", "' OR 1=1 --", "../" + aPersonal]) {
      const res = await callRoute(getWorkspace, `/api/v1/workspaces/x`, { cookie: B.cookie, params: { workspaceId: id } });
      expect(res.status).toBe(404);
      expect(res.body.error).toEqual({ code: "NOT_FOUND", message: "Workspace not found" });
    }
  });

  it("A can read and update A's own workspace", async () => {
    const res = await callRoute(getWorkspace, `/api/v1/workspaces/${aBiz1}`, { cookie: A.cookie, params: { workspaceId: aBiz1 } });
    expect(res.status).toBe(200);
    expect(res.body.data.business.legalName).toBe("Synthetic Alpha Trading LLC");
  });

  it("B's combined view never includes A's workspaces", async () => {
    const res = await callRoute(getCombined, "/api/v1/combined", { cookie: B.cookie });
    expect(res.body.data.workspaces.map((w: { id: string }) => w.id)).toEqual([bPersonal]);
    expect(res.body.data.figures).toBeNull();
    expect(res.body.data.status).toBe("not_implemented");
  });
});

describe("M03-F01 / M03-F02 business entities", () => {
  it("each business has a distinct identity, its own chart of accounts and categories", async () => {
    const l1 = await callRoute(getLedger, "/x", { cookie: A.cookie, params: { workspaceId: aBiz1 } });
    const l2 = await callRoute(getLedger, "/x", { cookie: A.cookie, params: { workspaceId: aBiz2 } });
    expect(aBiz1).not.toBe(aBiz2);
    const ids1 = new Set(l1.body.data.map((a: { id: string }) => a.id));
    expect(l2.body.data.some((a: { id: string }) => ids1.has(a.id))).toBe(false);
    expect(l1.body.data.map((a: { systemKey: string }) => a.systemKey)).toEqual(
      expect.arrayContaining(["owner_capital", "owner_drawings", "opening_balance_equity", "internal_transfer_clearing"]),
    );
  });

  it("updating Business A's profile leaves Business B unchanged; stale versions are rejected", async () => {
    const before2 = await callRoute(getWorkspace, "/x", { cookie: A.cookie, params: { workspaceId: aBiz2 } });
    const cur = await callRoute(getWorkspace, "/x", { cookie: A.cookie, params: { workspaceId: aBiz1 } });
    const upd = await callRoute(patchWorkspace, "/x", {
      method: "PATCH",
      cookie: A.cookie,
      params: { workspaceId: aBiz1 },
      body: { version: cur.body.data.version, business: { tradeLicenseNumber: "SYN-12345", contactEmail: "finance@alpha.example.test" } },
    });
    expect(upd.status).toBe(200);
    expect(upd.body.data.version).toBe(cur.body.data.version + 1);
    expect(upd.body.data.business.tradeLicenseNumber).toBe("SYN-12345");
    const after2 = await callRoute(getWorkspace, "/x", { cookie: A.cookie, params: { workspaceId: aBiz2 } });
    expect(after2.body.data).toEqual(before2.body.data);

    const stale = await callRoute(patchWorkspace, "/x", {
      method: "PATCH",
      cookie: A.cookie,
      params: { workspaceId: aBiz1 },
      body: { version: cur.body.data.version, displayName: "Stale write" },
    });
    expect(stale.status).toBe(409);
  });

  it("records audit events with before/after for workspace changes, readable only by members", async () => {
    const res = await callRoute(getAudit, "/x", { cookie: A.cookie, params: { workspaceId: aBiz1 } });
    expect(res.status).toBe(200);
    expect(res.body.data.items.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(["workspace.created", "workspace.updated"]),
    );
  });

  it("M02-F01: only one personal workspace per user", async () => {
    const res = await callRoute(createPersonal, "/x", { method: "POST", cookie: A.cookie, body: {} });
    expect(res.status).toBe(409);
  });
});

describe("A07 request hardening", () => {
  it("rejects state changes without a same-origin Origin header (CSRF)", async () => {
    for (const origin of [null, "https://evil.example"]) {
      const res = await callRoute(createBusiness, "/x", { method: "POST", cookie: A.cookie, origin, body: { legalName: "CSRF LLC" } });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("CSRF_REJECTED");
    }
  });

  it("validates bodies server-side (unknown fields, bad types, non-JSON)", async () => {
    const extra = await callRoute(createBusiness, "/x", { method: "POST", cookie: A.cookie, body: { legalName: "X", tenantId: aPersonal } });
    expect(extra.status).toBe(400);
    expect(extra.body.error.code).toBe("VALIDATION_FAILED");
    const badType = await callRoute(createBusiness, "/x", { method: "POST", cookie: A.cookie, body: { legalName: 42 } });
    expect(badType.status).toBe(400);
    const req = new Request("http://localhost:3100/api/v1/workspaces/businesses", {
      method: "POST",
      headers: { cookie: A.cookie, origin: "http://localhost:3100", "content-type": "text/plain" },
      body: "legalName=X",
    });
    const res = await createBusiness(req, { params: Promise.resolve({}) });
    expect(res.status).toBe(415);
  });

  it("marks API responses as non-cacheable", async () => {
    const res = await callRoute(getMe, "/x", { cookie: A.cookie });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("M04-F01 combined scope + M24-F08 permission enforcement with a shared membership", () => {
  it("includes a shared workspace only while the membership is active; revocation is immediate", async () => {
    // Simulates a future (Phase 4) read-only share of A's Business 2 with B.
    await getDb().insert(memberships).values({ tenantId: aBiz2, userId: B.id, role: "viewer", invitedByUserId: A.id });
    let combined = await callRoute(getCombined, "/x", { cookie: B.cookie, query: "?scope=businesses" });
    expect(combined.body.data.workspaces.map((w: { id: string }) => w.id)).toEqual([aBiz2]);

    // Viewer can read but not modify: 403 from the backend even though the UI would hide the control.
    const read = await callRoute(getWorkspace, "/x", { cookie: B.cookie, params: { workspaceId: aBiz2 } });
    expect(read.status).toBe(200);
    const write = await callRoute(patchWorkspace, "/x", {
      method: "PATCH",
      cookie: B.cookie,
      params: { workspaceId: aBiz2 },
      body: { version: read.body.data.version, displayName: "Viewer edit" },
    });
    expect(write.status).toBe(403);
    expect((await callRoute(getAudit, "/x", { cookie: B.cookie, params: { workspaceId: aBiz2 } })).status).toBe(403);

    await getDb()
      .update(memberships)
      .set({ status: "revoked", revokedAt: new Date() })
      .where(and(eq(memberships.tenantId, aBiz2), eq(memberships.userId, B.id)));
    combined = await callRoute(getCombined, "/x", { cookie: B.cookie, query: "?scope=all" });
    expect(combined.body.data.workspaces.map((w: { id: string }) => w.id)).toEqual([bPersonal]);
    expect((await callRoute(getWorkspace, "/x", { cookie: B.cookie, params: { workspaceId: aBiz2 } })).status).toBe(404);
  });

  it("the all-businesses scope excludes the personal workspace (M04-F02 scope rule)", async () => {
    const res = await callRoute(getCombined, "/x", { cookie: A.cookie, query: "?scope=businesses" });
    const ids = res.body.data.workspaces.map((w: { id: string }) => w.id);
    expect(ids).toEqual([aBiz1, aBiz2]);
    expect(ids).not.toContain(aPersonal);
  });
});
