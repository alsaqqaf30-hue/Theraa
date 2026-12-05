import { z } from "zod";

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");
const amount = z.string().trim().min(1).max(32);

export const captureTextSchema = z.object({ text: z.string().trim().min(1).max(500) }).strict();

export const draftItemSchema = z
  .object({
    kind: z.enum(["expense", "income"]),
    amount: amount.nullish(),
    currency: z.string().length(3).nullish(),
    date: date.nullish(),
    categoryId: uuid.nullish(),
    financialAccountId: uuid.nullish(),
    description: z.string().max(200).nullish(),
    fxRate: z.string().max(24).nullish(),
  })
  .strict();

export const saveDraftsSchema = z
  .object({
    channel: z.enum(["manual", "voice", "chat"]),
    /** Client-generated id per confirmation; a resubmission returns the same drafts. */
    eventKey: z.string().uuid(),
    items: z.array(draftItemSchema).min(1).max(5),
  })
  .strict();

export const updateDraftSchema = draftItemSchema.extend({ version: z.number().int().positive() }).strict();

export const createAccountSchema = z
  .object({
    kind: z.enum(["bank_current", "bank_savings", "cash_wallet", "digital_wallet", "credit_card"]),
    name: z.string().trim().min(1).max(120),
    currency: z.string().length(3),
    openingBalance: z.string().trim().max(32).nullish(),
    openingDate: date.nullish(),
    fxRate: z.string().max(24).nullish(),
    institutionName: z.string().trim().max(120).nullish(),
  })
  .strict();

export const voidSchema = z.object({ reason: z.string().trim().min(3).max(200) }).strict();

export const periodQuerySchema = z.object({ from: date, to: date }).refine((v) => v.from <= v.to, { message: "from must be on or before to" });

export const assistantSchema = z.object({ text: z.string().trim().min(1).max(500), locale: z.enum(["ar", "en"]).default("ar") }).strict();

export const linkPhoneSchema = z.object({ phone: z.string().trim().min(8).max(20) }).strict();
export const whatsappPrefsSchema = z
  .object({ defaultTenantId: uuid.nullish(), allowPreviews: z.boolean().optional(), allowReminders: z.boolean().optional() })
  .strict();
export const simulateSchema = z
  .object({
    from: z.string().trim().max(20).optional(),
    type: z.enum(["text", "audio"]),
    body: z.string().max(500).optional(),
    transcript: z.string().max(500).optional(),
    messageId: z.string().regex(/^[A-Za-z0-9_.:=-]{4,80}$/).optional(),
    forge: z.boolean().optional(),
  })
  .strict();

export const reminderSettingsSchema = z
  .object({
    tenantId: uuid.nullable(),
    paused: z.boolean(),
    slots: z
      .array(z.object({ slot: z.enum(["10:00", "15:00", "22:00"]), enabled: z.boolean(), channel: z.enum(["in_app", "whatsapp", "call"]) }).strict())
      .length(3),
  })
  .strict();
export const reminderRespondSchema = z.object({ action: z.enum(["answered", "snooze"]) }).strict();
