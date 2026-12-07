import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { matchRule, normMerchant, phraseIn, type CompiledRule } from "@/lib/capture/merchant";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { automationRules, categories, financialAccounts, merchantAliases, merchants } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { workspaceMoneySettings } from "./ledger";

/**
 * M06-F13 merchant directory: one merchant, many spellings ("CARREFOUR MOE 123", "Carrefour Mall of the Emirates").
 * Transactions keep their raw description; the directory only maps normalised text to a merchant.
 *
 * M10-F06 user rules: "merchant or phrase → category and/or account", lowest priority number first.
 * A matching rule wins over parser keywords, history and AI suggestions in every capture path (typed/voice/
 * WhatsApp preview, bank SMS, receipts, statement import). It never bypasses validation: a category of the
 * wrong kind or an archived category/account is ignored, and posting still runs every normal check.
 */

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);

async function loadMerchant(db: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [m] = await db.select().from(merchants).where(and(eq(merchants.id, id), eq(merchants.tenantId, ctx.tenantId)));
  if (!m) throw notFound("Merchant not found");
  return m;
}

async function addAliases(db: DbExecutor, ctx: WorkspaceContext, merchantId: string, aliases: string[]) {
  for (const raw of aliases) {
    const alias = raw.trim().slice(0, 80);
    const n = normMerchant(alias);
    if (!n) continue;
    const [taken] = await db.select({ merchantId: merchantAliases.merchantId }).from(merchantAliases).where(and(eq(merchantAliases.tenantId, ctx.tenantId), eq(merchantAliases.aliasNorm, n)));
    if (taken && taken.merchantId !== merchantId) throw conflict(`"${alias}" already belongs to another merchant`);
    if (!taken) await db.insert(merchantAliases).values({ tenantId: ctx.tenantId, merchantId, alias, aliasNorm: n });
  }
}

export async function createMerchant(ctx: WorkspaceContext, input: { name: string; aliases?: string[]; phone?: string | null; website?: string | null; notes?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "categories:write");
  const name = input.name.trim().slice(0, 80);
  if (!name || !normMerchant(name)) throw invalid("name", "Enter the merchant name", "required");
  return getDb().transaction(async (tx) => {
    const [m] = await tx
      .insert(merchants)
      .values({ tenantId: ctx.tenantId, name, phone: input.phone?.trim().slice(0, 30) || null, website: input.website?.trim().slice(0, 200) || null, notes: input.notes?.trim().slice(0, 300) || null })
      .returning({ id: merchants.id });
    await addAliases(tx, ctx, m.id, [name, ...(input.aliases ?? [])]);
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "merchant.created", entityType: "merchant", entityId: m.id, after: { name }, request });
    return { id: m.id };
  });
}

export async function updateMerchant(ctx: WorkspaceContext, id: string, input: { name?: string; addAliases?: string[]; removeAliasIds?: string[]; phone?: string | null; website?: string | null; notes?: string | null }) {
  assertPermission(ctx, "categories:write");
  await getDb().transaction(async (tx) => {
    await loadMerchant(tx, ctx, id);
    const patch: Partial<typeof merchants.$inferInsert> = { updatedAt: new Date() };
    if (input.name !== undefined) {
      if (!input.name.trim()) throw invalid("name", "Enter the merchant name", "required");
      patch.name = input.name.trim().slice(0, 80);
    }
    if (input.phone !== undefined) patch.phone = input.phone?.trim().slice(0, 30) || null;
    if (input.website !== undefined) patch.website = input.website?.trim().slice(0, 200) || null;
    if (input.notes !== undefined) patch.notes = input.notes?.trim().slice(0, 300) || null;
    await tx.update(merchants).set(patch).where(eq(merchants.id, id));
    if (input.removeAliasIds?.length) await tx.delete(merchantAliases).where(and(eq(merchantAliases.tenantId, ctx.tenantId), eq(merchantAliases.merchantId, id), inArray(merchantAliases.id, input.removeAliasIds)));
    if (input.addAliases?.length) await addAliases(tx, ctx, id, input.addAliases);
  });
  return (await listMerchants(ctx)).find((m) => m.id === id)!;
}

export async function deleteMerchant(ctx: WorkspaceContext, id: string) {
  assertPermission(ctx, "categories:write");
  await loadMerchant(getDb(), ctx, id);
  await getDb().delete(merchants).where(and(eq(merchants.id, id), eq(merchants.tenantId, ctx.tenantId)));
  return { id };
}

