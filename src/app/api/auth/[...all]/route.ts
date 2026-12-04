import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/server/auth/auth";

// Better Auth endpoints: /api/auth/sign-up/email, /sign-in/email, /sign-out,
// /verify-email, /request-password-reset, /reset-password, /get-session, ...
export async function GET(request: Request) {
  return toNextJsHandler(getAuth()).GET(request);
}

export async function POST(request: Request) {
  return toNextJsHandler(getAuth()).POST(request);
}
