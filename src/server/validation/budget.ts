import { z } from "zod";

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Expected YYYY-MM");

/**
 * Amounts travel as decimal strings ("3000", "3,000.50", Arabic digits) and
 * are parsed exactly against the workspace currency in the service; numbers
 * are refused so no float ever touches money.
 */
const amount = z.string().trim().min(1).max(32);

export const createBudgetSchema = z
  .object({
    categoryId: z.string().uuid(),
    month: monthSchema,
    amount,
  })
  .strict();

export const updateBudgetSchema = z
  .object({
    version: z.number().int().positive(),
    categoryId: z.string().uuid().optional(),
    month: monthSchema.optional(),
    amount: amount.optional(),
  })
  .strict();

export const listBudgetsQuerySchema = z.object({ month: monthSchema });

export type CreateBudgetInput = z.infer<typeof createBudgetSchema>;
export type UpdateBudgetInput = z.infer<typeof updateBudgetSchema>;
