import "server-only";
import { addDays, norm, todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { and, eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { recurringDismissals } from "../db/schema";
import { listCommitments } from "./commitments";
import { workspaceMoneySettings } from "./ledger";
import { searchTransactions, type TxnListRow } from "./ledger-ops";

/**
 * Recurring payment detection (M10-F11 / M14-F04). Looks at posted expenses of
 * the last ~400 days, groups them by normalized description + account +
 * currency, and proposes a candidate when there are at least 3 payments with
 * similar amounts (±15% of the median) at a steady monthly (25–35 days),
 * weekly (6–8) or yearly (350–380) rhythm. A candidate is only a suggestion:
 * the user adds it as a commitment with one click (normal create, permission
 * checked). Items that already match an active commitment are skipped.
 */

export interface RecurringCandidate {
  key: string;
  description: string;
  categoryId: string | null;
  financialAccountId: string | null;
  currency: string;
  amount: string;
  frequency: "weekly" | "monthly" | "yearly";
  occurrences: number;
  lastDate: string;
  nextDate: string;
  transactionIds: string[];
}

const median = (xs: bigint[]) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[Math.floor(xs.length / 2)];
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export function detectFromRows(rows: Pick<TxnListRow, "id" | "kind" | "status" | "date" | "description" | "amountMinor" | "currency" | "categoryIds" | "financialAccountId">[], existingNames: string[] = []): RecurringCandidate[] {
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    if (r.kind !== "expense" || (r.status !== "posted" && r.status !== "reconciled") || !r.description?.trim()) continue;
    const key = `${norm(r.description).replace(/\d+/g, "").trim()}|${r.financialAccountId ?? ""}|${r.currency}`;
    if (key.startsWith("|")) continue;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const existing = existingNames.map((n) => norm(n));
  const out: RecurringCandidate[] = [];
  for (const [key, list] of groups) {
    if (list.length < 3) continue;
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    const med = median(sorted.map((r) => r.amountMinor));
    const tol = med / 7n + 1n; // ≈ ±15%
    const similar = sorted.filter((r) => r.amountMinor >= med - tol && r.amountMinor <= med + tol);
    if (similar.length < 3) continue;
    const gaps = similar.slice(1).map((r, i) => daysBetween(similar[i].date, r.date));
    const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const frequency = gaps.every((g) => g >= 25 && g <= 35) ? "monthly" : gaps.every((g) => g >= 6 && g <= 8) ? "weekly" : gaps.every((g) => g >= 350 && g <= 380) ? "yearly" : null;
    if (!frequency) continue;
    const desc = similar.at(-1)!.description!.trim();
    if (existing.some((n) => n && (norm(desc).includes(n) || n.includes(norm(desc))))) continue;
    const last = similar.at(-1)!;
    out.push({
      key,
      description: desc,
      categoryId: last.categoryIds[0] ?? null,
      financialAccountId: last.financialAccountId,
      currency: last.currency,
      amount: isCurrencyCode(last.currency) ? Money.ofMinor(med, last.currency as CurrencyCode).toDecimalString() : String(med),
      frequency,
      occurrences: similar.length,
      lastDate: last.date,
      nextDate: addDays(last.date, Math.round(avg)),
      transactionIds: similar.map((r) => r.id),
    });
  }
  return out.sort((a, b) => b.occurrences - a.occurrences);
}

export async function detectRecurring(ctx: WorkspaceContext): Promise<RecurringCandidate[]> {
  assertPermission(ctx, "transactions:read");
  const { timezone } = await workspaceMoneySettings(ctx);
  const today = todayIn(timezone);
  const rows: TxnListRow[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await searchTransactions(ctx, { kind: "expense", from: addDays(today, -400), to: today, pageSize: 100, page, sort: "date_desc" });
    rows.push(...r.items);
    if (page >= r.pages) break;
  }
  const names = ctx.permissions.has("budgets:read") ? (await listCommitments(ctx)).items.filter((c) => c.status !== "cancelled").map((c) => c.name) : [];
  const dismissed = new Set((await getDb().select({ key: recurringDismissals.key }).from(recurringDismissals).where(eq(recurringDismissals.tenantId, ctx.tenantId))).map((d) => d.key));
  return detectFromRows(rows, names).filter((c) => !dismissed.has(c.key));
}

/** M14-F04: decline a suggestion. Changes no transaction; only hides the suggestion for this workspace. */
export async function dismissRecurring(ctx: WorkspaceContext, key: string) {
  assertPermission(ctx, "budgets:write");
  await getDb().insert(recurringDismissals).values({ tenantId: ctx.tenantId, key, dismissedBy: ctx.userId }).onConflictDoNothing();
  return { dismissed: true };
}

export async function undismissRecurring(ctx: WorkspaceContext, key: string) {
  assertPermission(ctx, "budgets:write");
  await getDb().delete(recurringDismissals).where(and(eq(recurringDismissals.tenantId, ctx.tenantId), eq(recurringDismissals.key, key)));
  return { dismissed: false };
}
