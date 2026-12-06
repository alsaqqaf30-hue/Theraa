import { toNextJsHandler } from "better-auth/next-js";
import { BASE_PATH } from "@/lib/base-path";
import { getAuth } from "@/server/auth/auth";

// Better Auth endpoints: /api/auth/sign-up/email, /sign-in/email, /sign-out,
// /verify-email, /request-password-reset, /reset-password, /get-session, ...
//
// When the app runs under a Next basePath (e.g. /thraa), route handlers see the
// URL without it, while Better Auth's router expects its full public path
// (`${BASE_PATH}/api/auth/...`, so links it generates are correct). Re-add it.
function withPublicPath(request: Request): Request {
  if (!BASE_PATH) return request;
  const url = new URL(request.url);
  if (url.pathname.startsWith(`${BASE_PATH}/`)) return request;
  url.pathname = `${BASE_PATH}${url.pathname}`;
  return new Request(url, request);
}

export async function GET(request: Request) {
  return toNextJsHandler(getAuth()).GET(withPublicPath(request));
}

export async function POST(request: Request) {
  return toNextJsHandler(getAuth()).POST(withPublicPath(request));
}
