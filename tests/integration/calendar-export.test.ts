import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as icsGet } from "@/app/api/v1/workspaces/[workspaceId]/calendar/export/route";
import { addDays, todayIn } from "@/lib/capture/parse";
import { resolveWorkspaceAccess, type WorkspaceContext } from "@/server/authz/workspace-access";
import { closeDb } from "@/server/db/client";
import { calendarIcs } from "@/server/services/calendar";
import { createCommitment } from "@/server/services/commitments";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { TEST_BASE_URL } from "../helpers/test-config";
import { createVerifiedUser, type TestUser } from "../helpers/users";

let user: TestUser;
let ws: string;
let ctx: WorkspaceContext;
let today: string;

afterAll(async () => {
  await closeDb();
});
beforeAll(async () => {
  user = await createVerifiedUser("ics-user");
  ws = (await createPersonalWorkspace({ userId: user.id, displayName: "ICS" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  ctx = (await resolveWorkspaceAccess(user.id, ws))!;
  today = todayIn("Asia/Dubai");
  await createCommitment(ctx, { kind: "expense", name: "إيجار الشقة", amount: "4500", currency: "AED", frequency: "monthly", startDate: addDays(today, 3) });
});

const get = (query: string) => icsGet(new Request(`${TEST_BASE_URL}/api/v1/workspaces/${ws}/calendar/export${query}`, { headers: { cookie: user.cookie } }), { params: Promise.resolve({ workspaceId: ws }) });

describe("M13-F08 calendar export", () => {
  it("needs explicit consent", async () => {
    const r = await get(`?from=${today}&to=${addDays(today, 40)}`);
    expect(r.status).toBe(400);
  });

  it("private export has neutral titles: no names, amounts or descriptions", async () => {
    const r = await get(`?from=${today}&to=${addDays(today, 40)}&consent=1`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/calendar");
    const body = await r.text();
    expect(body).toContain("SUMMARY:ثراء: دفعة مستحقة");
    expect(body).not.toContain("إيجار");
    expect(body).not.toContain("4500");
    expect(body).not.toContain("DESCRIPTION");
    expect((body.match(/BEGIN:VEVENT/g) ?? []).length).toBeGreaterThanOrEqual(1);
  });

  it("detailed export includes name and amount, with stable UIDs", async () => {
    const a = await calendarIcs(ctx, { from: today, to: addDays(today, 40), privacy: "detailed", consent: true }, new Date("2026-12-07T00:00:00Z"));
    const b = await calendarIcs(ctx, { from: today, to: addDays(today, 40), privacy: "detailed", consent: true }, new Date("2026-12-07T00:00:00Z"));
    expect(a.body).toContain("إيجار الشقة · 4500.00 AED");
    expect(a.body).toBe(b.body);
  });
});
