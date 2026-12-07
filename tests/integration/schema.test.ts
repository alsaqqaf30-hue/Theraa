import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENCIES } from "@/lib/money/currencies";
import { closeDb, getDb } from "@/server/db/client";
import {
  auditEvents,
  categories,
  currencies,
  exchangeRateSnapshots,
  financialAccounts,
  journalEntries,
  journalEntryLines,
  ledgerAccounts,
  memberships,
  personalWorkspaces,
  transactionSources,
  transactions,
} from "@/server/db/schema";
import { createBusinessWorkspace, createPersonalWorkspace } from "@/server/services/workspaces";
import { createVerifiedUser, type TestUser } from "../helpers/users";

afterAll(closeDb);

let user: TestUser;
let wsA: string; // personal, AED
let wsB: string; // business, AED
const ledger = new Map<string, string>(); // `${tenant}:${systemKey}` -> id

async function ledgerId(tenantId: string, key: string) {
  const k = `${tenantId}:${key}`;
  if (!ledger.has(k)) {
    const [row] = await getDb()
      .select({ id: ledgerAccounts.id })
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.tenantId, tenantId), eq(ledgerAccounts.systemKey, key)));
    ledger.set(k, row.id);
  }
  return ledger.get(k)!;
}

async function newSource(tenantId: string) {
  const [s] = await getDb()
    .insert(transactionSources)
    .values({ tenantId, sourceType: "system", capturedByUserId: user.id })
    .returning({ id: transactionSources.id });
  return s.id;
}

/** Posts a raw journal entry in one DB transaction (the deferred trigger checks at COMMIT). */
async function postRaw(
  tenantId: string,
  lines: { key: string; direction: "debit" | "credit"; amount: bigint; currency?: string; functional?: bigint; fx?: string | null; tenantForLine?: string }[],
) {
  const db = getDb();
  const sourceId = await newSource(tenantId);
  return db.transaction(async (tx) => {
    const [entry] = await tx
      .insert(journalEntries)
      .values({ tenantId, sourceId, entryDate: "2026-12-01", postedByUserId: user.id, description: "synthetic" })
      .returning({ id: journalEntries.id });
    let n = 1;
    for (const l of lines) {
      await tx.insert(journalEntryLines).values({
        journalEntryId: entry.id,
        tenantId: l.tenantForLine ?? tenantId,
        lineNo: n++,
        ledgerAccountId: await ledgerId(l.tenantForLine ?? tenantId, l.key),
        direction: l.direction,
        amountMinor: l.amount,
        currency: l.currency ?? "AED",
        functionalAmountMinor: l.functional ?? l.amount,
        exchangeRateSnapshotId: l.fx ?? null,
      });
    }
    return entry.id;
  });
}

function pgError(err: unknown): string {
  const e = err as {
    cause?: { message?: string; code?: string; constraint_name?: string; constraint?: string };
    message?: string;
    constraint_name?: string;
    constraint?: string;
  };
  const code = e?.cause?.code ?? "";
  const message = e?.cause?.message ?? e?.message ?? String(err);
  const constraint = e?.cause?.constraint_name ?? e?.cause?.constraint ?? e?.constraint_name ?? e?.constraint ?? "";
  return `${code} ${message} ${constraint}`;
}

beforeAll(async () => {
  user = await createVerifiedUser("schema");
  wsA = (await createPersonalWorkspace({ userId: user.id, displayName: "Schema user" }, { baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 })).id;
  wsB = (
    await createBusinessWorkspace(
      { userId: user.id, displayName: "Schema user" },
      { legalName: "Synthetic Ledger LLC", baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1, countryCode: "AE" },
    )
  ).id;
});

