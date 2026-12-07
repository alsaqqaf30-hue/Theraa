import { z } from "zod";

const uuid = z.string().uuid();
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Not a real calendar date");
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
    splits: z.array(z.object({ categoryId: uuid, amount }).strict()).max(20).nullish(),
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
    kind: z.enum(["bank_current", "bank_savings", "cash_wallet", "digital_wallet", "credit_card", "investment"]),
    name: z.string().trim().min(1).max(120),
    currency: z.string().length(3),
    openingBalance: z.string().trim().max(32).nullish(),
    openingDate: date.nullish(),
    fxRate: z.string().max(24).nullish(),
    institutionName: z.string().trim().max(120).nullish(),
    maskedIdentifier: z.string().trim().max(32).nullish(),
  })
  .strict();

export const voidSchema = z.object({ reason: z.string().trim().min(3).max(200) }).strict();

export const periodQuerySchema = z.object({ from: date, to: date }).refine((v) => v.from <= v.to, { message: "from must be on or before to" });

export const assistantSchema = z.object({ text: z.string().trim().min(1).max(500), locale: z.enum(["ar", "en"]).default("ar") }).strict();

export const linkPhoneSchema = z.object({ phone: z.string().trim().min(8).max(20) }).strict();
export const whatsappPrefsSchema = z
  .object({ defaultTenantId: uuid.nullish(), allowPreviews: z.boolean().optional(), allowReminders: z.boolean().optional(), allowSummaries: z.boolean().optional() })
  .strict();
export const simulateSchema = z
  .object({
    from: z.string().trim().max(20).optional(),
    type: z.enum(["text", "audio", "image", "document"]),
    body: z.string().max(500).optional(),
    transcript: z.string().max(500).optional(),
    /** SIMULATION ONLY: the text a photo would be read as. */
    imageText: z.string().max(5000).optional(),
    messageId: z.string().regex(/^[A-Za-z0-9_.:=-]{4,80}$/).optional(),
    forge: z.boolean().optional(),
  })
  .strict();

export const reminderSettingsSchema = z
  .object({
    tenantId: uuid.nullable(),
    paused: z.boolean(),
    slots: z
      .array(z.object({ slot: z.enum(["10:00", "15:00", "22:00"]), enabled: z.boolean(), channel: z.enum(["in_app", "whatsapp", "call", "push"]) }).strict())
      .length(3),
  })
  .strict();
export const reminderRespondSchema = z.object({ action: z.enum(["answered", "snooze"]) }).strict();

// ------------------------------------------------ Phase 1 operations (M06)

export const transferSchema = z
  .object({
    fromAccountId: uuid,
    toAccountId: uuid,
    amount,
    toAmount: amount.nullish(),
    fxRate: z.string().max(24).nullish(),
    fee: z.string().trim().max(32).nullish(),
    feeCategoryId: uuid.nullish(),
    date,
    description: z.string().max(200).nullish(),
    eventKey: z.string().uuid(),
  })
  .strict();

export const refundSchema = z
  .object({ amount, date, categoryId: uuid.nullish(), description: z.string().max(200).nullish(), eventKey: z.string().uuid() })
  .strict();

export const splitSchema = z.array(z.object({ categoryId: uuid, amount }).strict()).min(2).max(20);

export const editTransactionSchema = z
  .object({
    version: z.number().int().positive(),
    amount,
    date,
    categoryId: uuid.nullish(),
    splits: splitSchema.nullish(),
    financialAccountId: uuid,
    description: z.string().max(200).nullish(),
    fxRate: z.string().max(24).nullish(),
    reason: z.string().trim().min(3).max(200),
  })
  .strict();

