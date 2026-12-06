/**
 * Development seed. SYNTHETIC DATA ONLY: example.test addresses, fictional
 * names, no balances or transactions. Refuses to run when APP_ENV=production.
 *
 * Creates (idempotently):
 *   - demo.owner@example.test   personal workspace + "Synthetic Demo Trading LLC"
 *   - demo.other@example.test   personal workspace (for isolation checks)
 * Reference currencies come from migration 0002, not from this script.
 *
 * Usage: SEED_DEMO_PASSWORD='choose-a-local-password' pnpm db:seed
 */
import "dotenv/config";
import { eq } from "drizzle-orm";
import { getAuth } from "../src/server/auth/auth";
import { closeDb, getDb } from "../src/server/db/client";
import { currencies, users } from "../src/server/db/schema";
import { getEnv } from "../src/server/env";
import { createBusinessWorkspace, createPersonalWorkspace, listWorkspacesForUser } from "../src/server/services/workspaces";

const DEMO = [
  { email: "demo.owner@example.test", name: "Demo Owner | مالك تجريبي", business: "Synthetic Demo Trading LLC" },
  { email: "demo.other@example.test", name: "Demo Other | مستخدم آخر", business: null },
];

async function ensureUser(email: string, name: string, password: string) {
  const db = getDb();
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) return existing.id;
  const res = await getAuth().api.signUpEmail({ body: { email, password, name } });
  // Seed-only shortcut: demo accounts are marked verified so they can sign in locally.
  await db.update(users).set({ emailVerified: true }).where(eq(users.id, res.user.id));
  return res.user.id;
}

async function main() {
  const env = getEnv();
  if (env.APP_ENV === "production" && process.env.ALLOW_DEMO_SEED !== "true") throw new Error("Refusing to seed demo data when APP_ENV=production (set ALLOW_DEMO_SEED=true only on a demo-only test deployment)");
  const password = process.env.SEED_DEMO_PASSWORD;
  if (!password || password.length < 10) throw new Error("Set SEED_DEMO_PASSWORD (10+ characters) to seed demo users");

  const db = getDb();
  const ref = await db.select({ code: currencies.code }).from(currencies).limit(1);
  if (ref.length === 0) throw new Error("Reference currencies missing: run `pnpm db:migrate` first");

  for (const d of DEMO) {
    const userId = await ensureUser(d.email, d.name, password);
    const ws = await listWorkspacesForUser(userId);
    if (!ws.some((w) => w.kind === "personal")) {
      await createPersonalWorkspace({ userId, displayName: d.name }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 });
    }
    if (d.business && !ws.some((w) => w.kind === "business")) {
      await createBusinessWorkspace(
        { userId, displayName: d.name },
        { legalName: d.business, tradeName: null, baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" },
      );
    }
    const after = await listWorkspacesForUser(userId);
    console.log(`seeded ${d.email}: ${after.map((w) => `${w.kind}:${w.displayName}`).join(", ")}`);
  }
}

main()
  .catch((err) => {
    console.error("Seed failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
    // Exit explicitly: background timers (auth/rate-limit) would otherwise keep a CI build step hanging.
    process.exit(process.exitCode ?? 0);
  });
