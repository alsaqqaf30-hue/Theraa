import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { AppError, emailNotVerified, unauthenticated } from "../errors";
import { getAuth } from "./auth";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

export interface AuthSession {
  user: AuthUser;
  sessionId: string;
  expiresAt: Date;
  /** When this sign-in happened (after any two-step code). Used for step-up checks. */
  createdAt: Date;
  twoFactorEnabled: boolean;
}

/** Resolves the session from request headers (cookie). Returns null when absent/expired. */
export async function getSessionFromHeaders(h: Headers): Promise<AuthSession | null> {
  const result = await getAuth().api.getSession({ headers: h });
  if (!result) return null;
  return {
    user: {
      id: result.user.id,
      email: result.user.email,
      name: result.user.name,
      emailVerified: result.user.emailVerified,
    },
    sessionId: result.session.id,
    expiresAt: new Date(result.session.expiresAt),
    createdAt: new Date(result.session.createdAt),
    twoFactorEnabled: Boolean((result.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled),
  };
}

/** For API routes: authenticated AND verified user, else throws 401/403. */
export async function authenticateRequest(request: Request): Promise<AuthSession> {
  const session = await getSessionFromHeaders(request.headers);
  if (!session) throw unauthenticated();
  if (!session.user.emailVerified) throw emailNotVerified();
  return session;
}

/** For server components: per-request cached session lookup. */
export const getCurrentSession = cache(async (): Promise<AuthSession | null> => {
  return getSessionFromHeaders(await headers());
});

/** For protected pages: redirects to /login when there is no verified session. */
export async function requirePageSession(): Promise<AuthSession> {
  const session = await getCurrentSession();
  if (!session || !session.user.emailVerified) redirect("/login");
  return session;
}

/** Step-up window for sensitive actions (M25-F03): the sign-in must be this recent. */
export const STEP_UP_SECONDS = 15 * 60;

/**
 * M25-F03 step-up: sensitive actions (full data export, account deletion) need a sign-in from the last
 * 15 minutes. With two-step sign-in on, that sign-in already passed the authenticator code, so the step-up
 * is "password + code within 15 minutes"; otherwise "password within 15 minutes". Returns 403 REAUTH_REQUIRED.
 */
export function requireRecentSignIn(session: AuthSession, now: Date = new Date()): void {
  const age = (now.getTime() - session.createdAt.getTime()) / 1000;
  if (!(age >= 0 && age <= STEP_UP_SECONDS)) {
    throw new AppError("REAUTH_REQUIRED", 403, "Sign in again to confirm this action", { maxAgeSeconds: STEP_UP_SECONDS, twoFactor: session.twoFactorEnabled });
  }
}
