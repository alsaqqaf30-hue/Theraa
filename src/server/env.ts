import "server-only";
import { z } from "zod";

/**
 * Server-side environment, validated once on first use. Secrets are only read
 * here and never exposed to client bundles (no NEXT_PUBLIC_ prefix).
 *
 * APP_ENV is the deployment boundary (development / test / production) and is
 * deliberately separate from NODE_ENV, which `next start` always sets to
 * "production" even for local end-to-end runs.
 */
const schema = z
  .object({
    APP_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().url(),
    BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),
    BETTER_AUTH_URL: z.string().url(),
    /** Extra exact origins allowed for auth and API writes (comma-separated), e.g. the apex and www host of a test domain. */
    EXTRA_TRUSTED_ORIGINS: z
      .string()
      .default("")
      .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean).map((s) => new URL(s).origin)),
    MAIL_TRANSPORT: z.enum(["dev-outbox", "disabled"]).default("disabled"),
    DEV_OUTBOX_DIR: z.string().default(".dev-outbox"),
    /** Local app only: show the dev outbox at /local-mail so sign-up links can be opened without an email provider. */
    LOCAL_MAILBOX: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    // ---- Phase 5 channels. Everything outbound is OFF by default. ----
    /** simulation: no Meta account, events come from the in-app simulator ("محاكاة فقط"). live: real Cloud API webhook. */
    WHATSAPP_MODE: z.enum(["simulation", "live"]).default("simulation"),
    WHATSAPP_APP_SECRET: z.string().min(16).optional(),
    WHATSAPP_VERIFY_TOKEN: z.string().min(16).optional(),
    WHATSAPP_ACCESS_TOKEN: z.string().min(20).optional(),
    WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d{5,20}$/).optional(),
    WHATSAPP_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v24.0"),
    WHATSAPP_TEMPLATE_LANG: z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/).default("ar"),
    WHATSAPP_REMINDER_TEMPLATE: z.string().min(1).optional(),
    /** Neutral approved template ("لديك تنبيه جديد في ثراء") for alerts/summaries outside the 24h window. */
    WHATSAPP_NOTICE_TEMPLATE: z.string().min(1).optional(),
    WHATSAPP_SEND_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
    /** Comma-separated E.164 numbers that may receive live messages/calls while testing. */
    CHANNEL_TEST_ALLOWLIST: z.string().default(""),
    /** false (default): live WhatsApp sends and calls reach ONLY CHANNEL_TEST_ALLOWLIST numbers. true: every verified user (launch). */
    CHANNEL_OPEN_TO_ALL: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
    CALLS_MODE: z.enum(["simulation", "live"]).default("simulation"),
    CALLS_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
    // ---- AI agent (Anthropic). Without a key the deterministic assistant answers instead. ----
    ANTHROPIC_API_KEY: z.string().min(20).optional(),
    AI_MODEL: z.string().regex(/^[a-z0-9.-]+$/).default("claude-opus-5-5"),
    AI_EFFORT: z.enum(["low", "medium", "high"]).default("medium"),
    AI_DAILY_REQUEST_LIMIT: z.coerce.number().int().min(1).max(10_000).default(60),
    // ---- Speech-to-text for WhatsApp voice notes and call answers (OpenAI audio API) ----
    OPENAI_API_KEY: z.string().min(20).optional(),
    STT_MODEL: z.string().regex(/^[a-z0-9.-]+$/).default("whisper-1"),
    // ---- Web Push (VAPID keys: `pnpm push:keys`) ----
    VAPID_PUBLIC_KEY: z.string().min(40).optional(),
    VAPID_PRIVATE_KEY: z.string().min(20).optional(),
    VAPID_SUBJECT: z.string().regex(/^(mailto:|https:\/\/)/).default("mailto:support@example.test"),
    // ---- Reminder calls (Twilio Programmable Voice) ----
    TWILIO_ACCOUNT_SID: z.string().regex(/^AC[0-9a-f]{32}$/).optional(),
    TWILIO_AUTH_TOKEN: z.string().min(16).optional(),
    TWILIO_FROM_NUMBER: z.string().regex(/^\+[1-9]\d{7,14}$/).optional(),
    /** Public https origin + base path Twilio calls back (defaults to BETTER_AUTH_URL + NEXT_PUBLIC_BASE_PATH). */
    PUBLIC_APP_URL: z.string().url().optional(),
    /** Shared secret for the hosted scheduler (Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`). */
    CRON_SECRET: z.string().min(16).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.APP_ENV === "production" && env.MAIL_TRANSPORT === "dev-outbox") {
      ctx.addIssue({
        code: "custom",
        path: ["MAIL_TRANSPORT"],
        message: "The local dev outbox mail transport is not allowed when APP_ENV=production",
      });
    }
    if (env.LOCAL_MAILBOX && (env.APP_ENV === "production" || env.MAIL_TRANSPORT !== "dev-outbox")) {
      ctx.addIssue({ code: "custom", path: ["LOCAL_MAILBOX"], message: "LOCAL_MAILBOX is for the local app only (dev-outbox transport, not production)" });
    }
    if (env.WHATSAPP_MODE === "live" && (!env.WHATSAPP_APP_SECRET || !env.WHATSAPP_VERIFY_TOKEN)) {
      ctx.addIssue({ code: "custom", path: ["WHATSAPP_MODE"], message: "live mode requires WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN" });
    }
    if (env.APP_ENV === "production" && !env.BETTER_AUTH_URL.startsWith("https://")) {
      ctx.addIssue({
        code: "custom",
        path: ["BETTER_AUTH_URL"],
        message: "BETTER_AUTH_URL must use https in production",
      });
    }
  });