export const transactionQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  from: date.optional(),
  to: date.optional(),
  accountId: uuid.optional(),
  categoryId: uuid.optional(),
  kind: z.enum(["expense", "income", "transfer", "refund"]).optional(),
  status: z.enum(["posted", "void", "reconciled"]).optional(),
  minAmount: z.string().regex(/^\d{1,13}([.,]\d{1,3})?$/).optional(),
  maxAmount: z.string().regex(/^\d{1,13}([.,]\d{1,3})?$/).optional(),
  sort: z.enum(["date_desc", "date_asc", "amount_desc", "amount_asc", "description_asc"]).optional(),
  tag: z.string().trim().max(31).optional(),
  page: z.coerce.number().int().min(1).max(10000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

// ------------------------------------------------ Phase 3 commitments (M14)

export const commitmentSchema = z
  .object({
    kind: z.enum(["expense", "income"]),
    name: z.string().trim().min(1).max(120),
    amount,
    currency: z.string().length(3),
    categoryId: uuid.nullish(),
    financialAccountId: uuid.nullish(),
    frequency: z.enum(["once", "weekly", "monthly", "yearly"]),
    interval: z.number().int().min(1).max(24).optional(),
    startDate: date,
    endDate: date.nullish(),
    monthEndRule: z.enum(["last_day", "skip"]).optional(),
    trialEndsOn: date.nullish(),
    cancelBy: date.nullish(),
  })
  .strict();

export const commitmentDeadlinesSchema = z.object({ trialEndsOn: date.nullable(), cancelBy: date.nullable() }).strict();

export const commitmentStatusSchema = z.object({ status: z.enum(["active", "paused", "cancelled"]) }).strict();

export const occurrenceActionSchema = z
  .object({ action: z.enum(["prepare", "skip", "match", "reschedule"]), dueDate: date, transactionId: uuid.optional(), newDate: date.optional() })
  .strict()
  .refine((v) => v.action !== "match" || !!v.transactionId, { message: "transactionId is required to match", path: ["transactionId"] })
  .refine((v) => v.action !== "reschedule" || !!v.newDate, { message: "newDate is required to reschedule", path: ["newDate"] });

// ------------------------------------------------ Phase 4 members (M24)

const assignableRole = z.enum(["admin", "accountant", "manager", "contributor", "viewer"]);
export const inviteSchema = z.object({ email: z.string().trim().email().max(254), role: assignableRole }).strict();
export const roleSchema = z.object({ role: assignableRole }).strict();
export const grantSchema = z.object({ permission: z.string().regex(/^[a-z_]+:[a-z_]+$/).max(60), effect: z.enum(["allow", "deny"]).nullable() }).strict();

// ------------------------------------------------ Phase 5 alerts & summaries (M11-F15/F17)

export const notificationPrefsSchema = z
  .object({
    tenantId: uuid.nullable(),
    budgetAlerts: z.boolean(),
    summaryFrequency: z.enum(["off", "daily", "weekly", "monthly"]),
    channel: z.enum(["push", "whatsapp"]),
    budgetThreshold: z.number().int().min(50).max(95).optional(),
    summaryHour: z.number().int().min(6).max(22).optional(),
    billReminders: z.boolean().optional(),
    billDaysBefore: z.number().int().min(0).max(7).optional(),
    quietStart: z.number().int().min(0).max(23).nullish(),
    quietEnd: z.number().int().min(0).max(23).nullish(),
  })
  .strict();

export const recurringDismissSchema = z.object({ key: z.string().min(1).max(400) }).strict();

// ------------------------------------------------ M06-F14 tags & notes, M06-F17 duplicates

export const transactionMetaSchema = z
  .object({ notes: z.string().max(1000).nullable().optional(), tags: z.array(z.string().max(40)).max(20).optional() })
  .strict()
  .refine((v) => v.notes !== undefined || v.tags !== undefined, { message: "Nothing to change" });

export const keepDuplicatesSchema = z.object({ ids: z.array(uuid).min(2).max(10) }).strict();

export const bulkUpdateSchema = z
  .object({
    ids: z.array(uuid).min(1).max(100),
    addTags: z.array(z.string().max(40)).max(10).optional(),
    removeTags: z.array(z.string().max(40)).max(10).optional(),
    categoryId: uuid.optional(),
  })
  .strict();

// ------------------------------------------------ M18 goals

const decimal = z.string().trim().regex(/^\d{1,13}([.,]\d{1,3})?$/, "Enter an amount like 1500 or 1500.50");
export const goalSchema = z
  .object({
    kind: z.enum(["target", "emergency"]),
    name: z.string().trim().min(1).max(120),
    currency: z.string().length(3),
    amount: decimal.nullish(),
    dueDate: date.nullish(),
    priority: z.number().int().min(1).max(3).optional(),
    emergencyMonths: z.number().int().min(1).max(24).nullish(),
    essentialMonthly: decimal.nullish(),
    linkedAccountId: uuid.nullish(),
    milestones: z.array(z.number().int().min(1).max(99)).max(5).nullish(),
  })
  .strict();
export const goalMoveSchema = z
  .object({ action: z.enum(["contribute", "withdraw"]), amount: decimal, date, note: z.string().max(200).nullish(), fromAccountId: uuid.nullish() })
  .strict();
export const goalStatusSchema = z.object({ action: z.enum(["archive", "unarchive"]) }).strict();
export const goalScenarioSchema = z.object({ amount: decimal.nullish(), dueDate: date.nullish(), monthly: decimal.nullish() }).strict();
export const goalFundingSchema = z.object({ amount: decimal, currency: z.string().length(3) }).strict();
export const goalFundingApplySchema = z.object({ date, plan: z.array(z.object({ goalId: uuid, amount: decimal })).min(1).max(20) }).strict();

// ------------------------------------------------ M15 loans

export const loanSchema = z
  .object({
    direction: z.enum(["borrowed", "lent"]),
    counterparty: z.string().trim().min(1).max(120),
    amount: decimal,
    currency: z.string().length(3),
    annualRate: z.string().trim().max(8).nullish(),
    termMonths: z.number().int().min(1).max(600),
    startDate: date,
    firstDueDate: date.nullish(),
    cashAccountId: uuid.nullish(),
    reminders: z.boolean().optional(),
    notes: z.string().max(500).nullish(),
  })
  .strict();
export const loanActionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("pay"),
      date,
      installmentNo: z.number().int().min(1).max(601).nullish(),
      amount: decimal.nullish(),
      principal: decimal.nullish(),
      interest: decimal.nullish(),
      cashAccountId: uuid.nullish(),
      note: z.string().max(200).nullish(),
    })
    .strict(),
  z.object({ action: z.literal("writeoff"), date, amount: decimal.nullish(), reason: z.string().trim().min(3).max(300) }).strict(),
  z.object({ action: z.literal("reminders"), enabled: z.boolean() }).strict(),
]);
export const payoffSchema = z.object({ monthlyBudget: decimal }).strict();
export const debtGuidanceSchema = z.object({ monthlyBudget: decimal, rates: z.record(z.string().uuid(), z.string().trim().max(8)).optional().nullable() }).strict();
export const cashflowWarningQuery = z.object({ horizon: z.enum(["d7", "d30", "d90", "m12"]).optional(), scenarioId: z.string().uuid().optional() });
export const goalCoachingQuery = z.object({ goalId: z.string().uuid().optional() });

