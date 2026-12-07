import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { getEnv } from "@/server/env";
import { AppError, validationFailed } from "../errors";

/**
 * Word-for-word transcription of an image or PDF by the Claude vision model (provider-gated by
 * ANTHROPIC_API_KEY). The file is sent once and never stored. Deterministic readers then work on the text,
 * so the model never decides amounts on its own.
 */
export type MediaType = "image/png" | "image/jpeg" | "image/webp" | "application/pdf";
export type Transcribe = (dataBase64: string, mediaType: MediaType) => Promise<string>;

let client: Anthropic | null = null;
export function visionTranscriber(prompt: string): Transcribe | null {
  const key = getEnv().ANTHROPIC_API_KEY;
  if (!key) return null;
  client ??= new Anthropic({ apiKey: key, maxRetries: 1, timeout: 90_000 });
  const c = client;
  return async (data, mediaType) => {
    const file =
      mediaType === "application/pdf"
        ? ({ type: "document", source: { type: "base64", media_type: "application/pdf", data } } as const)
        : ({ type: "image", source: { type: "base64", media_type: mediaType, data } } as const);
    const res = await c.messages.create({ model: getEnv().AI_MODEL, max_tokens: 4000, messages: [{ role: "user", content: [file, { type: "text", text: prompt }] }] });
    return res.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
  };
}

/** Checks size and the file signature so a renamed file is refused before anything is sent. */
export function checkFile(base64: string, mediaType: MediaType, maxBytes: number, path = "fileBase64") {
  const bytes = Buffer.from(base64 ?? "", "base64");
  const invalid = (message: string, code: string) => validationFailed([{ path: [path], message, code }]);
  if (!bytes.length) throw invalid("Choose a file", "required");
  if (bytes.length > maxBytes) throw invalid(`Files up to ${Math.round(maxBytes / 1024 / 1024)} MB`, "too_big");
  const magic = bytes.subarray(0, 12).toString("hex");
  const ok =
    (mediaType === "image/png" && magic.startsWith("89504e47")) ||
    (mediaType === "image/jpeg" && magic.startsWith("ffd8ff")) ||
    (mediaType === "image/webp" && magic.startsWith("52494646") && magic.endsWith("57454250")) ||
    (mediaType === "application/pdf" && magic.startsWith("255044462d"));
  if (!ok) throw invalid("The file does not match its type (PNG, JPEG, WebP or PDF)", "bad_file");
}

export async function runTranscriber(t: Transcribe | null, data: string, mediaType: MediaType, what: string) {
  if (!t) throw new AppError("UNAVAILABLE", 503, `${what} reading is not configured on this server (ANTHROPIC_API_KEY). Type or paste the text instead.`);
  try {
    return await t(data, mediaType);
  } catch {
    throw new AppError("UNAVAILABLE", 503, `The ${what.toLowerCase()} could not be read right now. Type or paste the text instead.`);
  }
}