describe("E02 migrations and reference data", () => {
  it("applied all versioned migrations", async () => {
    const rows = await getDb().execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    expect(rows[0].n).toBe(37);
  });

  it("every plain foreign key is deferrable, so a workspace purge (M25-F11) can delete linked rows", async () => {
    const rows = (await getDb().execute(sql`
      select c.conrelid::regclass::text as t, c.conname as n from pg_constraint c join pg_namespace ns on ns.oid = c.connamespace
      where c.contype = 'f' and ns.nspname = 'public' and c.confdeltype = 'a' and not c.condeferrable`)) as unknown as { t: string; n: string }[];
    // A new migration that adds a NO ACTION foreign key must also make it DEFERRABLE INITIALLY IMMEDIATE.
    expect(rows).toEqual([]);
  });

  it("currencies table matches the code definitions exactly", async () => {
    const rows = await getDb().select().from(currencies);
    expect(rows).toHaveLength(Object.keys(CURRENCIES).length);
    for (const r of rows) expect(r.minorUnit).toBe(CURRENCIES[r.code as keyof typeof CURRENCIES].minorUnit);
  });

  it("M02-F02: seeds editable personal categories incl. family, charity, transport, childcare, housing", async () => {
    const rows = await getDb().select().from(categories).where(eq(categories.tenantId, wsA));
    const keys = rows.map((r) => r.systemKey);
    for (const k of ["family_support", "charity", "transport", "childcare", "housing", "salary", "freelance", "rental_income", "project_income"]) {
      expect(keys).toContain(k);
    }
    const sub = rows.find((r) => r.systemKey === "housing_rent")!;
    expect(sub.parentId).toBe(rows.find((r) => r.systemKey === "housing")!.id);
  });
});