// ------------------------------------------------ M16 installments / BNPL

export const bnplPlanSchema = z
  .object({
    provider: z.string().trim().min(1).max(80),
    merchant: z.string().trim().min(1).max(120),
    purchaseDate: date,
    price: decimal,
    downPayment: decimal.nullish(),
    currency: z.string().length(3),
    categoryId: uuid,
    cashAccountId: uuid.nullish(),
    count: z.number().int().min(1).max(60).nullish(),
    firstDueDate: date.nullish(),
    feePerInstallment: decimal.nullish(),
    schedule: z.array(z.object({ dueDate: date, amount: decimal, fee: decimal.nullish() }).strict()).max(60).nullish(),
    notes: z.string().max(500).nullish(),
  })
  .strict();
export const bnplActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pay"), no: z.number().int().min(1).max(60), date, cashAccountId: uuid.nullish() }).strict(),
  z.object({ action: z.literal("late_fee"), date, amount: decimal, installmentNo: z.number().int().min(1).max(60).nullish(), cashAccountId: uuid.nullish(), note: z.string().max(200).nullish() }).strict(),
  z.object({ action: z.literal("move"), no: z.number().int().min(1).max(60), dueDate: date }).strict(),
  z.object({ action: z.literal("settle"), date, amount: decimal.nullish(), providerConfirmed: z.boolean(), cashAccountId: uuid.nullish() }).strict(),
]);

