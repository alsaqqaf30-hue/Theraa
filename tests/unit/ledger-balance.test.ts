import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { UnbalancedJournalError, assertJournalBalanced, checkJournalBalance } from "@/lib/ledger/balance";

describe("M03-F04 / E01 double-entry balance primitive", () => {
  it("accepts a balanced two-line entry", () => {
    const r = checkJournalBalance([
      { direction: "debit", functionalAmountMinor: 12000n },
      { direction: "credit", functionalAmountMinor: 12000n },
    ]);
    expect(r.balanced).toBe(true);
    expect(r.difference).toBe(0n);
  });

  it("accepts a balanced split entry (60/40)", () => {
    expect(
      checkJournalBalance([
        { direction: "debit", functionalAmountMinor: 6000n },
        { direction: "debit", functionalAmountMinor: 4000n },
        { direction: "credit", functionalAmountMinor: 10000n },
      ]).balanced,
    ).toBe(true);
  });

  it("rejects unbalanced, single-line, zero and negative lines", () => {
    expect(() =>
      assertJournalBalanced([
        { direction: "debit", functionalAmountMinor: 100n },
        { direction: "credit", functionalAmountMinor: 99n },
      ]),
    ).toThrow(UnbalancedJournalError);
    expect(checkJournalBalance([{ direction: "debit", functionalAmountMinor: 100n }]).balanced).toBe(false);
    expect(
      checkJournalBalance([
        { direction: "debit", functionalAmountMinor: 0n },
        { direction: "credit", functionalAmountMinor: 0n },
      ]).balanced,
    ).toBe(false);
    expect(
      checkJournalBalance([
        { direction: "debit", functionalAmountMinor: -5n },
        { direction: "credit", functionalAmountMinor: -5n },
      ]).balanced,
    ).toBe(false);
  });

  it("property: any entry built from mirrored debits/credits balances; any perturbation breaks it", () => {
    fc.assert(
      fc.property(fc.array(fc.bigInt({ min: 1n, max: 10n ** 12n }), { minLength: 1, maxLength: 10 }), fc.bigInt({ min: 1n, max: 1000n }), (amounts, delta) => {
        const lines = amounts.flatMap((a) => [
          { direction: "debit" as const, functionalAmountMinor: a },
          { direction: "credit" as const, functionalAmountMinor: a },
        ]);
        const ok = checkJournalBalance(lines).balanced;
        const broken = [...lines];
        broken[0] = { ...broken[0], functionalAmountMinor: broken[0].functionalAmountMinor + delta };
        return ok && !checkJournalBalance(broken).balanced;
      }),
      { numRuns: 300 },
    );
  });
});
