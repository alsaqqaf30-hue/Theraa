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
  const e = err as { cause?: { message?: string; code?: string }; message?: string };
  return `${e?.cause?.code ?? ""} ${e?.cause?.message ?? e?.message ?? String(err)}`;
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
    expect(rows[0].n).toBe(3);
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

  it("rejects non-positive rates", async () => {
    await expect(
      getDb().insert(exchangeRateSnapshots).values({ baseCurrency: "USD", quoteCurrency: "AED", rate: "0", effectiveAt: new Date(), source: "manual" }),
    ).rejects.toSatisfy((e) => pgError(e).includes("exchange_rate_positive"));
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
