import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { passkey } from "@better-auth/passkey";
import { twoFactor } from "better-auth/plugins";
import { recordAudit } from "../audit/audit";
import { getDb } from "../db/client";
import { authIdentities, authPasskeys, authSessions, authTwoFactors, authVerifications, userProfiles, users } from "../db/schema";
import { BASE_PATH } from "@/lib/base-path";
import { allowedOrigins, getEnv } from "../env";
import { sendMail } from "../mail/mailer";

export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

function createAuth() {
  const env = getEnv();
  const db = getDb();
  return betterAuth({
    appName: "THARAA",
    // Origin only; the sub-path (if any) goes into basePath so routes match behind Next basePath.
    baseURL: new URL(env.BETTER_AUTH_URL).origin,
    basePath: `${BASE_PATH}/api/auth`,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: allowedOrigins(env),
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { users, authSessions, authIdentities, authVerifications, authPasskeys, authTwoFactors },
    }),
    user: { modelName: "users" },
    session: {
      modelName: "authSessions",
      expiresIn: SESSION_MAX_AGE_SECONDS,
      updateAge: 60 * 60 * 24, // refresh expiry at most daily
      freshAge: 60 * 15, // "fresh" window for future step-up checks (M25-F03)
    },
    account: { modelName: "authIdentities" },
    verification: { modelName: "authVerifications" },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true, // M25-F01: unverified users cannot sign in
      autoSignIn: false,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      resetPasswordTokenExpiresIn: 60 * 30,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await sendMail({
          to: user.email,
          kind: "reset-password",
          subject: "THARAA | ثراء — Reset your password / إعادة تعيين كلمة المرور",
          text: `Use this link within 30 minutes to reset your password:\n${url}`,
          actionUrl: url,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url }) => {
        await sendMail({
          to: user.email,
          kind: "verify-email",
          subject: "THARAA | ثراء — Verify your email / تأكيد البريد الإلكتروني",
          text: `Confirm your email address to activate your account:\n${url}`,
          actionUrl: url,
        });
      },
    },
    rateLimit: {
      // Disabled only for the automated test environment, which signs in many synthetic users quickly.
      enabled: env.APP_ENV !== "test",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 300, max: 3 },
        "/send-verification-email": { window: 300, max: 3 },
        "/two-factor/verify-totp": { window: 60, max: 5 },
        "/two-factor/verify-backup-code": { window: 60, max: 5 },
      },
    },
    advanced: {
      cookiePrefix: "tharaa",
      useSecureCookies: env.APP_ENV === "production",
      defaultCookieAttributes: { sameSite: "lax", httpOnly: true },
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await db
              .insert(userProfiles)
              .values({ userId: user.id, displayName: user.name })
              .onConflictDoNothing();
            await recordAudit(db, {
              actorUserId: user.id,
              action: "user.registered",
              entityType: "user",
              entityId: user.id,
            });
          },
        },
      },
      session: {
        create: {
          after: async (session) => {
            await recordAudit(db, {
              actorUserId: session.userId,
              action: "session.created",
              entityType: "session",
              entityId: session.id,
              request: { ipAddress: session.ipAddress, userAgent: session.userAgent },
            });
          },
        },
      },
    },
    plugins: [
      // M25-F04: WebAuthn passkeys as an extra sign-in method; email + password remains the fallback.
      passkey({ rpID: new URL(env.BETTER_AUTH_URL).hostname, rpName: "THARAA | ثراء", origin: allowedOrigins(env), schema: { passkey: { modelName: "authPasskeys" } } }),
      // M25-F03: authenticator-app codes after email + password; backup codes for a lost phone.
      // A passkey sign-in is already two factors (device + biometric/PIN), so it is not asked again.
      twoFactor({
        issuer: "THARAA | ثراء",
        schema: { twoFactor: { modelName: "authTwoFactors" } },
        accountLockout: { enabled: true, maxFailedAttempts: 5, durationSeconds: 15 * 60 },
      }),
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as unknown as { __tharaaAuth?: Auth };

/** Lazily constructed so `next build` does not need a database connection. */
export function getAuth(): Auth {
  if (!globalForAuth.__tharaaAuth) globalForAuth.__tharaaAuth = createAuth();
  return globalForAuth.__tharaaAuth;
}