// ------------------------------------------------ M17 credit cards

const cardProfileFields = {
  issuer: z.string().trim().max(80).nullish(),
  last4: z.string().trim().max(25).nullish(),
  limit: decimal.nullish(),
  statementDay: z.number().int().min(1).max(28).nullish(),
  dueDays: z.number().int().min(0).max(60).nullish(),
};
export const cardCreateSchema = z
  .object({ name: z.string().trim().min(1).max(80), currency: z.string().length(3), openingBalance: decimal.nullish(), ...cardProfileFields })
  .strict();
export const cardActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("profile"), ...cardProfileFields }).strict(),
  z.object({ action: z.literal("statement"), closeDate: date, dueDate: date.nullish(), statementBalance: decimal, minimumDue: decimal }).strict(),
  z.object({ action: z.literal("pay"), fromAccountId: uuid, amount: decimal, date }).strict(),
  z.object({ action: z.literal("charge"), kind: z.enum(["interest", "annual_fee", "other_fee"]), amount: decimal, date }).strict(),
  z.object({ action: z.literal("points"), points: z.number().int().min(-10_000_000).max(10_000_000), date, note: z.string().max(200).nullish() }).strict(),
  z
    .object({ action: z.literal("cashback"), amount: decimal, date, classification: z.enum(["income", "spending_reduction"]), categoryId: uuid.nullish(), note: z.string().max(200).nullish() })
    .strict(),
]);

// ------------------------------------------------ M18-F09/F11/F12

export const goalPatchSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("archive") }).strict(),
  z.object({ action: z.literal("unarchive") }).strict(),
  z.object({ action: z.literal("milestones"), milestones: z.array(z.number().int().min(1).max(99)).max(5) }).strict(),
  z.object({ action: z.literal("challenge"), period: z.enum(["weekly", "monthly"]), amount: decimal, startDate: date.nullish() }).strict(),
  z.object({ action: z.literal("challenge_off") }).strict(),
]);
export const savingsGroupSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    members: z.number().int().min(2).max(60),
    contribution: decimal,
    currency: z.string().length(3),
    startDate: date,
    myTurn: z.number().int().min(1).max(60),
    cashAccountId: uuid,
  })
  .strict();
export const savingsGroupActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("contribute"), round: z.number().int().min(1).max(60), date }).strict(),
  z.object({ action: z.literal("payout"), date }).strict(),
]);

// ------------------------------------------------ M20/M21 business receivables & payables

const docKind = z.enum(["invoice", "bill"]);
const confidence = z.enum(["high", "medium", "low"]);
export const partySchema = z
  .object({
    kind: z.enum(["client", "supplier"]),
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().email().max(200).nullish().or(z.literal("")),
    phone: z.string().trim().max(30).nullish(),
    taxId: z.string().trim().max(40).nullish(),
    paymentTermsDays: z.number().int().min(0).max(365).nullish(),
    notes: z.string().max(500).nullish(),
  })
  .strict();
export const bizDocSchema = z
  .object({
    kind: docKind,
    partyId: uuid,
    number: z.string().trim().min(1).max(40),
    issueDate: date,
    dueDate: date.nullish(),
    currency: z.string().length(3),
    lines: z
      .array(z.object({ description: z.string().trim().min(1).max(200), quantity: z.string().trim().min(1).max(16), unitPrice: decimal, taxRate: z.string().trim().max(8).nullish(), categoryId: uuid }).strict())
      .min(1)
      .max(50),
    expectedDate: date.nullish(),
    confidence: confidence.nullish(),
    clientId: uuid.nullish(),
    notes: z.string().max(500).nullish(),
    allowDuplicate: z.boolean().optional(),
  })
  .strict();