/** Directory with each merchant's spellings and its posted spending over the last 12 months (raw text untouched). */
export async function listMerchants(ctx: WorkspaceContext) {
  assertPermission(ctx, "transactions:read");
  const db = getDb();
  const ms = await db.select().from(merchants).where(eq(merchants.tenantId, ctx.tenantId)).orderBy(asc(merchants.name));
  const als = await db.select().from(merchantAliases).where(eq(merchantAliases.tenantId, ctx.tenantId));
  const { base } = await workspaceMoneySettings(ctx);
  const txs = (await db.execute(sql`
    select t.description, t.amount_minor::text as amount, t.currency
    from transactions t
    where t.tenant_id = ${ctx.tenantId} and t.kind = 'expense' and t.status in ('posted', 'reconciled') and t.description is not null
      and t.occurred_at >= now() - interval '365 days'
    order by t.occurred_at desc limit 5000`)) as unknown as { description: string; amount: string; currency: string }[];
  const normed = txs.map((t) => ({ n: normMerchant(t.description), raw: t.description, minor: BigInt(t.amount), cur: t.currency }));
  const canSee = ctx.permissions.has("reports:read");
  return ms.map((m) => {
    const aliases = als.filter((a) => a.merchantId === m.id);
    const hits = normed.filter((t) => aliases.some((a) => phraseIn(t.n, a.aliasNorm)) && t.cur === base);
    const spent = hits.reduce((a, t) => a + t.minor, 0n);
    return {
      id: m.id,
      name: m.name,
      phone: m.phone,
      website: m.website,
      notes: m.notes,
      aliases: aliases.map((a) => ({ id: a.id, alias: a.alias })),
      count: hits.length,
      rawSpellings: [...new Set(hits.map((h) => h.raw))].slice(0, 10),
      spent: canSee ? (isCurrencyCode(base) ? Money.ofMinor(spent, base as CurrencyCode).toDecimalString() : spent.toString()) : null,
    };
  });
}

/** Frequent descriptions that are not in the directory yet (to add in one tap). */
export async function merchantSuggestions(ctx: WorkspaceContext) {
  assertPermission(ctx, "transactions:read");
  const db = getDb();
  const als = await db.select({ n: merchantAliases.aliasNorm }).from(merchantAliases).where(eq(merchantAliases.tenantId, ctx.tenantId));
  const rows = (await db.execute(sql`
    select description from transactions where tenant_id = ${ctx.tenantId} and kind = 'expense' and status in ('posted', 'reconciled') and description is not null
    order by occurred_at desc limit 2000`)) as unknown as { description: string }[];
  const groups = new Map<string, { n: string; samples: Set<string>; count: number }>();
  for (const r of rows) {
    const n = normMerchant(r.description);
    if (!n || n.length < 3 || als.some((a) => phraseIn(n, a.n))) continue;
    const g = groups.get(n) ?? { n, samples: new Set(), count: 0 };
    g.samples.add(r.description);
    g.count++;
    groups.set(n, g);
  }
  return [...groups.values()].filter((g) => g.count >= 2).sort((a, b) => b.count - a.count).slice(0, 10).map((g) => ({ name: g.n, count: g.count, samples: [...g.samples].slice(0, 3) }));
}

/** The directory merchant named in a piece of text (longest matching spelling). */
export async function merchantOf(ctx: WorkspaceContext, text: string, db: DbExecutor = getDb()) {
  const n = normMerchant(text);
  if (!n) return null;
  const als = await db.select({ merchantId: merchantAliases.merchantId, n: merchantAliases.aliasNorm }).from(merchantAliases).where(eq(merchantAliases.tenantId, ctx.tenantId));
  const hit = als.filter((a) => phraseIn(n, a.n)).sort((a, b) => b.n.length - a.n.length)[0];
  if (!hit) return null;
  const [m] = await db.select({ id: merchants.id, name: merchants.name }).from(merchants).where(eq(merchants.id, hit.merchantId));
  return m ?? null;
}

// ------------------------------------------------------------------ rules (M10-F06)

export interface RuleInput {
  merchantId?: string | null;
  phrase?: string | null;
  kind?: "expense" | "income" | null;
  categoryId?: string | null;
  financialAccountId?: string | null;
  priority?: number;
}

export async function createRule(ctx: WorkspaceContext, input: RuleInput, request?: RequestMeta) {
  assertPermission(ctx, "categories:write");
  const phrase = input.phrase?.trim() || null;
  if (!!input.merchantId === !!phrase) throw invalid("phrase", "Choose a merchant or type a phrase", "target");
  if (phrase && !normMerchant(phrase)) throw invalid("phrase", "The phrase needs letters", "invalid");
  if (!input.categoryId && !input.financialAccountId) throw invalid("categoryId", "Choose a category or an account", "action");
  const priority = input.priority ?? 100;
  if (!Number.isInteger(priority) || priority < 1 || priority > 1000) throw invalid("priority", "1 to 1000", "range");
  return getDb().transaction(async (tx) => {
    if (input.merchantId) await loadMerchant(tx, ctx, input.merchantId);
    let kind = input.kind ?? null;
    if (input.categoryId) {
      const [c] = await tx.select({ kind: categories.kind }).from(categories).where(and(eq(categories.id, input.categoryId), eq(categories.tenantId, ctx.tenantId), isNull(categories.archivedAt)));
      if (!c) throw invalid("categoryId", "Category not found in this workspace", "not_found");
      if (kind && c.kind !== kind) throw invalid("categoryId", "The category kind does not match the rule", "kind_mismatch");
      kind = c.kind;
    }
    if (input.financialAccountId) {
      const [a] = await tx.select({ id: financialAccounts.id }).from(financialAccounts).where(and(eq(financialAccounts.id, input.financialAccountId), eq(financialAccounts.tenantId, ctx.tenantId), isNull(financialAccounts.archivedAt)));
      if (!a) throw invalid("financialAccountId", "Account not found in this workspace", "not_found");
    }
    const [r] = await tx
      .insert(automationRules)
      .values({ tenantId: ctx.tenantId, priority, merchantId: input.merchantId ?? null, phrase: phrase?.slice(0, 80) ?? null, kind, categoryId: input.categoryId ?? null, financialAccountId: input.financialAccountId ?? null, createdByUserId: ctx.userId })
      .returning({ id: automationRules.id });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "rule.created", entityType: "automation_rule", entityId: r.id, after: { ...input }, request });
    return { id: r.id };
  });
}

