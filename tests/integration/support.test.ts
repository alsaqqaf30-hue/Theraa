import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GET as diagGet } from "@/app/api/v1/me/support/diagnostics/route";
import { GET as supportGet } from "@/app/api/v1/me/support/route";
import { closeDb, getDb } from "@/server/db/client";
import { callSessions, whatsappIdentities, whatsappOutboundMessages } from "@/server/db/schema";
import { resetEnvCache } from "@/server/env";
import { integrationHealth } from "@/server/services/support";
import { createPersonalWorkspace } from "@/server/services/workspaces";
import { callRoute } from "../helpers/api";
import { createVerifiedUser, type TestUser } from "../helpers/users";

const PHONE = "+971500000421"; // synthetic
let user: TestUser;
let identityId: string;

afterEach(() => {
  for (const k of ["WHATSAPP_MODE", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_SEND_ENABLED", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "CALLS_ENABLED", "CALLS_MODE"]) delete process.env[k];
  resetEnvCache();
});
afterAll(async () => {
  await getDb().delete(whatsappOutboundMessages).where(eq(whatsappOutboundMessages.identityId, identityId));
  await getDb().delete(whatsappIdentities).where(eq(whatsappIdentities.id, identityId));
  await getDb().delete(callSessions).where(eq(callSessions.userId, user.id));
  await closeDb();
});
beforeAll(async () => {
  user = await createVerifiedUser("support-user");
  await createPersonalWorkspace({ userId: user.id, displayName: "Support" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 });
  identityId = (await getDb().insert(whatsappIdentities).values({ userId: user.id, phoneE164: PHONE, verifiedAt: new Date() }).returning({ id: whatsappIdentities.id }))[0].id;
});

describe("M25-F24 support and integration health", () => {
  it("without keys every provider shows off/simulation and names the missing setting, never a value", async () => {
    const h = await integrationHealth(user.id);
    const by = Object.fromEntries(h.map((x) => [x.key, x]));
    expect(by.whatsapp.state).toBe("simulation");
    expect(by.calls.state).toBe("off");
    expect(by.push.missing).toEqual(["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"]);
    if (!process.env.ANTHROPIC_API_KEY) expect(by.ai).toMatchObject({ state: "off", missing: ["ANTHROPIC_API_KEY"] });
  });

  it("a failed live WhatsApp send shows its error code and a support reference", async () => {
    Object.assign(process.env, { WHATSAPP_MODE: "live", WHATSAPP_APP_SECRET: "x".repeat(32), WHATSAPP_VERIFY_TOKEN: "y".repeat(32), WHATSAPP_SEND_ENABLED: "true", WHATSAPP_ACCESS_TOKEN: "t".repeat(40), WHATSAPP_PHONE_NUMBER_ID: "1234567890" });
    resetEnvCache();
    const [row] = await getDb().insert(whatsappOutboundMessages).values({ identityId, purpose: "draft_preview", mode: "live", status: "failed", errorCode: "http_400_131026" }).returning();
    const wa = (await integrationHealth(user.id)).find((x) => x.key === "whatsapp")!;
    expect(wa).toMatchObject({ state: "error", mode: "live", lastError: { code: "http_400_131026", reference: row.id } });
    const r = await callRoute(supportGet, "/api/v1/me/support", { cookie: user.cookie });
    expect(r.status).toBe(200);
    const body = JSON.stringify(r.body);
    expect(body).not.toContain("t".repeat(40));
    expect(body).not.toContain(PHONE);
  });

  it("a failed call shows the provider code", async () => {
    Object.assign(process.env, { CALLS_ENABLED: "true", CALLS_MODE: "simulation" });
    resetEnvCache();
    await getDb().insert(callSessions).values({ userId: user.id, provider: "twilio", status: "failed", outcome: "http_401_20003" });
    const c = (await integrationHealth(user.id)).find((x) => x.key === "calls")!;
    expect(c.lastError?.code).toBe("http_401_20003");
  });

  it("the diagnostics bundle carries states and codes but no email, phone or keys", async () => {
    const r = await callRoute(diagGet, "/api/v1/me/support/diagnostics", { cookie: user.cookie });
    expect(r.status).toBe(200);
    const d = (r.body as { data: { workspaces: { count: number }; integrations: { key: string }[] } }).data;
    expect(d.workspaces.count).toBe(1);
    expect(d.integrations.map((i) => i.key)).toContain("whatsapp");
    const s = JSON.stringify(r.body);
    expect(s).not.toContain(user.email);
    expect(s).not.toContain(PHONE);
  });
});