export const bizDocActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("issue") }).strict(),
  z.object({ action: z.literal("submit") }).strict(),
  z.object({ action: z.literal("approve") }).strict(),
  z.object({ action: z.literal("reject"), reason: z.string().trim().min(1).max(300) }).strict(),
  z.object({ action: z.literal("void") }).strict(),
  z.object({ action: z.literal("credit_note"), amount: decimal, date, note: z.string().max(300).nullish() }).strict(),
  z.object({ action: z.literal("write_off"), amount: decimal.nullish(), date, reason: z.string().trim().min(3).max(300) }).strict(),
  z.object({ action: z.literal("forecast"), expectedDate: date.nullable(), confidence }).strict(),
]);
export const bizPaymentSchema = z
  .object({
    kind: docKind,
    accountId: uuid,
    date,
    allocations: z.array(z.object({ docId: uuid, amount: decimal }).strict()).min(1).max(50),
    note: z.string().max(300).nullish(),
  })
  .strict();
export const businessSettingsSchema = z.object({ billApprovalRequired: z.boolean() }).strict();
export const bizKindQuerySchema = z.object({ kind: z.enum(["invoice", "bill", "client", "supplier"]) });
export const bizReportQuerySchema = z.object({ report: z.enum(["aging_receivables", "aging_payables", "forecast", "profitability", "vendors"]), from: date.optional(), to: date.optional() });

// ------------------------------------------------ M19 investments and assets

export const assetSchema = z
  .object({
    kind: z.enum(["stock", "fund", "property", "vehicle", "gold", "business_equity", "other"]),
    name: z.string().trim().min(1).max(120),
    symbol: z.string().trim().max(20).nullish(),
    investmentAccountId: uuid.nullish(),
    linkedLoanId: uuid.nullish(),
    weightGrams: z.string().trim().max(16).nullish(),
    purity: z.string().trim().max(8).nullish(),
    ownershipPercent: z.string().trim().max(8).nullish(),
    notes: z.string().max(500).nullish(),
    cost: decimal.nullish(),
    acquiredOn: date.nullish(),
    accountId: uuid.nullish(),
    value: decimal.nullish(),
  })
  .strict();
export const assetActionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("trade"),
      kind: z.enum(["buy", "sell", "dividend"]),
      date,
      units: z.string().trim().max(24).nullish(),
      price: decimal.nullish(),
      amount: decimal.nullish(),
      fees: decimal.nullish(),
      accountId: uuid.nullish(),
    })
    .strict(),
  z.object({ action: z.literal("valuation"), date, value: decimal, note: z.string().max(200).nullish() }).strict(),
]);
export const asOfQuerySchema = z.object({ asOf: date.optional() });

// ------------------------------------------------ M22 reports

export const reportQuerySchema = z.object({
  from: date.optional(),
  to: date.optional(),
  compareFrom: date.optional(),
  compareTo: date.optional(),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  a: date.optional(),
  b: date.optional(),
});
export const reportViewSchema = z.object({ name: z.string().trim().min(1).max(60), params: z.record(z.string(), z.string().max(10)) }).strict();

// ------------------------------------------------ M23 forecasting

const pctStr = z.string().trim().max(8).nullish();
export const forecastAssumptionsSchema = z
  .object({
    monthlyIncome: decimal.nullish().or(z.literal("")),
    monthlyExpense: decimal.nullish().or(z.literal("")),
    incomeGrowthPct: pctStr,
    expenseChangePct: pctStr,
    seasonality: z.array(z.number()).length(12).nullish(),
    weightReceivables: z.boolean().optional(),
    confidencePct: z.object({ high: z.number(), medium: z.number(), low: z.number() }).strict().nullish(),
    reserve: decimal.nullish().or(z.literal("")),
    whatIf: z
      .array(z.object({ type: z.enum(["purchase", "expense", "income", "loan"]), label: z.string().trim().min(1).max(80), date, amount: decimal, months: z.number().int().min(1).max(360).nullish(), ratePct: pctStr }).strict())
      .max(20)
      .optional(),
  })
  .strict();
