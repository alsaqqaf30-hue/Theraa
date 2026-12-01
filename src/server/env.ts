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
    MAIL_TRANSPORT: z.enum(["dev-outbox", "disabled"]).default("disabled"),
    DEV_OUTBOX_DIR: z.string().default(".dev-outbox"),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  })
  .superRefine((env, ctx) => {
    if (env.APP_ENV === "production" && env.MAIL_TRANSPORT === "dev-outbox") {
      ctx.addIssue({
        code: "custom",
        path: ["MAIL_TRANSPORT"],
        message: "The local dev outbox mail transport is not allowed when APP_ENV=production",
      });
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
