/**
 * Synthetic budget demo data (Phase 3 monthly category budget). SYNTHETIC
 * ONLY; refuses to run when APP_ENV=production. Run `pnpm db:seed` first.
 *
 * For demo.owner@example.test, in the CURRENT month (Asia/Dubai):
 *   personal workspace: expense category "البيت | Home",
 *     two POSTED expenses 180.00 and 320.00 AED, and one DRAFT of 999.00 AED
 *   business workspace: category "البيت | Home" with one POSTED 700.00 AED
 * The budget itself is NOT created here: create it in the UI (3,000 AED) and
 * the card should show spent 500.00 and remaining 2,500.00.
 *
 * Idempotent: re-running does not post the expenses twice.
 */
import "dotenv/config";
import { and, eq } from "drizzle-orm";
import { currentMonthIn } from "../src/lib/budget/status";
import { closeDb, getDb } from "../src/server/db/client";
import { categories, transactions, users } from "../src/server/db/schema";
import { getEnv } from "../src/server/env";
import { listWorkspacesForUser } from "../src/server/services/workspaces";
import { postSyntheticExpense } from "../tests/helpers/synthetic-ledger";

const MARK = "synthetic budget demo";

async function homeCategory(tenantId: string) {
  const db = getDb();
  const [found] = await db.select({ id: categories.id }).from(categories).where(and(eq(categories.tenantId, tenantId), eq(categories.nameAr, "البيت")));
  if (found) return found.id;
  const [c] = await db.insert(categories).values({ tenantId, kind: "expense", nameAr: "البيت", nameEn: "Home", sortOrder: -1 }).returning({ id: categories.id });
  return c.id;
}

async function main() {
  if (getEnv().APP_ENV === "production" && process.env.ALLOW_DEMO_SEED !== "true") throw new Error("Refusing to seed demo data when APP_ENV=production (set ALLOW_DEMO_SEED=true only on a demo-only test deployment)");
  const db = getDb();
  const [owner] = await db.select().from(users).where(eq(users.email, "demo.owner@example.test"));
  if (!owner) throw new Error("demo.owner@example.test missing: run `pnpm db:seed` first");
  const ws = await listWorkspacesForUser(owner.id);
  const personal = ws.find((w) => w.kind === "personal");
  const business = ws.find((w) => w.kind === "business");
  if (!personal || !business) throw new Error("demo workspaces missing: run `pnpm db:seed` first");

  const month = currentMonthIn("Asia/Dubai");
  const date = `${month}-02`;
  const pHome = await homeCategory(personal.id);
  const bHome = await homeCategory(business.id);

  const already = await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.tenantId, personal.id), eq(transactions.description, MARK)));
  if (already.length === 0) {
    const base = { userId: owner.id, date, description: MARK };
    await postSyntheticExpense({ ...base, tenantId: personal.id, categoryId: pHome, amountMinor: 18000n });
    await postSyntheticExpense({ ...base, tenantId: personal.id, categoryId: pHome, amountMinor: 32000n });
    await postSyntheticExpense({ ...base, tenantId: personal.id, categoryId: pHome, amountMinor: 99900n, status: "draft" });
    await postSyntheticExpense({ ...base, tenantId: business.id, categoryId: bHome, amountMinor: 70000n });
  }
  console.log(`budget demo ready for ${month}: personal ${personal.id}, business ${business.id}`);
}

main()
  .catch((err) => {
    console.error("Budget demo seed failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
    // Exit explicitly: background timers (auth/rate-limit) would otherwise keep a CI build step hanging.
    process.exit(process.exitCode ?? 0);
  });
