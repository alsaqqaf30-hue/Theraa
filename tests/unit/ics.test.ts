import { describe, expect, it } from "vitest";
import { buildIcs, foldLine, icsEscape } from "@/lib/calendar/ics";

describe("M13-F08 ICS writer", () => {
  it("escapes text, folds long UTF-8 lines and writes all-day events with CRLF", () => {
    expect(icsEscape("a,b;c\\d\ne")).toBe("a\\,b\;c\\\\d\\ne");
    const long = "SUMMARY:" + "ثراء ".repeat(30);
    const folded = foldLine(long);
    for (const part of folded.split("\r\n")) expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, "")).toBe(long);
    const ics = buildIcs("ثراء", [{ uid: "c-1-2026-12-31@tharaa", date: "2026-12-31", summary: "إيجار, شهري" }], new Date("2026-12-07T10:00:00Z"));
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101");
    expect(ics).toContain("SUMMARY:إيجار\\, شهري");
    expect(ics).toContain("DTSTAMP:20261207T100000Z");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});
