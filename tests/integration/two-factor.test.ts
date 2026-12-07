import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as exportGet } from "@/app/api/v1/me/export/route";
import { closeDb, getDb } from "@/server/db/client";
import { authTwoFactors, users } from "@/server/db/schema";
import { callRoute } from "../helpers/api";
import { totpFromUri } from "../helpers/totp";
import { callAuth, createVerifiedUser, signIn, type TestUser } from "../helpers/users";

let u: TestUser;
let uri: string;
let backup: string[];

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]);

afterAll(async () => {
  await closeDb();
});
beforeAll(async () => {
  u = await createVerifiedUser("mfa-user");
});

describe("M25-F03 two-step sign-in (authenticator app)", () => {
  it("enabling needs the password and is only switched on after a correct code", async () => {
    const bad = await callAuth("/two-factor/enable", { method: "POST", headers: { cookie: u.cookie }, body: JSON.stringify({ password: "wrong-password-1" }) });
    expect(bad.status).not.toBe(200);
    const res = await callAuth("/two-factor/enable", { method: "POST", headers: { cookie: u.cookie }, body: JSON.stringify({ password: u.password }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    uri = body.totpURI;
    backup = body.backupCodes;
    expect(uri).toMatch(/^otpauth:\/\/totp\//);
    expect(backup.length).toBeGreaterThanOrEqual(8);
    const [row] = await getDb().select().from(users).where(eq(users.id, u.id));
    expect(row.twoFactorEnabled).toBe(false);
    const [tf] = await getDb().select().from(authTwoFactors).where(eq(authTwoFactors.userId, u.id));
    expect(tf.secret).not.toContain(new URL(uri).searchParams.get("secret")!); // stored encrypted
    const v = await callAuth("/two-factor/verify-totp", { method: "POST", headers: { cookie: u.cookie }, body: JSON.stringify({ code: totpFromUri(uri) }) });
    expect(v.status).toBe(200);
    expect((await getDb().select().from(users).where(eq(users.id, u.id)))[0].twoFactorEnabled).toBe(true);
  });

  it("password alone no longer signs in; the code finishes the sign-in", async () => {
    const res = await signIn(u.email, u.password);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ twoFactorRedirect: true });
    const cookies = cookiesOf(res);
    expect(cookies.some((c) => c.includes("session_token=") && !/session_token=;|session_token=$/.test(c))).toBe(false);
    const pending = cookies.filter((c) => c.includes("two_factor")).join("; ");
    expect(pending).not.toBe("");
    const wrong = await callAuth("/two-factor/verify-totp", { method: "POST", headers: { cookie: pending }, body: JSON.stringify({ code: "000000" }) });
    expect(wrong.status).not.toBe(200);
    const ok = await callAuth("/two-factor/verify-totp", { method: "POST", headers: { cookie: pending }, body: JSON.stringify({ code: totpFromUri(uri) }) });
    expect(ok.status).toBe(200);
    const session = cookiesOf(ok).find((c) => c.includes("session_token="))!;
    const s = await callRoute(exportGet, "/api/v1/me/export", { cookie: session });
    expect(s.status).toBe(200);
    expect(s.body.data.stepUp).toMatchObject({ recent: true, twoFactor: true });
  });

  it("a backup code works once for a lost phone", async () => {
    const res = await signIn(u.email, u.password);
    const pending = cookiesOf(res).filter((c) => c.includes("two_factor")).join("; ");
    const ok = await callAuth("/two-factor/verify-backup-code", { method: "POST", headers: { cookie: pending }, body: JSON.stringify({ code: backup[0] }) });
    expect(ok.status).toBe(200);
    const res2 = await signIn(u.email, u.password);
    const pending2 = cookiesOf(res2).filter((c) => c.includes("two_factor")).join("; ");
    const again = await callAuth("/two-factor/verify-backup-code", { method: "POST", headers: { cookie: pending2 }, body: JSON.stringify({ code: backup[0] }) });
    expect(again.status).not.toBe(200);
  });
});
