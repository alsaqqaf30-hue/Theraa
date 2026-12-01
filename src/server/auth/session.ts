import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { emailNotVerified, unauthenticated } from "../errors";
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