describe("M03-F04 / E01 ledger integrity enforced by the database", () => {
  it("commits a balanced entry atomically", async () => {
    const id = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 12000n },
      { key: "cash_and_bank", direction: "credit", amount: 12000n },
    ]);
    const lines = await getDb().select().from(journalEntryLines).where(eq(journalEntryLines.journalEntryId, id));
    expect(lines).toHaveLength(2);
    expect(typeof lines[0].amountMinor).toBe("bigint");
  });

  it("rejects an unbalanced entry at commit and leaves no partial journal", async () => {
    const before = await getDb().select({ n: sql<number>`count(*)::int` }).from(journalEntries);
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 10000n },
        { key: "cash_and_bank", direction: "credit", amount: 9999n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("unbalanced"));
    const after = await getDb().select({ n: sql<number>`count(*)::int` }).from(journalEntries);
    expect(after[0].n).toBe(before[0].n);
  });

  it("rejects single-line and header-only entries", async () => {
    await expect(postRaw(wsA, [{ key: "expense", direction: "debit", amount: 100n }])).rejects.toSatisfy((e) =>
      pgError(e).includes("at least two lines"),
    );
    await expect(postRaw(wsA, [])).rejects.toSatisfy((e) => pgError(e).includes("at least two lines"));
  });

  it("rejects zero and negative amounts", async () => {
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 0n },
        { key: "cash_and_bank", direction: "credit", amount: 0n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("journal_entry_lines_amount_positive"));
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: -5n },
        { key: "cash_and_bank", direction: "credit", amount: -5n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("journal_entry_lines_amount_positive"));
  });

  it("makes posted lines immutable and entries undeletable; only posted->reversed is allowed", async () => {
    const id = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 500n },
      { key: "cash_and_bank", direction: "credit", amount: 500n },
    ]);
    await expect(
      getDb().update(journalEntryLines).set({ amountMinor: 1n }).where(eq(journalEntryLines.journalEntryId, id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("immutable"));
    await expect(getDb().delete(journalEntryLines).where(eq(journalEntryLines.journalEntryId, id))).rejects.toSatisfy((e) =>
      pgError(e).includes("immutable"),
    );
    await expect(getDb().delete(journalEntries).where(eq(journalEntries.id, id))).rejects.toSatisfy((e) =>
      pgError(e).includes("cannot be deleted"),
    );
    await expect(
      getDb().update(journalEntries).set({ description: "edited" }).where(eq(journalEntries.id, id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("immutable"));
    await getDb().update(journalEntries).set({ status: "reversed" }).where(eq(journalEntries.id, id));
    await expect(
      getDb().update(journalEntries).set({ status: "posted" }).where(eq(journalEntries.id, id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("immutable"));
  });

  it("a reversing entry can reference the original only once", async () => {
    const original = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 700n },
      { key: "cash_and_bank", direction: "credit", amount: 700n },
    ]);
    const db = getDb();
    const reverse = async () => {
      const sourceId = await newSource(wsA);
      return db.transaction(async (tx) => {
        const [e] = await tx
          .insert(journalEntries)
          .values({ tenantId: wsA, sourceId, entryDate: "2026-12-01", postedByUserId: user.id, reversalOfEntryId: original })
          .returning({ id: journalEntries.id });
        await tx.insert(journalEntryLines).values([
          { journalEntryId: e.id, tenantId: wsA, lineNo: 1, ledgerAccountId: await ledgerId(wsA, "cash_and_bank"), direction: "debit", amountMinor: 700n, currency: "AED", functionalAmountMinor: 700n },
          { journalEntryId: e.id, tenantId: wsA, lineNo: 2, ledgerAccountId: await ledgerId(wsA, "expense"), direction: "credit", amountMinor: 700n, currency: "AED", functionalAmountMinor: 700n },
        ]);
      });
    };
    await reverse();
    await expect(reverse()).rejects.toSatisfy((e) => pgError(e).includes("journal_entries_reversal_once_idx"));
  });

  it("finalizes a balanced entry atomically at commit and seals its line set", async () => {
    const id = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 900n },
      { key: "cash_and_bank", direction: "credit", amount: 900n },
    ]);
    const [row] = await getDb().select({ finalizedAt: journalEntries.finalizedAt }).from(journalEntries).where(eq(journalEntries.id, id));
    expect(row.finalizedAt).not.toBeNull();

    // Appending a line to an already-finalized entry, even a balancing one,
    // is rejected: the line set is sealed, not just protected from UPDATE/DELETE.
    await expect(
      getDb().insert(journalEntryLines).values({
        journalEntryId: id,
        tenantId: wsA,
        lineNo: 3,
        ledgerAccountId: await ledgerId(wsA, "expense"),
        direction: "debit",
        amountMinor: 1n,
        currency: "AED",
        functionalAmountMinor: 1n,
      }),
    ).rejects.toSatisfy((e) => pgError(e).includes("already finalized"));
  });

  it("rejects concurrent attempts to append a line to an already-finalized entry", async () => {
    const id = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 400n },
      { key: "cash_and_bank", direction: "credit", amount: 400n },
    ]);
    const append = async (lineNo: number) =>
      getDb().insert(journalEntryLines).values({
        journalEntryId: id,
        tenantId: wsA,
        lineNo,
        ledgerAccountId: await ledgerId(wsA, "expense"),
        direction: "debit",
        amountMinor: 1n,
        currency: "AED",
        functionalAmountMinor: 1n,
      });
    const results = await Promise.allSettled([append(10), append(11)]);
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    for (const r of results) {
      if (r.status === "rejected") expect(pgError(r.reason)).toContain("already finalized");
    }
  });

  it("M25-F05: a journal line cannot reference another tenant's ledger account (composite FK)", async () => {
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 100n },
        { key: "cash_and_bank", direction: "credit", amount: 100n, tenantForLine: wsB },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("journal_entry_lines_entry_fk"));

    // Same tenant on the line, but pointing at a foreign ledger account id:
    const foreignAccount = await ledgerId(wsB, "cash_and_bank");
    const sourceId = await newSource(wsA);
    await expect(
      getDb().transaction(async (tx) => {
        const [e] = await tx
          .insert(journalEntries)
          .values({ tenantId: wsA, sourceId, entryDate: "2026-12-01", postedByUserId: user.id })
          .returning({ id: journalEntries.id });
        await tx.insert(journalEntryLines).values([
          { journalEntryId: e.id, tenantId: wsA, lineNo: 1, ledgerAccountId: await ledgerId(wsA, "expense"), direction: "debit", amountMinor: 100n, currency: "AED", functionalAmountMinor: 100n },
          { journalEntryId: e.id, tenantId: wsA, lineNo: 2, ledgerAccountId: foreignAccount, direction: "credit", amountMinor: 100n, currency: "AED", functionalAmountMinor: 100n },
        ]);
      }),
    ).rejects.toSatisfy((e) => pgError(e).includes("journal_entry_lines_ledger_account_fk"));
  });

  it("M25-F05: categories, accounts and transactions cannot link across tenants", async () => {
    const [foreignCat] = await getDb().select().from(categories).where(eq(categories.tenantId, wsB)).limit(1);
    await expect(
      getDb().insert(categories).values({ tenantId: wsA, parentId: foreignCat.id, kind: "expense", nameAr: "س", nameEn: "x" }),
    ).rejects.toSatisfy((e) => pgError(e).includes("categories_parent_fk"));

    await expect(
      getDb().insert(financialAccounts).values({
        tenantId: wsA,
        ledgerAccountId: await ledgerId(wsB, "cash_and_bank"),
        kind: "bank_current",
        name: "Cross-tenant",
        currency: "AED",
        createdByUserId: user.id,
      }),
    ).rejects.toSatisfy((e) => pgError(e).includes("financial_accounts_ledger_account_fk"));

    const foreignSource = await newSource(wsB);
    await expect(
      getDb().insert(transactions).values({
        tenantId: wsA,
        kind: "expense",
        occurredAt: new Date(),
        amountMinor: 100n,
        currency: "AED",
        sourceId: foreignSource,
        createdByUserId: user.id,
      }),
    ).rejects.toSatisfy((e) => pgError(e).includes("transactions_source_fk"));
  });

  it("every transaction requires a traceable source", async () => {
    await expect(
      getDb().execute(sql`insert into transactions (tenant_id, kind, occurred_at, amount_minor, currency, created_by_user_id)
        values (${wsA}, 'expense', now(), 100, 'AED', ${user.id})`),
    ).rejects.toSatisfy((e) => pgError(e).includes("source_id"));
  });

  it("idempotency keys and external references are unique per tenant (E04)", async () => {
    const db = getDb();
    await db.insert(transactionSources).values({ tenantId: wsA, sourceType: "import_file", externalReference: "stmt-1:row-7", idempotencyKey: "k-1" });
    await expect(
      db.insert(transactionSources).values({ tenantId: wsA, sourceType: "import_file", externalReference: "stmt-1:row-7" }),
    ).rejects.toSatisfy((e) => pgError(e).includes("transaction_sources_external_ref_idx"));
    await expect(db.insert(transactionSources).values({ tenantId: wsA, sourceType: "manual", idempotencyKey: "k-1" })).rejects.toSatisfy((e) =>
      pgError(e).includes("transaction_sources_idempotency_idx"),
    );
    // The same reference in a different tenant is a different record.
    await db.insert(transactionSources).values({ tenantId: wsB, sourceType: "import_file", externalReference: "stmt-1:row-7", idempotencyKey: "k-1" });
  });

  it("M05-F01: stores only the last four digits of an account number", async () => {
    const base = { tenantId: wsA, kind: "bank_current" as const, currency: "AED", createdByUserId: user.id };
    const [la] = await getDb()
      .insert(ledgerAccounts)
      .values({ tenantId: wsA, code: "1101", nameAr: "بنك تجريبي", nameEn: "Synthetic bank", accountClass: "asset" })
      .returning({ id: ledgerAccounts.id });
    await expect(
      getDb().insert(financialAccounts).values({ ...base, name: "Full number", ledgerAccountId: la.id, maskedIdentifier: "AE07033" }),
    ).rejects.toThrow();
    await getDb().insert(financialAccounts).values({ ...base, name: "Masked", ledgerAccountId: la.id, maskedIdentifier: "4821" });
  });

  it("M03-F03: archived ledger accounts cannot receive new activity", async () => {
    const [la] = await getDb()
      .insert(ledgerAccounts)
      .values({ tenantId: wsB, code: "5100", nameAr: "مؤرشف", nameEn: "Archived expense", accountClass: "expense", systemKey: "test_archived", archivedAt: new Date() })
      .returning({ id: ledgerAccounts.id });
    expect(la.id).toBeTruthy();
    await expect(
      postRaw(wsB, [
        { key: "test_archived", direction: "debit", amount: 100n },
        { key: "cash_and_bank", direction: "credit", amount: 100n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("archived"));
  });
});

describe("M04-F07 / M25-F15 cross-currency lines require historical FX snapshots", () => {
  it("rejects a USD line without a snapshot and accepts it with a USD/AED snapshot", async () => {
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 10000n, currency: "USD", functional: 36725n },
        { key: "cash_and_bank", direction: "credit", amount: 36725n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("requires an exchange-rate snapshot"));

    const [snap] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "3.6725", effectiveAt: new Date("2026-12-01T00:00:00Z"), source: "manual", tenantId: wsA })
      .returning({ id: exchangeRateSnapshots.id });
    const id = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 10000n, currency: "USD", functional: 36725n, fx: snap.id },
      { key: "cash_and_bank", direction: "credit", amount: 36725n },
    ]);
    const lines = await getDb().select().from(journalEntryLines).where(eq(journalEntryLines.journalEntryId, id));
    const usd = lines.find((l) => l.currency === "USD")!;
    expect(usd.amountMinor).toBe(10000n); // original amount preserved
    expect(usd.functionalAmountMinor).toBe(36725n);
  });

  it("rejects a snapshot from another tenant or for the wrong currency pair", async () => {
    const [foreign] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "3.6725", effectiveAt: new Date("2026-11-30T00:00:00Z"), source: "manual", tenantId: wsB })
      .returning({ id: exchangeRateSnapshots.id });
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 100n, currency: "USD", functional: 367n, fx: foreign.id },
        { key: "cash_and_bank", direction: "credit", amount: 367n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("another workspace"));

    const [eur] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "EUR", quoteCurrency: "AED", rate: "4.0100", effectiveAt: new Date("2026-12-01T00:00:00Z"), source: "manual" })
      .returning({ id: exchangeRateSnapshots.id });
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 100n, currency: "USD", functional: 367n, fx: eur.id },
        { key: "cash_and_bank", direction: "credit", amount: 367n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("does not convert"));
  });

  it("rejects a functional amount that does not match the referenced rate exactly", async () => {
    const [snap] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "3.6725", effectiveAt: new Date("2026-12-02T00:00:00Z"), source: "manual", tenantId: wsA })
      .returning({ id: exchangeRateSnapshots.id });
    // Correct conversion is 10000 * 3.6725 = 36725; off-by-one is rejected.
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 10000n, currency: "USD", functional: 36726n, fx: snap.id },
        { key: "cash_and_bank", direction: "credit", amount: 36726n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("journal_line_fx_amount_exact"));
  });

  it("applies the same HALF_EVEN (banker's) rounding as src/lib/money/decimal.ts at the exact .5 boundary", async () => {
    // rate "3.5" on a 1-minor-unit line is an exact x.5 tie: 1 * 3.5 = 3.5.
    // floor is 3 (odd) -> rounds up to 4, matching divideRounded(35n, 10n, "HALF_EVEN") = 4n.
    const [snapOdd] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "3.5", effectiveAt: new Date("2026-12-03T00:00:00Z"), source: "manual", tenantId: wsA })
      .returning({ id: exchangeRateSnapshots.id });
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 1n, currency: "USD", functional: 3n, fx: snapOdd.id },
        { key: "cash_and_bank", direction: "credit", amount: 3n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("journal_line_fx_amount_exact"));
    const id = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 1n, currency: "USD", functional: 4n, fx: snapOdd.id },
      { key: "cash_and_bank", direction: "credit", amount: 4n },
    ]);
    expect(id).toBeTruthy();

    // rate "2.5" on a 1-minor-unit line is also an exact tie: 1 * 2.5 = 2.5.
    // floor is 2 (even) -> stays 2, matching divideRounded(25n, 10n, "HALF_EVEN") = 2n.
    const [snapEven] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "2.5", effectiveAt: new Date("2026-12-04T00:00:00Z"), source: "manual", tenantId: wsA })
      .returning({ id: exchangeRateSnapshots.id });
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 1n, currency: "USD", functional: 3n, fx: snapEven.id },
        { key: "cash_and_bank", direction: "credit", amount: 3n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("journal_line_fx_amount_exact"));
    const id2 = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 1n, currency: "USD", functional: 2n, fx: snapEven.id },
      { key: "cash_and_bank", direction: "credit", amount: 2n },
    ]);
    expect(id2).toBeTruthy();
  });

  it("validates the inverse-quoted direction and different minor-unit pairs exactly", async () => {
    // Inverse: snapshot is quoted base=AED (tenant base), quote=USD; the USD
    // line must divide by the rate (mirrors convertInverse in exchange.ts).
    const [inverseSnap] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "AED", quoteCurrency: "USD", rate: "3.6725", effectiveAt: new Date("2026-12-05T00:00:00Z"), source: "manual", tenantId: wsA })
      .returning({ id: exchangeRateSnapshots.id });
    const id = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 36725n, currency: "USD", functional: 10000n, fx: inverseSnap.id },
      { key: "cash_and_bank", direction: "credit", amount: 10000n },
    ]);
    expect(id).toBeTruthy();
    await expect(
      postRaw(wsA, [
        { key: "expense", direction: "debit", amount: 36725n, currency: "USD", functional: 10001n, fx: inverseSnap.id },
        { key: "cash_and_bank", direction: "credit", amount: 10001n },
      ]),
    ).rejects.toSatisfy((e) => pgError(e).includes("journal_line_fx_amount_exact"));

    // Different minor units: AED (2dp) base vs KWD (3dp) line, exact (no rounding).
    const [kwdSnap] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "KWD", quoteCurrency: "AED", rate: "11.9601", effectiveAt: new Date("2026-12-06T00:00:00Z"), source: "manual", tenantId: wsA })
      .returning({ id: exchangeRateSnapshots.id });
    // 1.234 KWD -> 14.76 AED (matches tests/unit/exchange.test.ts).
    const kwdId = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 1234n, currency: "KWD", functional: 1476n, fx: kwdSnap.id },
      { key: "cash_and_bank", direction: "credit", amount: 1476n },
    ]);
    expect(kwdId).toBeTruthy();
  });

  it("rejects non-positive rates", async () => {
    await expect(
      getDb().insert(exchangeRateSnapshots).values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "0", effectiveAt: new Date(), source: "manual" }),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_positive"));
  });

  it("M04-F07: a snapshot's historical rate/identity/currency/scope/effective-date/provenance fields are database-immutable", async () => {
    const [snap] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "3.7", effectiveAt: new Date("2026-12-07T00:00:00Z"), source: "manual", tenantId: wsA, createdByUserId: user.id })
      .returning();

    await expect(
      getDb().update(exchangeRateSnapshots).set({ rate: "3.8" }).where(eq(exchangeRateSnapshots.id, snap.id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_snapshots_immutable"));
    await expect(
      getDb().update(exchangeRateSnapshots).set({ baseCurrency: "EUR" }).where(eq(exchangeRateSnapshots.id, snap.id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_snapshots_immutable"));
    await expect(
      getDb().update(exchangeRateSnapshots).set({ quoteCurrency: "USD" }).where(eq(exchangeRateSnapshots.id, snap.id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_snapshots_immutable"));
    await expect(
      getDb().update(exchangeRateSnapshots).set({ tenantId: wsB }).where(eq(exchangeRateSnapshots.id, snap.id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_snapshots_immutable"));
    await expect(
      getDb().update(exchangeRateSnapshots).set({ effectiveAt: new Date("2026-12-08T00:00:00Z") }).where(eq(exchangeRateSnapshots.id, snap.id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_snapshots_immutable"));
    await expect(
      getDb().update(exchangeRateSnapshots).set({ source: "provider" }).where(eq(exchangeRateSnapshots.id, snap.id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_snapshots_immutable"));
    await expect(
      getDb().update(exchangeRateSnapshots).set({ sourceReference: "tampered" }).where(eq(exchangeRateSnapshots.id, snap.id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_snapshots_immutable"));
    await expect(
      getDb().update(exchangeRateSnapshots).set({ createdByUserId: (await createVerifiedUser("fx-reassign")).id }).where(eq(exchangeRateSnapshots.id, snap.id)),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_snapshots_immutable"));

    // The one allowed mutation: anonymizing the creator reference.
    await getDb().update(exchangeRateSnapshots).set({ createdByUserId: null }).where(eq(exchangeRateSnapshots.id, snap.id));
    const [after] = await getDb().select().from(exchangeRateSnapshots).where(eq(exchangeRateSnapshots.id, snap.id));
    expect(after.createdByUserId).toBeNull();
    expect(after.rate).toBe("3.700000000000");
  });

  it("rounds ordinary (non-tie) conversions correctly for forward and inverse pairs across minor-unit widths", async () => {
    // Forward, 2dp/2dp, clean truncation downward (no tie): 100 fils * 3.6725 = 367.25 -> floor 367.
    const [fwd] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "3.6725", effectiveAt: new Date("2026-12-09T00:00:00Z"), source: "manual", tenantId: wsA })
      .returning({ id: exchangeRateSnapshots.id });
    const fwdId = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 100n, currency: "USD", functional: 367n, fx: fwd.id },
      { key: "cash_and_bank", direction: "credit", amount: 367n },
    ]);
    expect(fwdId).toBeTruthy();

    // Inverse, 2dp/3dp (AED base, KWD line), division with a non-zero remainder that
    // rounds down: 1.000 KWD -> 100000 / 83.6 = 1196.17... -> floor 1196 (11.96 AED).
    const [inv] = await getDb()
      .insert(exchangeRateSnapshots)
      .values({ baseCurrency: "AED", quoteCurrency: "KWD", rate: "0.0836", effectiveAt: new Date("2026-12-10T00:00:00Z"), source: "manual", tenantId: wsA })
      .returning({ id: exchangeRateSnapshots.id });
    const invId = await postRaw(wsA, [
      { key: "expense", direction: "debit", amount: 1000n, currency: "KWD", functional: 1196n, fx: inv.id },
      { key: "cash_and_bank", direction: "credit", amount: 1196n },
    ]);
    expect(invId).toBeTruthy();
  });
});

describe("M25-F09 audit log is append-only", () => {
  it("rejects UPDATE, DELETE and TRUNCATE on audit_events", async () => {
    const [e] = await getDb().select().from(auditEvents).limit(1);
    await expect(getDb().update(auditEvents).set({ action: "tampered" }).where(eq(auditEvents.id, e.id))).rejects.toSatisfy((x) =>
      pgError(x).includes("append-only"),
    );
    await expect(getDb().delete(auditEvents).where(eq(auditEvents.id, e.id))).rejects.toSatisfy((x) => pgError(x).includes("append-only"));
    await expect(getDb().execute(sql`truncate audit_events`)).rejects.toSatisfy((x) => pgError(x).includes("append-only"));
  });
});

describe("M24-F02 owner protection and workspace kinds", () => {
  it("the last active owner cannot be removed or demoted", async () => {
    const where = and(eq(memberships.tenantId, wsB), eq(memberships.userId, user.id));
    await expect(getDb().update(memberships).set({ role: "viewer" }).where(where)).rejects.toSatisfy((e) => pgError(e).includes("last owner"));
    await expect(getDb().update(memberships).set({ status: "revoked" }).where(where)).rejects.toSatisfy((e) => pgError(e).includes("last owner"));
    await expect(getDb().delete(memberships).where(where)).rejects.toSatisfy((e) => pgError(e).includes("last owner"));
  });

  it("a business tenant cannot be registered as someone's personal workspace", async () => {
    const other = await createVerifiedUser("kind");
    await expect(
      getDb().insert(personalWorkspaces).values({ tenantId: wsB, ownerUserId: other.id }),
    ).rejects.toSatisfy((e) => pgError(e).includes("personal_workspaces_tenant_fk"));
  });

  it("random UUIDs never resolve to data", async () => {
    const rows = await getDb().select().from(categories).where(eq(categories.tenantId, randomUUID()));
    expect(rows).toHaveLength(0);
  });
});