export const forecastScenarioSchema = z.object({ name: z.string().trim().min(1).max(60), variant: z.enum(["base", "best", "worst", "custom"]), assumptions: forecastAssumptionsSchema }).strict();
export const forecastQuerySchema = z.object({
  horizon: z.enum(["d7", "d30", "d90", "m12"]).optional(),
  endDate: date.optional(),
  scenarioId: uuid.optional(),
  cash: decimal.optional(),
  burn: decimal.optional(),
  fixed: decimal.optional(),
  margin: z.string().max(8).optional(),
  goalId: uuid.optional(),
  monthly: decimal.optional(),
});
export const forecastSnapshotSchema = z.object({ endDate: date, scenarioId: uuid.nullish() }).strict();

// ------------------------------------------------ M01 dashboard

const widgetId = z.enum(["summary", "cash", "upcoming", "trend", "categories", "budgets"]);
export const dashboardQuerySchema = z.object({
  preset: z.enum(["today", "week", "month", "quarter", "year", "ytd", "all"]).optional(),
  from: date.optional(),
  to: date.optional(),
  asOf: date.optional(),
});
export const dashboardPrefsSchema = z.object({
  order: z.array(widgetId).max(6).optional(),
  hidden: z.array(widgetId).max(6).optional(),
  mask: z.boolean().optional(),
});

// ------------------------------------------------ M03 business finance

export const financeSettingsSchema = z.object({ lockedThrough: date.nullable().optional(), ownerDrawAs: z.enum(["drawings", "dividends"]).optional() }).strict();
export const ownerFlowSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("contribution"), accountId: uuid, amount: decimal, date, as: z.enum(["equity", "loan"]), description: z.string().max(200).nullish() }).strict(),
  z.object({ action: z.literal("withdrawal"), accountId: uuid, amount: decimal, date, description: z.string().max(200).nullish() }).strict(),
]);
export const reimbursableSchema = z.object({ payee: z.string().trim().min(1).max(80), categoryId: uuid, amount: decimal, date, description: z.string().max(200).nullish() }).strict();
export const settleReimbursementSchema = z.object({ accountId: uuid, date }).strict();
export const costClassSchema = z.object({ categoryId: uuid, costClass: z.enum(["direct", "overhead"]).nullable() }).strict();
export const dimensionSchema = z.object({ kind: z.enum(["project", "cost_center"]), name: z.string().trim().min(1).max(80) }).strict();
export const assignDimensionsSchema = z.object({ transactionId: uuid, projectId: uuid.nullable().optional(), costCenterId: uuid.nullable().optional() }).strict();
export const fixedAssetSchema = z.object({ name: z.string().trim().min(1).max(120), cost: decimal, salvage: decimal.nullish(), lifeMonths: z.number().int().min(1).max(600), acquiredOn: date, paidFromAccountId: uuid }).strict();
export const depreciationRunSchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict();
export const statementQuerySchema = z.object({
  report: z.enum(["pnl", "balance-sheet", "vat"]),
  from: date.optional(),
  to: date.optional(),
  asOf: date.optional(),
  basis: z.enum(["accrual", "cash"]).optional(),
  by: z.enum(["project", "cost_center"]).optional(),
});

// ------------------------------------------------ M04 consolidated

export const groupReportQuerySchema = z.object({ scope: z.enum(["all", "businesses"]).optional(), from: date, to: date, asOf: date.optional(), view: z.enum(["full", "ownership"]).optional() });
export const groupCurrencySchema = z.object({ reportingCurrency: z.string().length(3) }).strict();
export const groupRateSchema = z.object({ from: z.string().length(3), to: z.string().length(3), rate: z.string().trim().max(26), asOf: date, source: z.string().max(120).nullish() }).strict();
export const groupOwnershipSchema = z.object({ workspaceId: uuid, ownershipPct: z.string().trim().max(6), stakeAssetId: uuid.nullish() }).strict();
export const groupLinkSchema = z.object({ kind: z.enum(["transfer", "owner_contribution", "owner_distribution", "intercompany"]), aTransactionId: uuid, bTransactionId: uuid, note: z.string().max(200).nullish() }).strict();

// ------------------------------------------------ M02 personal finance

