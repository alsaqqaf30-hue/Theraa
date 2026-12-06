import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

/**
 * 1. Optional site-wide password for test deployments: when SITE_PASSWORD is
 *    set, every request needs HTTP Basic auth (any username, that password).
 *    WhatsApp/Twilio webhooks and the cron route are exempt: they verify their
 *    own signature or bearer secret.
 * 2. Optimistic redirect only: if there is no session cookie at all, send the
 *    visitor to /login before rendering. Real authentication and authorisation
 *    happen server-side in every page (requirePageSession) and API route.
 */
export function proxy(request: NextRequest) {
  const sitePassword = process.env.SITE_PASSWORD;
  const path = request.nextUrl.pathname; // excludes basePath
  // Provider callbacks verify their own signatures / bearer secret.
  const exempt = path.startsWith("/api/whatsapp/") || path.startsWith("/api/calls/") || path.startsWith("/api/cron/");
  if (sitePassword && !exempt) {
    if (!basicAuthOk(request.headers.get("authorization"), sitePassword)) {
      return new NextResponse("Authentication required / مطلوب كلمة المرور", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="THARAA test", charset="UTF-8"', "Cache-Control": "no-store" },
      });
    }
  }

  if (path === "/app" || path.startsWith("/app/")) {
    const cookie = getSessionCookie(request, { cookiePrefix: "tharaa" });
    if (!cookie) {
      const url = request.nextUrl.clone(); // keeps basePath
      url.pathname = "/login";
      url.search = "";
      url.searchParams.set("next", path);
      return NextResponse.redirect(url);
    }
  }
  return NextResponse.next();
}

function basicAuthOk(header: string | null, password: string): boolean {
  if (!header?.startsWith("Basic ")) return false;
  let decoded: string;
  try {
    decoded = atob(header.slice(6).trim());
  } catch {
    return false;
  }
  const given = decoded.slice(decoded.indexOf(":") + 1);
  // Constant-time-ish comparison
  if (given.length !== password.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ password.charCodeAt(i);
  return diff === 0;
}

export const config = {
  // "/" listed on its own: the bare base-path root ("/thraa") is not matched by the pattern below.
  matcher: ["/", "/((?!_next/static|_next/image).*)"],
};
