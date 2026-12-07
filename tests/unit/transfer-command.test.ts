import { describe, expect, it } from "vitest";
import { isTransferCommand, parseTransferCommand } from "@/lib/capture/transfer";

const accounts = [
  { id: "cur", name: "الحساب الجاري", currency: "AED" },
  { id: "sav", name: "التوفير", currency: "AED" },
  { id: "cash", name: "Cash", currency: "AED" },
  { id: "card1", name: "بطاقة الذهبية", currency: "AED" },
  { id: "card2", name: "بطاقة البلاتينية", currency: "AED" },
];

describe("M11-F09 transfer command", () => {
  it("reads Arabic and English commands with both accounts", () => {
    expect(isTransferCommand("حوّل ٥٠٠ من الجاري إلى التوفير")).toBe(true);
    expect(parseTransferCommand("حوّل ٥٠٠ من الجاري إلى التوفير", accounts)).toMatchObject({ amount: "500", fromId: "cur", toId: "sav", missing: [], ambiguous: [] });
    expect(parseTransferCommand("transfer 1,250.50 AED from cash to savings", [...accounts, { id: "sav2", name: "Savings", currency: "AED" }])).toMatchObject({ amount: "1250.50", currency: "AED", fromId: "cash", toId: "sav2" });
    expect(parseTransferCommand("حول 200 درهم للتوفير من الجاري امس", accounts)).toMatchObject({ amount: "200", currency: "AED", fromId: "cur", toId: "sav", yesterday: true });
  });

  it("never guesses: a missing destination or an ambiguous name is reported", () => {
    expect(parseTransferCommand("حول 300 من الجاري", accounts).missing).toEqual(["to"]);
    expect(parseTransferCommand("حول من الجاري الى التوفير", accounts).missing).toEqual(["amount"]);
    expect(parseTransferCommand("حول 100 من بطاقة إلى التوفير", accounts).ambiguous).toEqual(["from"]);
    expect(parseTransferCommand("حول 100 من محفظة إلى التوفير", accounts).missing).toEqual(["from"]);
    expect(isTransferCommand("25 درهم قهوة")).toBe(false);
  });
});
