import { z } from "zod";
import { CURRENCY_CODES } from "@/lib/money/currencies";

const currency = z.enum(CURRENCY_CODES as [string, ...string[]]);

const timezone = z
  .string()
  .max(64)
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Unknown IANA timezone");

const name = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    // Reject control characters; allow Arabic, Latin and common punctuation.
    .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), "Control characters are not allowed");

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s.length === 0 ? null : s))
    .nullable()
    .optional();

export const createPersonalWorkspaceSchema = z
  .object({
    displayName: name(120).optional(),
    baseCurrency: currency.default("AED"),
    timezone: timezone.default("Asia/Dubai"),
    fiscalYearStartMonth: z.number().int().min(1).max(12).default(1),
  })
  .strict();

export const createHouseholdSchema = z
  .object({
    displayName: name(120),
    baseCurrency: currency.default("AED"),
    timezone: timezone.default("Asia/Dubai"),
    fiscalYearStartMonth: z.number().int().min(1).max(12).default(1),
  })
  .strict();

export const createBusinessSchema = z
  .object({
    legalName: name(160),
    tradeName: optionalText(160),
    baseCurrency: currency.default("AED"),
    timezone: timezone.default("Asia/Dubai"),
    fiscalYearStartMonth: z.number().int().min(1).max(12).default(1),
    countryCode: z.string().regex(/^[A-Z]{2}$/).default("AE"),
    tradeLicenseNumber: optionalText(64),
    taxRegistrationNumber: z
      .string()
      .trim()
      .regex(/^[0-9]{15}$/, "UAE TRN must be 15 digits")
      .nullable()
      .optional()
      .or(z.literal("").transform(() => null)),
    contactEmail: z.string().trim().email().max(254).nullable().optional().or(z.literal("").transform(() => null)),
    contactPhone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ()-]{6,20}$/)
      .nullable()
      .optional()
      .or(z.literal("").transform(() => null)),
    industry: optionalText(80),
  })
  .strict();

export const updateWorkspaceSchema = z
  .object({
    version: z.number().int().min(1),
    displayName: name(120).optional(),
    timezone: timezone.optional(),
    fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
    business: createBusinessSchema
      .pick({
        legalName: true,
        tradeName: true,
        tradeLicenseNumber: true,
        taxRegistrationNumber: true,
        contactEmail: true,
        contactPhone: true,
        industry: true,
      })
      .partial()
      .strict()
      .optional(),
  })
  .strict();

export const updatePreferencesSchema = z
  .object({
    displayName: name(120).optional(),
    locale: z.enum(["ar", "en"]).optional(),
    theme: z.enum(["system", "light", "dark"]).optional(),
    timezone: timezone.optional(),
    defaultCurrency: currency.optional(),
    weekStartsOn: z.number().int().min(0).max(6).optional(),
  })
  .strict();

export type CreatePersonalWorkspaceInput = z.infer<typeof createPersonalWorkspaceSchema>;
export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;
export type UpdatePreferencesInput = z.infer<typeof updatePreferencesSchema>;
