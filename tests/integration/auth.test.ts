import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { GET as getMe } from "@/app/api/v1/me/route";
import { closeDb, getDb } from "@/server/db/client";
import { auditEvents, authIdentities, userProfiles } from "@/server/db/schema";
import { callRoute } from "../helpers/api";
import { callAuth, createVerifiedUser, latestMail, sessionCookieFrom, signIn, signUp, verifyEmail } from "../helpers/users";

afterAll(closeDb);

describe("M25-F01 registration and sign-in (A02)", () => {
  it("does not grant a session to an unverified user", async () => {
    const u = await signUp("unverified");
    const res = await signIn(u.email, u.password);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("EMAIL_NOT_VERIFIED");
    expect(res.headers.getSetCookie().some((c) => c.includes("session_token="))).toBe(false);
  });

  it("verifies the email through the emailed single-use link, then signs in", async () => {
    const u = await signUp("verify");
    await verifyEmail(u.email);
    const res = await signIn(u.email, u.password);
    expect(res.status).toBe(200);
    const cookie = res.headers.getSetCookie().find((c) => c.includes("session_token="))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Max-Age=604800/);
  });

  it("stores a salted password hash, never the password", async () => {
    const u = await signUp("hash", "Synthetic-Pass-Unique-987");
    const rows = await getDb().select().from(authIdentities).where(eq(authIdentities.userId, u.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].providerId).toBe("credential");
    expect(rows[0].password).toBeTruthy();
    expect(rows[0].password).not.toContain("Synthetic-Pass-Unique-987");
    expect(rows[0].password!.length).toBeGreaterThan(60);
  });

  it("creates a persistent user profile with AED / Asia/Dubai / Arabic defaults and an audit event", async () => {
    const u = await signUp("profile");
    const [p] = await getDb().select().from(userProfiles).where(eq(userProfiles.userId, u.id));
    expect(p).toMatchObject({ locale: "ar", timezone: "Asia/Dubai", defaultCurrency: "AED", theme: "system" });
    const events = await getDb().select().from(auditEvents).where(eq(auditEvents.actorUserId, u.id));
    expect(events.map((e) => e.action)).toContain("user.registered");
  });

  it("rejects wrong passwords and weak passwords with clear errors", async () => {
    const u = await createVerifiedUser("wrongpw");
    const bad = await signIn(u.email, "not-the-password");
    expect(bad.status).toBe(401);
    const weak = await callAuth("/sign-up/email", {
      method: "POST",
      body: JSON.stringify({ email: "weak@example.test", password: "short", name: "Weak" }),
    });
    expect(weak.status).toBe(400);
    expect((await weak.json()).code).toBe("PASSWORD_TOO_SHORT");
  });

  it("M25-F06: sign-out invalidates the session for subsequent API requests", async () => {
    const u = await createVerifiedUser("signout");
    expect((await callRoute(getMe, "/api/v1/me", { cookie: u.cookie })).status).toBe(200);
    const out = await callAuth("/sign-out", { method: "POST", headers: { cookie: u.cookie }, body: "{}" });
    expect(out.status).toBe(200);
    expect((await callRoute(getMe, "/api/v1/me", { cookie: u.cookie })).status).toBe(401);
  });

  it("rejects a forged / random session cookie", async () => {
    const res = await callRoute(getMe, "/api/v1/me", { cookie: "tharaa.session_token=forged.value" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("M25-F02 foundation: password reset tokens work once and cannot be reused", async () => {
    const u = await createVerifiedUser("reset");
    const req = await callAuth("/request-password-reset", {
      method: "POST",
      body: JSON.stringify({ email: u.email, redirectTo: "/reset-password" }),
    });
    expect(req.status).toBe(200);
    const mail = await latestMail(u.email, "reset-password");
    const token = new URL(mail.actionUrl).pathname.split("/").pop()!;
    const reset = (password: string) =>
      callAuth("/reset-password", { method: "POST", body: JSON.stringify({ token, newPassword: password }) });
    expect((await reset("Brand-New-Pass-456")).status).toBe(200);
    expect((await reset("Another-Pass-789")).status).toBe(400);
    expect((await signIn(u.email, u.password)).status).toBe(401);
    const ok = await signIn(u.email, "Brand-New-Pass-456");
    expect(ok.status).toBe(200);
    // Old sessions were revoked on reset
    expect((await callRoute(getMe, "/api/v1/me", { cookie: u.cookie })).status).toBe(401);
    expect((await callRoute(getMe, "/api/v1/me", { cookie: sessionCookieFrom(ok) })).status).toBe(200);
  });
});
