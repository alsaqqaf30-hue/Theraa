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
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    // ---- Phase 5 channels. Everything outbound is OFF by default. ----
    /** simulation: no Meta account, events come from the in-app simulator ("محاكاة فقط"). live: real Cloud API webhook. */
    WHATSAPP_MODE: z.enum(["simulation", "live"]).default("simulation"),
    WHATSAPP_APP_SECRET: z.string().min(16).optional(),
    WHATSAPP_VERIFY_TOKEN: z.string().min(16).optional(),
    WHATSAPP_ACCESS_TOKEN: z.string().min(20).optional(),
    WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d{5,20}$/).optional(),
    WHATSAPP_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v21.0"),
    WHATSAPP_REMINDER_TEMPLATE: z.string().min(1).optional(),
    WHATSAPP_SEND_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
    /** Comma-separated E.164 numbers that may receive live messages/calls while testing. */
    CHANNEL_TEST_ALLOWLIST: z.string().default(""),
    CALLS_MODE: z.enum(["simulation", "live"]).default("simulation"),
    CALLS_ENABLED: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  })
  .superRefine((env, ctx) => {
    if (env.APP_ENV === "production" && env.MAIL_TRANSPORT === "dev-outbox") {
      ctx.addIssue({
        code: "custom",
        path: ["MAIL_TRANSPORT"],
        message: "The local dev outbox mail transport is not allowed when APP_ENV=production",
      });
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

export function allowlistedNumbers(): Set<string> {
  return new Set(getEnv().CHANNEL_TEST_ALLOWLIST.split(",").map((s) => s.trim()).filter(Boolean));
}
