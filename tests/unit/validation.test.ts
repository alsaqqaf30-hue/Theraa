import { describe, expect, it } from "vitest";
import {
  createBusinessSchema,
  createPersonalWorkspaceSchema,
  updatePreferencesSchema,
  updateWorkspaceSchema,
} from "@/server/validation/workspace";

describe("A07 server-side input validation", () => {
  it("defaults personal onboarding to AED and Asia/Dubai", () => {
    const v = createPersonalWorkspaceSchema.parse({});
    expect(v).toMatchObject({ baseCurrency: "AED", timezone: "Asia/Dubai", fiscalYearStartMonth: 1 });
  });

  it("rejects unknown currencies, timezones, months and extra fields", () => {
    expect(createPersonalWorkspaceSchema.safeParse({ baseCurrency: "XYZ" }).success).toBe(false);
    expect(createPersonalWorkspaceSchema.safeParse({ timezone: "Mars/Olympus" }).success).toBe(false);
    expect(createPersonalWorkspaceSchema.safeParse({ fiscalYearStartMonth: 13 }).success).toBe(false);
    expect(createPersonalWorkspaceSchema.safeParse({ tenantId: "x" }).success).toBe(false);
  });

  it("validates business entities (legal name, UAE TRN, email)", () => {
    expect(createBusinessSchema.safeParse({ legalName: "Synthetic Trading LLC" }).success).toBe(true);
    expect(createBusinessSchema.safeParse({ legalName: "" }).success).toBe(false);
    expect(createBusinessSchema.safeParse({ legalName: "A", taxRegistrationNumber: "123" }).success).toBe(false);
    expect(createBusinessSchema.safeParse({ legalName: "A", taxRegistrationNumber: "100000000000003" }).success).toBe(true);
    expect(createBusinessSchema.safeParse({ legalName: "A", contactEmail: "not-an-email" }).success).toBe(false);
    expect(createBusinessSchema.safeParse({ legalName: "شركة اختبار ذ.م.م" }).success).toBe(true);
    expect(createBusinessSchema.safeParse({ legalName: "bad\u0000name" }).success).toBe(false);
  });

  it("does not allow changing base currency after creation (M25-F15)", () => {
    expect(updateWorkspaceSchema.safeParse({ version: 1, baseCurrency: "USD" }).success).toBe(false);
    expect(updateWorkspaceSchema.safeParse({ displayName: "x" }).success).toBe(false); // version required
  });

  it("restricts preference values", () => {
    expect(updatePreferencesSchema.safeParse({ locale: "fr" }).success).toBe(false);
    expect(updatePreferencesSchema.safeParse({ theme: "dark", locale: "en" }).success).toBe(true);
  });
});
