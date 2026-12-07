import "server-only";
import { getEnv } from "../env";

/**
 * Speech-to-text for WhatsApp voice notes (M11-F11). The audio is downloaded
 * from Meta with the WhatsApp token, sent to the OpenAI audio transcription
 * endpoint, and discarded: THARAA never stores audio. Returns null when the
 * provider is not configured or the download/transcription fails (the caller
 * then answers with the manual fallback).
 */
export async function transcribeAudio(mediaId: string, f: typeof fetch = fetch): Promise<string | null> {
  const env = getEnv();
  if (!env.OPENAI_API_KEY) return null;
  const m = await downloadWhatsAppMedia(mediaId, 16 * 1024 * 1024, f);
  if (!m) return null;
  const bytes = m.bytes;
  const info = { mime_type: m.mimeType };
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: info.mime_type ?? "audio/ogg" }), "voice.ogg");
  form.append("model", env.STT_MODEL);
  const res = await f("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${env.OPENAI_API_KEY}` }, body: form, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return null;
  const out = (await res.json()) as { text?: string };
  return out.text?.trim() || null;
}

/**
 * Downloads one inbound WhatsApp media item (live mode only, with the WhatsApp token). Used for voice notes
 * and for receipt / bank-alert photos (M11-F10). Nothing is stored; null when not configured, too big or failed.
 */
export async function downloadWhatsAppMedia(mediaId: string, maxBytes: number, f: typeof fetch = fetch): Promise<{ bytes: ArrayBuffer; mimeType: string } | null> {
  const env = getEnv();
  if (!env.WHATSAPP_ACCESS_TOKEN || env.WHATSAPP_MODE !== "live") return null;
  if (!/^[0-9A-Za-z_-]{1,64}$/.test(mediaId)) return null;
  const auth = { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}` };
  const meta = await f(`https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION}/${mediaId}`, { headers: auth, signal: AbortSignal.timeout(10_000) });
  if (!meta.ok) return null;
  const info = (await meta.json()) as { url?: string; mime_type?: string; file_size?: number };
  if (!info.url || (info.file_size ?? 0) > maxBytes) return null;
  const media = await f(info.url, { headers: auth, signal: AbortSignal.timeout(20_000) });
  if (!media.ok) return null;
  const bytes = await media.arrayBuffer();
  if (bytes.byteLength > maxBytes) return null;
  return { bytes, mimeType: info.mime_type ?? "application/octet-stream" };
}
