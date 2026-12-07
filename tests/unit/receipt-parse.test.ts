import { describe, expect, it } from "vitest";
import { readReceipt } from "@/lib/capture/receipt";

describe("M09 receipt reading", () => {
  it("F03/F04: merchant, date, reference; 100 subtotal + 5 VAT = 105 gross", () => {
    const r = readReceipt(["CARREFOUR CITY CENTRE", "TAX INVOICE", "TRN 100234567890003", "Date: 05/12/2026 18:40", "Invoice No: INV-88231", "2 x Milk 10.00 20.00", "Bread 30.00", "Eggs 50.00", "Subtotal 100.00", "VAT 5% 5.00", "Total AED 105.00", "Card 105.00"].join("\n"));
    expect(r).toMatchObject({ merchant: "CARREFOUR CITY CENTRE", date: "2026-12-05", reference: "INV-88231", currency: "AED", subtotal: "100.00", vat: "5.00", total: "105.00", gross: "105.00", categoryHint: "groceries" });
    expect(r.checks).toMatchObject({ totalsOk: true, itemsOk: true, itemsSum: "100.00" });
    expect(r.items).toEqual([
      { description: "Milk", quantity: "2", unitPrice: "10.00", amount: "20.00" },
      { description: "Bread", quantity: null, unitPrice: null, amount: "30.00" },
      { description: "Eggs", quantity: null, unitPrice: null, amount: "50.00" },
    ]);
  });

  it("no printed total: gross is computed from subtotal + VAT + tip − discount", () => {
    const r = readReceipt(["Cafe Nero", "Latte 20.00", "Subtotal 20.00", "Discount -2.00", "VAT 0.90", "Tip 3.00"].join("\n"));
    expect(r).toMatchObject({ subtotal: "20.00", discount: "2.00", vat: "0.90", tip: "3.00", total: null, gross: "21.90", date: null, categoryHint: "dining" });
  });

  it("F05: a line-item mismatch is flagged", () => {
    const r = readReceipt(["Shop", "Item A 10.00", "Item B 15.00", "Subtotal 30.00", "VAT 1.50", "Total 31.50"].join("\n"));
    expect(r.checks.itemsOk).toBe(false);
    expect(r.checks.notes).toContain("items_mismatch");
  });

  it("Arabic receipt with Arabic digits", () => {
    const r = readReceipt(["صيدلية الشفاء", "التاريخ ٠٤/١٢/٢٠٢٦", "دواء ٤٠٫٠٠", "المجموع الفرعي ٤٠٫٠٠", "ضريبة القيمة المضافة ٢٫٠٠", "الإجمالي ٤٢٫٠٠ درهم"].join("\n"));
    expect(r).toMatchObject({ merchant: "صيدلية الشفاء", date: "2026-12-04", subtotal: "40.00", vat: "2.00", total: "42.00", currency: "AED", categoryHint: "health" });
    expect(r.checks.totalsOk).toBe(true);
  });

  it("a printed total that disagrees with its parts is flagged, the printed total is kept", () => {
    const r = readReceipt(["X", "Subtotal 100.00", "VAT 5.00", "Total 110.00"].join("\n"));
    expect(r.gross).toBe("110.00");
    expect(r.checks.totalsOk).toBe(false);
  });
});
