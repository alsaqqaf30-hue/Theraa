import { callbackUrl, verifyTwilio } from "@/server/services/calls";

/** Reads Twilio's form POST and verifies X-Twilio-Signature against the public callback URL. */
export async function twilioRequest(request: Request, path: string) {
  const url = new URL(request.url);
  const s = url.searchParams.get("s") ?? "";
  const form = await request.formData();
  const params: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") params[k] = v;
  const ok = /^[0-9a-f-]{36}$/.test(s) && verifyTwilio(callbackUrl(path, { s }), params, request.headers.get("x-twilio-signature"));
  return { ok, sessionId: s, params };
}

export const twiml = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" } });
export const rejected = () => new Response("forbidden", { status: 403 });
