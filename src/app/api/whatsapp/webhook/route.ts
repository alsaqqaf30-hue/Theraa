import { getEnv } from "@/server/env";
import { handleWebhook } from "@/server/services/whatsapp";

/**
 * Meta WhatsApp Cloud API webhook. Not session-authenticated: every POST must
 * carry a valid X-Hub-Signature-256 over the raw body. GET answers Meta's
 * subscription challenge only with the configured verify token.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = getEnv().WHATSAPP_VERIFY_TOKEN;
  if (token && url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === token) {
    return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("forbidden", { status: 403 });
}

export async function POST(request: Request) {
  const raw = await request.text();
  const { status } = await handleWebhook(raw, request.headers.get("x-hub-signature-256"));
  return new Response(status === 200 ? "ok" : "rejected", { status, headers: { "cache-control": "no-store" } });
}
