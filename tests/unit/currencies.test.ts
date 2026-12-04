import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CURRENCIES } from "@/lib/money/currencies";

describe("Currency reference data", () => {
  it("migration 0002 seeds exactly the currencies defined in code", () => {
    const sql = readFileSync("drizzle/0002_reference_currencies.sql", "utf8");
    for (const [code, c] of Object.entries(CURRENCIES)) {
      expect(sql).toContain(`('${code}', '${c.numeric}', ${c.minorUnit},`);
    }
    expect(sql.match(/\('[A-Z]{3}',/g)?.length).toBe(Object.keys(CURRENCIES).length);
  });

  it("includes AED and the 3-decimal GCC currencies", () => {
    expect(CURRENCIES.AED.minorUnit).toBe(2);
    expect(CURRENCIES.KWD.minorUnit).toBe(3);
    expect(CURRENCIES.BHD.minorUnit).toBe(3);
    expect(CURRENCIES.OMR.minorUnit).toBe(3);
  });
});
