import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { getAuth } from "@/server/auth/auth";
import { TEST_BASE_URL, TEST_OUTBOX_DIR } from "./test-config";

export interface TestUser {
  id: string;
  email: string;
  password: string;
  name: string;
  cookie: string;
}

export const syntheticEmail = (label: string) => `${label}-${randomUUID().slice(0, 8)}@example.test`;

/** Finds the newest dev-outbox message for an address. */
export async function latestMail(to: string, kind: "verify-email" | "reset-password" | "workspace-invite" | "account-deletion") {
  const dir = path.resolve(TEST_OUTBOX_DIR);
  const files = (await readdir(dir)).sort().reverse();
  for (const f of files) {
    const mail = JSON.parse(await readFile(path.join(dir, f), "utf8"));
    if (mail.to === to && mail.kind === kind) return mail as { actionUrl: string; to: string; kind: string };
  }
  throw new Error(`No ${kind} mail found for ${to}`);
}

export async function callAuth(pathname: string, init: RequestInit & { method: "GET" | "POST" }) {
  const { GET, POST } = await import("@/app/api/auth/[...all]/route");
  const url = pathname.startsWith("http") ? pathname : `${TEST_BASE_URL}/api/auth${pathname}`;
  const req = new Request(url, {
    ...init,
    headers: { origin: TEST_BASE_URL, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  return init.method === "GET" ? GET(req) : POST(req);
}

export function sessionCookieFrom(res: Response): string {
  const cookies = res.headers.getSetCookie();
  const token = cookies.find((c) => c.includes("session_token="));
  if (!token) throw new Error(`No session cookie in response (status ${res.status})`);
  return token.split(";")[0];
}

export async function signUp(label = "user", password = "Synthetic-Pass-123") {
  const email = syntheticEmail(label);
  const name = `Test ${label}`;
  const res = await callAuth("/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email, password, name }),
  });
  if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
  const body = await res.json();
  return { id: body.user.id as string, email, password, name };
}

export async function verifyEmail(email: string) {
  const mail = await latestMail(email, "verify-email");
  const res = await callAuth(mail.actionUrl, { method: "GET" });
  if (![200, 302].includes(res.status)) throw new Error(`verify failed: ${res.status} ${await res.text()}`);
  return res;
}

export async function signIn(email: string, password: string) {
  return callAuth("/sign-in/email", { method: "POST", body: JSON.stringify({ email, password }) });
}

/** Registers, verifies via the emailed link, and signs in a synthetic user. */
export async function createVerifiedUser(label = "user"): Promise<TestUser> {
  const u = await signUp(label);
  await verifyEmail(u.email);
  const res = await signIn(u.email, u.password);
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
  return { ...u, cookie: sessionCookieFrom(res) };
}

export { getAuth };