export const personalQuerySchema = z.object({
  report: z.enum(["summary", "family", "giving", "health"]),
  from: date.optional(),
  to: date.optional(),
  year: z.coerce.number().int().optional(),
  asOf: date.optional(),
  recipients: z.string().max(2000).optional(),
});
export const categoryUpdateSchema = z.object({ nameAr: z.string().max(60).optional(), nameEn: z.string().max(60).optional(), spendingClass: z.enum(["essential", "discretionary"]).nullable().optional() }).strict();
export const recipientSchema = z.object({ name: z.string().trim().min(1).max(80), relation: z.string().max(40).nullish() }).strict();
export const assignRecipientSchema = z.object({ transactionId: uuid, recipientId: uuid.nullable() }).strict();
export const paidOnBehalfSchema = z.object({ person: z.string().trim().min(1).max(80), accountId: uuid, amount: decimal, date, description: z.string().max(200).nullish() }).strict();
export const repaymentSchema = z.object({ accountId: uuid, amount: decimal, date }).strict();
export const givingTargetSchema = z.object({ year: z.number().int().min(2000).max(2100), amount: decimal.nullable() }).strict();

// ------------------------------------------------ M05 accounts

export const debitCardSchema = z.object({ name: z.string().trim().min(1).max(120), linkedAccountId: uuid, maskedIdentifier: z.string().trim().max(32).nullish() }).strict();
export const accountUpdateSchema = z
  .object({ name: z.string().max(120).optional(), institutionName: z.string().max(120).nullish(), maskedIdentifier: z.string().max(32).nullish(), groupLabel: z.string().max(60).nullish(), archived: z.boolean().optional() })
  .strict();
export const accountMoveSchema = z.object({ direction: z.enum(["up", "down"]) }).strict();
export const accountOrderSchema = z.object({ ids: z.array(uuid).min(1).max(200) }).strict();
export const historyQuerySchema = z.object({ from: date, to: date });
export const reconcileSchema = z.object({ statementDate: date, statementBalance: z.string().trim().min(1).max(32), adjust: z.boolean().optional(), fxRate: z.string().max(24).nullish() }).strict();
export const pendingSchema = z.object({ pending: z.boolean() }).strict();

// ------------------------------------------------ M12 budget planning

const monthStr = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const budgetPlanQuerySchema = z.object({
  view: z.enum(["month", "year", "averages", "periods", "envelopes", "suggest", "templates", "scenario"]),
  month: monthStr.optional(),
  year: z.coerce.number().int().optional(),
  from: z.string().max(10).optional(),
  to: z.string().max(10).optional(),
  categoryId: uuid.optional(),
  savingsTarget: z.string().max(32).optional(),
});
export const targetSchema = z.object({ categoryId: uuid, month: monthStr.nullish(), amount: z.string().trim().max(32).nullish(), snoozed: z.boolean().optional() }).strict();
export const periodBudgetSchema = z.object({ categoryId: uuid, period: z.enum(["week", "year", "custom"]), startDate: date, endDate: date.nullish(), amount: decimal }).strict();
export const allocateSchema = z.object({ month: monthStr, categoryId: uuid, amount: z.string().trim().min(1).max(32), mode: z.enum(["set", "add"]).optional().nullable(), expected: z.string().trim().max(32).optional().nullable() }).strict();
export const moveAllocationSchema = z.object({ month: monthStr, fromCategoryId: uuid, toCategoryId: uuid, amount: decimal }).strict();
export const monthOnlySchema = z.object({ month: monthStr }).strict();
export const envelopePolicySchema = z.object({ categoryId: uuid, policy: z.enum(["reset", "carry", "refill"]), refill: z.string().trim().max(32).nullish() }).strict();
export const templateSaveSchema = z.object({ name: z.string().trim().min(1).max(80), month: monthStr }).strict();
export const templateApplySchema = z.object({ month: monthStr, workspaceId: uuid.nullish(), apply: z.boolean() }).strict();

// ------------------------------------------------------------------ M07 statement import
const col = z.number().int().min(0).max(200);
export const statementUploadSchema = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    contentBase64: z.string().min(1).max(2_900_000),
    accountId: uuid,
    delimiter: z.enum([",", ";", "\t", "|"]).nullish(),
    encoding: z.enum(["auto", "utf-8", "windows-1256"]).optional(),
    sheet: z.string().max(100).nullish(),
  })
  .strict();
