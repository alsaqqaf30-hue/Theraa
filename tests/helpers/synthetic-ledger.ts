/**
 * SYNTHETIC test/dev data only. Phase 1 has no posting service yet
 * (Checkpoint B), so tests and the demo seed write a transaction plus its
 * balanced journal entry directly: DR expense (with category) / CR cash and
 * bank. The database triggers still validate balance, FX and immutability.
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "../../src/server/db/client";
import { journalEntries, journalEntryLines, ledgerAccounts, transactionSources, transactions } from "../../src/server/db/schema";

async function ledgerId(tenantId: string, systemKey: string) {
  const [row] = await getDb()
    .select({ id: ledgerAccounts.id })
    .from(ledgerAccounts)
    .where(and(eq(ledgerAccounts.tenantId, tenantId), eq(ledgerAccounts.systemKey, systemKey)));
  if (!row) throw new Error(`ledger account ${systemKey} missing in ${tenantId}`);
  return row.id;
}

export interface SyntheticExpense {
  tenantId: string;
  userId: string;
  categoryId: string;
  /** Amount in the line currency, minor units. */
  amountMinor: bigint;
  /** YYYY-MM-DD */
  date: string;
  status?: "draft" | "pending" | "posted" | "reconciled" | "void";
  kind?: "expense" | "transfer" | "refund";
  currency?: string;
  /** Base-currency amount (required when currency differs from the base). */
  functionalMinor?: bigint;
  fxSnapshotId?: string;
  /** Credit the category instead of debiting it (refund). */
  credit?: boolean;
  description?: string;
}

export async function postSyntheticExpense(e: SyntheticExpense) {
  const db = getDb();
  const status = e.status ?? "posted";
  const currency = e.currency ?? "AED";
  const functional = e.functionalMinor ?? e.amountMinor;
  const [expense, cash] = await Promise.all([ledgerId(e.tenantId, "expense"), ledgerId(e.tenantId, "cash_and_bank")]);
  return db.transaction(async (tx) => {
    const [src] = await tx
      .insert(transactionSources)
      .values({ tenantId: e.tenantId, sourceType: "system", capturedByUserId: e.userId, metadata: { synthetic: true } })
      .returning({ id: transactionSources.id });
    const [t] = await tx
      .insert(transactions)
      .values({
        tenantId: e.tenantId,
        kind: e.kind ?? "expense",
        status,
        occurredAt: new Date(`${e.date}T09:00:00Z`),
        description: e.description ?? "synthetic",
        amountMinor: e.amountMinor,
        currency,
        sourceId: src.id,
        createdByUserId: e.userId,
        voidedAt: status === "void" ? new Date() : null,
      })
      .returning({ id: transactions.id });
    const [je] = await tx
      .insert(journalEntries)
      .values({ tenantId: e.tenantId, transactionId: t.id, sourceId: src.id, entryDate: e.date, postedByUserId: e.userId, description: "synthetic" })
      .returning({ id: journalEntries.id });
    const catSide = e.credit ? "credit" : "debit";
    const cashSide = e.credit ? "debit" : "credit";
    await tx.insert(journalEntryLines).values([
      {
        journalEntryId: je.id, tenantId: e.tenantId, lineNo: 1, ledgerAccountId: expense, direction: catSide,
        amountMinor: e.amountMinor, currency, functionalAmountMinor: functional, exchangeRateSnapshotId: e.fxSnapshotId ?? null,
        categoryId: e.categoryId,
      },
      {
        journalEntryId: je.id, tenantId: e.tenantId, lineNo: 2, ledgerAccountId: cash, direction: cashSide,
        amountMinor: functional, currency: "AED", functionalAmountMinor: functional,
      },
    ]);
    return { transactionId: t.id, journalEntryId: je.id };
  });
}