export async function setRuleActive(ctx: WorkspaceContext, id: string, active: boolean) {
  assertPermission(ctx, "categories:write");
  const r = await getDb().update(automationRules).set({ active }).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, ctx.tenantId))).returning({ id: automationRules.id });
  if (!r.length) throw notFound("Rule not found");
  return { id, active };
}

export async function deleteRule(ctx: WorkspaceContext, id: string) {
  assertPermission(ctx, "categories:write");
  const r = await getDb().delete(automationRules).where(and(eq(automationRules.id, id), eq(automationRules.tenantId, ctx.tenantId))).returning({ id: automationRules.id });
  if (!r.length) throw notFound("Rule not found");
  return { id };
}

export async function listRules(ctx: WorkspaceContext) {
  assertPermission(ctx, "transactions:read");
  const rows = await getDb()
    .select({ r: automationRules, merchant: merchants.name, cat: categories.nameAr, catEn: categories.nameEn, account: financialAccounts.name })
    .from(automationRules)
    .leftJoin(merchants, eq(merchants.id, automationRules.merchantId))
    .leftJoin(categories, eq(categories.id, automationRules.categoryId))
    .leftJoin(financialAccounts, eq(financialAccounts.id, automationRules.financialAccountId))
    .where(eq(automationRules.tenantId, ctx.tenantId))
    .orderBy(asc(automationRules.priority), asc(automationRules.createdAt));
  return rows.map(({ r, merchant, cat, catEn, account }) => ({
    id: r.id,
    priority: r.priority,
    target: merchant ?? r.phrase ?? "",
    merchantId: r.merchantId,
    phrase: r.phrase,
    kind: r.kind,
    categoryId: r.categoryId,
    categoryNameAr: cat,
    categoryNameEn: catEn,
    financialAccountId: r.financialAccountId,
    accountName: account,
    active: r.active,
  }));
}

/** Active rules ready for the pure matcher. */
export async function compiledRules(ctx: WorkspaceContext, db: DbExecutor = getDb()): Promise<CompiledRule[]> {
  const rules = await db.select().from(automationRules).where(and(eq(automationRules.tenantId, ctx.tenantId), eq(automationRules.active, true)));
  if (!rules.length) return [];
  const mIds = rules.map((r) => r.merchantId).filter((x): x is string => !!x);
  const als = mIds.length ? await db.select({ merchantId: merchantAliases.merchantId, n: merchantAliases.aliasNorm }).from(merchantAliases).where(and(eq(merchantAliases.tenantId, ctx.tenantId), inArray(merchantAliases.merchantId, mIds))) : [];
  return rules.map((r) => ({
    id: r.id,
    priority: r.priority,
    phrases: r.merchantId ? als.filter((a) => a.merchantId === r.merchantId).map((a) => a.n) : [normMerchant(r.phrase ?? "")],
    kind: (r.kind as "expense" | "income" | null) ?? null,
    categoryId: r.categoryId,
    accountId: r.financialAccountId,
  }));
}

/**
 * The rule outcome for one piece of text, re-validated now: an archived or wrong-kind category, or an
 * archived account, is dropped (the rule never overrides validation).
 */
export async function applyRules(ctx: WorkspaceContext, text: string, kind: "expense" | "income", db: DbExecutor = getDb(), rules?: CompiledRule[]) {
  const r = matchRule(rules ?? (await compiledRules(ctx, db)), text, kind);
  if (!r) return null;
  let categoryId: string | null = null;
  let accountId: string | null = null;
  if (r.categoryId) {
    const [c] = await db.select({ kind: categories.kind }).from(categories).where(and(eq(categories.id, r.categoryId), eq(categories.tenantId, ctx.tenantId), isNull(categories.archivedAt)));
    if (c && c.kind === kind) categoryId = r.categoryId;
  }
  if (r.accountId) {
    const [a] = await db.select({ id: financialAccounts.id }).from(financialAccounts).where(and(eq(financialAccounts.id, r.accountId), eq(financialAccounts.tenantId, ctx.tenantId), isNull(financialAccounts.archivedAt)));
    if (a) accountId = r.accountId;
  }
  if (!categoryId && !accountId) return null;
  return { ruleId: r.id, categoryId, accountId };
}
