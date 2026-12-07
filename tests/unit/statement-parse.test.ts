import { describe, expect, it } from "vitest";
import { decodeText, detectDelimiter, parseCsv } from "@/lib/import/csv";
import { dateFormatOptions, parseAmount, parseDate, westernDigits } from "@/lib/import/normalize";
import { excelDate, readXlsx } from "@/lib/import/xlsx";
import { buildXlsx } from "../helpers/xlsx";

describe("CSV (M07-F02)", () => {
  it("separates semicolon and comma files correctly, with quotes and a BOM", () => {
    expect(detectDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(parseCsv("﻿Date;Description;Amount\n01/02/2026;\"Café; Dubai\";-12,50\n")).toEqual([["Date", "Description", "Amount"], ["01/02/2026", "Café; Dubai", "-12,50"]]);
    expect(parseCsv('Date,Description,Amount\r\n2026-02-01,"He said ""hi""",1,234.00')[1]).toEqual(["2026-02-01", 'He said "hi"', "1", "234.00"]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("decodes UTF-8 Arabic and falls back to Windows-1256", () => {
    expect(decodeText(new TextEncoder().encode("التاريخ,المبلغ")).text).toBe("التاريخ,المبلغ");
    const cp1256 = new Uint8Array([0xc7, 0xe1, 0xca, 0xc7, 0xd1, 0xed, 0xce]); // التاريخ
    expect(decodeText(cp1256)).toEqual({ text: "التاريخ", encoding: "windows-1256" });
  });
});

describe("normalisation (M07-F07)", () => {
  it("reads Arabic digits, separators, currency words and sign markers", () => {
    expect(westernDigits("١٢٣٫٥٠")).toBe("123.50");
    expect(parseAmount("١٬٢٣٤٫٥٠ درهم")).toBe("1234.50");
    expect(parseAmount("(45.00)")).toBe("-45.00");
    expect(parseAmount("45.00-")).toBe("-45.00");
    expect(parseAmount("AED 100")).toBe("100");
    expect(parseAmount("100 AED")).toBe("100");
    expect(parseAmount("250.00 DR")).toBe("-250.00");
    expect(parseAmount("1.234,56")).toBe("1234.56");
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("n/a")).toBeNull();
  });

  it("an ambiguous 03/04 needs a format choice; 25/04 does not", () => {
    expect(dateFormatOptions(["03/04/2026", "05/04/2026"])).toEqual({ formats: ["DMY", "MDY"], ambiguous: true });
    expect(dateFormatOptions(["03/04/2026", "25/04/2026"])).toEqual({ formats: ["DMY"], ambiguous: false });
    expect(parseDate("03/04/2026", "DMY")).toBe("2026-04-03");
    expect(parseDate("03/04/2026", "MDY")).toBe("2026-03-04");
    expect(parseDate("٢٠٢٦-٠٤-٠٣", null)).toBe("2026-04-03");
    expect(parseDate("3 Apr 2026", null)).toBe("2026-04-03");
    expect(parseDate("31/02/2026", "DMY")).toBeNull();
  });
});

describe("XLSX (M07-F03)", () => {
  it("reads rows, keeps formulas as data, converts date cells, never touches macros", () => {
    const x = buildXlsx([
      { name: "Statement", rows: [["Date", "Description", "Amount"], [{ date: 46054 }, "Shop", -20], ["2026-02-02", "Calc", { f: "1+1", v: "2" }], ["2026-02-03", "Formula only", { f: "SUM(A1:A2)" }]] },
      { name: "Second", rows: [["x"]] },
    ]);
    const s = readXlsx(x);
    expect(s.map((t) => t.name)).toEqual(["Statement", "Second"]);
    expect(s[0].rows[1]).toEqual([excelDate(46054), "Shop", "-20"]);
    expect(excelDate(46054)).toBe("2026-02-01");
    expect(s[0].rows[2][2]).toBe("2"); // cached value, not re-evaluated
    expect(s[0].rows[3][2]).toBe("=SUM(A1:A2)"); // formula kept as text
  });

  it("rejects a file that is not a workbook", () => {
    expect(() => readXlsx(new TextEncoder().encode("not a zip"))).toThrow();
  });
});
