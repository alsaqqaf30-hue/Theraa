import { describe, expect, it } from "vitest";
import { readAlert, redact, splitMessages } from "@/lib/capture/sms";

describe("M08 bank alert reading", () => {
  it("English purchase alert: amount, currency, merchant, last four, date, reference", () => {
    const a = readAlert("Purchase of AED 125.50 with Credit Card ending 4321 at CARREFOUR MOE on 05/12/2026 14:22. Avl Cr. Limit is AED 9,874.50. Ref: 98765432");
    expect(a).toMatchObject({ kind: "purchase", amount: "125.50", currency: "AED", merchant: "CARREFOUR MOE", last4: "4321", date: "2026-12-05", reference: "98765432", noTransaction: false });
    expect(a.confidence.amount).toBe("high");
  });

  it("Arabic alert with Arabic-Indic digits: ١٢٥٫٥٠ → 125.50", () => {
    const a = readAlert("تم خصم مبلغ ١٢٥٫٥٠ درهم من بطاقتك المنتهية ب ٤٣٢١ لدى مطعم السعادة بتاريخ ٠٥/١٢/٢٠٢٦");
    expect(a).toMatchObject({ kind: "purchase", amount: "125.50", currency: "AED", last4: "4321", date: "2026-12-05", merchant: "مطعم السعادة" });
  });

  it("missing account or date stays unknown, not invented", () => {
    const a = readAlert("You spent USD 40.00 at AMAZON");
    expect(a).toMatchObject({ kind: "purchase", amount: "40.00", currency: "USD", last4: null, date: null });
  });

  it("refund, deposit, transfer and ATM are told apart", () => {
    expect(readAlert("Refund of AED 50.00 from NOON credited to card ending 1111").kind).toBe("refund");
    expect(readAlert("Your salary of AED 12,000.00 has been credited to A/C XXXX2222").kind).toBe("deposit");
    expect(readAlert("تم تحويل مبلغ 300 درهم من حسابك إلى أحمد").kind).toBe("transfer_out");
    expect(readAlert("Cash withdrawal of AED 500.00 at ATM DXB MALL from card ending 1111").kind).toBe("withdrawal");
    expect(readAlert("Dear customer, AED 12,000.00 has been credited to your account").amount).toBe("12000.00");
  });

  it("OTP-only and balance-only messages produce no transaction", () => {
    expect(readAlert("Your OTP for the transaction of AED 99.00 at NOON is 482913. Do not share it.")).toMatchObject({ kind: "otp", noTransaction: true, amount: null });
    expect(readAlert("رمز التحقق الخاص بك هو 482913")).toMatchObject({ kind: "otp", noTransaction: true });
    expect(readAlert("Your available balance in A/C XXXX2222 is AED 5,430.20 as of 05/12/2026")).toMatchObject({ kind: "balance", noTransaction: true, amount: null });
  });

  it("redaction removes OTP codes, full numbers and balances", () => {
    expect(redact("Your OTP is 482913")).not.toContain("482913");
    const r = redact("Purchase AED 10 card 4111 1111 1111 4321 IBAN AE07 0331 2345 6789 0123 456. Avl Bal AED 5,430.20");
    expect(r).not.toMatch(/4111|0331|5,430/);
    expect(r).toContain("••••4321");
    expect(r).toContain("[balance]");
  });

  it("three alerts in one paste become three messages", () => {
    const text = [
      "Purchase of AED 10.00 at CAFE A on 01/12/2026",
      "Purchase of AED 20.00 at CAFE B on 02/12/2026",
      "",
      "تم خصم 30 درهم لدى مخبز",
    ].join("\n");
    const m = splitMessages(text);
    expect(m).toHaveLength(3);
    expect(m.map((x) => readAlert(x).amount)).toEqual(["10.00", "20.00", "30"]);
  });
});

describe("M08-F09 balance redaction with words between the phrase and the amount", () => {
  it("removes the balance even when the account number sits between", () => {
    const r = redact("Your available balance in A/C XXXX9999 is AED 5,430.20 as of 05/12/2026");
    expect(r).not.toContain("5,430.20");
    expect(r).toContain("[balance]");
    expect(r).toContain("05/12/2026");
    expect(redact("تم خصم 125.50 درهم. الرصيد المتاح 5,430.20 درهم")).toBe("تم خصم 125.50 درهم. الرصيد المتاح [balance]");
  });
});