export const statementMappingSchema = z
  .object({
    mapping: z
      .object({
        headerRow: z.number().int().min(-1).max(5000),
        date: col,
        valueDate: col.nullish(),
        description: col,
        amount: col.nullish(),
        debit: col.nullish(),
        credit: col.nullish(),
        balance: col.nullish(),
        reference: col.nullish(),
        positiveIs: z.enum(["in", "out"]).optional(),
      })
      .strict()
      .nullish(),
    dateFormat: z.enum(["YMD", "DMY", "MDY"]).nullish(),
    openingBalance: z.string().trim().max(32).nullish(),
    closingBalance: z.string().trim().max(32).nullish(),
  })
  .strict();
export const statementRowSchema = z
  .object({
    occurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    description: z.string().max(300).nullish(),
    amount: z.string().trim().min(1).max(32).optional(),
    categoryId: uuid.nullish(),
    status: z.enum(["approved", "rejected", "pending"]).optional(),
  })
  .strict();
export const statementBulkSchema = z.object({ from: z.enum(["pending", "approved", "rejected", "duplicate"]), to: z.enum(["approved", "rejected"]) }).strict();
export const statementCommitSchema = z.object({ reconcile: z.boolean().optional() }).strict();
export const statementRollbackSchema = z.object({ reason: z.string().trim().min(1).max(200) }).strict();
export const sheetMigrationSchema = z
  .object({
    dryRun: z.boolean(),
    fileName: z.string().trim().min(1).max(200),
    contentBase64: z.string().min(1).max(2_900_000),
    accountId: uuid.nullish(),
    dateFormat: z.enum(["YMD", "DMY", "MDY"]).nullish(),
  })
  .strict();

// ------------------------------------------------------------------ M08 bank alerts
export const smsExtractSchema = z.object({ text: z.string().min(1).max(5000) }).strict();
export const smsScreenshotSchema = z.object({ imageBase64: z.string().min(1).max(5_600_000), mediaType: z.enum(["image/png", "image/jpeg", "image/webp"]) }).strict();
export const smsChooseSchema = z.object({ accountId: uuid }).strict();
export const smsRetentionSchema = z.object({ retentionDays: z.number().int().min(1).max(365) }).strict();

// ------------------------------------------------------------------ M09 receipts
export const receiptTextSchema = z.object({ text: z.string().min(1).max(8000) }).strict();
export const receiptFileSchema = z
  .object({ fileBase64: z.string().min(1).max(7_000_000), mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "application/pdf"]), fileName: z.string().max(200).nullish(), camera: z.boolean().optional() })
  .strict();
export const receiptAttachSchema = z.object({ transactionId: uuid }).strict();
export const receiptQuerySchema = z.object({ q: z.string().max(100).optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), format: z.enum(["json", "csv"]).optional() }).strict();

// ------------------------------------------------------------------ M06-F13 merchants, M10-F06 rules
const opt = (n: number) => z.string().trim().max(n).nullish();
export const merchantCreateSchema = z.object({ name: z.string().trim().min(1).max(80), aliases: z.array(z.string().trim().min(1).max(80)).max(20).optional(), aliasesText: z.string().max(800).optional(), phone: opt(30), website: opt(200), notes: opt(300) }).strict();
export const merchantUpdateSchema = z
  .object({ name: z.string().trim().min(1).max(80).optional(), addAliases: z.array(z.string().trim().min(1).max(80)).max(20).optional(), removeAliasIds: z.array(uuid).max(50).optional(), alias: z.string().trim().min(1).max(80).optional(), phone: opt(30), website: opt(200), notes: opt(300) })
  .strict();
export const ruleCreateSchema = z
  .object({ merchantId: uuid.nullish(), phrase: opt(80), kind: z.enum(["expense", "income"]).nullish(), categoryId: uuid.nullish(), financialAccountId: uuid.nullish(), priority: z.number().int().min(1).max(1000).optional() })
  .strict();
export const ruleToggleSchema = z.object({ active: z.boolean() }).strict();
