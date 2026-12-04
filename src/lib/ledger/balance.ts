/**
 * Pure double-entry balance check. Mirrors the database constraint trigger
 * `journal_entry_lines_balanced` so services can reject an unbalanced entry
 * before touching the database. The posting engine itself is checkpoint B.
 */
export type EntryDirection = "debit" | "credit";

export interface BalanceLine {
  direction: EntryDirection;
  /** Amount in the workspace base (functional) currency, minor units, > 0. */
  functionalAmountMinor: bigint;
}

export interface BalanceResult {
  balanced: boolean;
  debitTotal: bigint;
  creditTotal: bigint;
  difference: bigint;
  problems: string[];
}

export function checkJournalBalance(lines: readonly BalanceLine[]): BalanceResult {
  const problems: string[] = [];
  let debitTotal = 0n;
  let creditTotal = 0n;
  if (lines.length < 2) problems.push("A journal entry needs at least two lines");
  lines.forEach((line, i) => {
    if (typeof line.functionalAmountMinor !== "bigint") problems.push(`Line ${i + 1}: amount must be bigint minor units`);
    else if (line.functionalAmountMinor <= 0n) problems.push(`Line ${i + 1}: amount must be positive`);
    if (line.direction === "debit") debitTotal += line.functionalAmountMinor;
    else if (line.direction === "credit") creditTotal += line.functionalAmountMinor;
    else problems.push(`Line ${i + 1}: invalid direction`);
  });
  const difference = debitTotal - creditTotal;
  if (difference !== 0n) problems.push(`Debits (${debitTotal}) and credits (${creditTotal}) differ by ${difference}`);
  return { balanced: problems.length === 0, debitTotal, creditTotal, difference, problems };
}

export class UnbalancedJournalError extends Error {
  constructor(readonly result: BalanceResult) {
    super(`Unbalanced journal entry: ${result.problems.join("; ")}`);
    this.name = "UnbalancedJournalError";
  }
}

export function assertJournalBalanced(lines: readonly BalanceLine[]): BalanceResult {
  const result = checkJournalBalance(lines);
  if (!result.balanced) throw new UnbalancedJournalError(result);
  return result;
}