export type ServerEnv = z.infer<typeof schema>;

/** Origins allowed to make cookie-authenticated state changes. */
export function allowedOrigins(env: ServerEnv = getEnv()): string[] {
  return [new URL(env.BETTER_AUTH_URL).origin, ...env.EXTRA_TRUSTED_ORIGINS];
}

let cached: ServerEnv | undefined;

export function getEnv(): ServerEnv {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      // Never print values, only which variables are wrong.
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      throw new Error(`Invalid server environment:\n  ${issues.join("\n  ")}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** Tests only: re-read process.env on next getEnv(). */
export function resetEnvCache(): void {
  cached = undefined;
}

/** Public URL of the app including the base path, without a trailing slash (used for provider callbacks and push links). */
export function publicAppUrl(env: ServerEnv = getEnv()): string {
  if (env.PUBLIC_APP_URL) return env.PUBLIC_APP_URL.replace(/\/+$/, "");
  const base = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").trim().replace(/\/+$/, "");
  return `${new URL(env.BETTER_AUTH_URL).origin}${base && !base.startsWith("/") ? `/${base}` : base}`;
}

/** Which optional providers have their credentials set. Values are never returned. */
export function providerStatus(env: ServerEnv = getEnv()) {
  return {
    ai: !!env.ANTHROPIC_API_KEY,
    stt: !!env.OPENAI_API_KEY,
    push: !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
    whatsappLive: env.WHATSAPP_MODE === "live",
    whatsappSend: env.WHATSAPP_MODE === "live" && env.WHATSAPP_SEND_ENABLED && !!env.WHATSAPP_ACCESS_TOKEN && !!env.WHATSAPP_PHONE_NUMBER_ID,
    calls: env.CALLS_ENABLED && env.CALLS_MODE === "live" && !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER),
  };
}

/** Live sends/calls: allowlisted numbers only, unless CHANNEL_OPEN_TO_ALL=true. */
export function channelNumberAllowed(phone: string): boolean {
  return getEnv().CHANNEL_OPEN_TO_ALL || allowlistedNumbers().has(phone);
}

export function allowlistedNumbers(): Set<string> {
  return new Set(getEnv().CHANNEL_TEST_ALLOWLIST.split(",").map((s) => s.trim()).filter(Boolean));
}
