import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { assetTrades, assets, assetValuations, financialAccounts, ledgerAccounts, loans, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { accountForPosting, nextCode, parseAmountMinor, postTransaction, systemLedger, workspaceMoneySettings, type LineInput } from "./ledger";
import { ensureCategory, getLoan, line } from "./loans";

/**
 * Investments and assets (M19).
 *
 * Each asset has its own ledger account (14xx) that carries its COST BASIS.
 *   Buy:       DR asset (units x price) + DR expense «رسوم استثمار» (fees) / CR cash (or opening equity if already owned).
 *   Sell:      DR cash (proceeds - fees) / CR asset (average cost of units sold) / CR income «أرباح استثمار» or DR expense «خسائر استثمار».
 *   Dividend:  DR cash / CR income «توزيعات ودخل استثمار». Never disposal proceeds.
 * Valuations are stored with their date and never post: a revaluation is not income and not cash.
 * Realized results use the average-cost basis. Market price feeds are not built (no licensed source).
 */

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const roundDiv = (a: bigint, b: bigint) => (b === 0n ? 0n : a >= 0n ? (a * 2n + b) / (2n * b) : -((-a * 2n + b) / (2n * b)));
const MICRO = 1_000_000n;
const STALE_DAYS = 30;
const LIVE = ["posted", "reconciled"] as const;

export type AssetKind = (typeof assets.$inferSelect)["kind"];
const UNIT_KINDS = new Set<AssetKind>(["stock", "fund"]);
export const ASSET_GROUP: Record<AssetKind, "investments" | "assets"> = { stock: "investments", fund: "investments", business_equity: "investments", gold: "assets", property: "assets", vehicle: "assets", other: "assets" };

/** "10" / "2.5" / "0.123456" → micro-units. */
export function parseUnits(s: string, path = "units") {
  const t = s.trim().replace(",", ".");
  if (!/^\d{1,13}(\.\d{1,6})?$/.test(t)) throw invalid(path, "Enter units like 10 or 2.5", "invalid");
  const [i, f = ""] = t.split(".");
  const v = BigInt(i) * MICRO + BigInt((f + "000000").slice(0, 6));
  if (v <= 0n) throw invalid(path, "Units must be more than zero", "too_small");
  return v;
}
const unitsText = (micro: bigint) => {
  const i = micro / MICRO;
  const f = (micro % MICRO).toString().padStart(6, "0").replace(/0+$/, "");
  return f ? `${i}.${f}` : i.toString();
};
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

// ------------------------------------------------------------------ create

export interface AssetInput {
  kind: AssetKind;
  name: string;
  symbol?: string | null;
  investmentAccountId?: string | null;
  linkedLoanId?: string | null;
  weightGrams?: string | null;
  purity?: string | null;
  ownershipPercent?: string | null;
  notes?: string | null;
  /** Non-unit assets: acquisition cost and date; paid from accountId, or already owned (opening equity) when it is empty. */
  cost?: string | null;
  acquiredOn?: string | null;
  accountId?: string | null;
  /** Optional first valuation (whole value, unit price, or price per gram of pure gold). */
  value?: string | null;
}

export async function createAsset(ctx: WorkspaceContext, input: AssetInput, request?: RequestMeta) {
  assertPermission(ctx, "accounts:write");
  assertPermission(ctx, "transactions:post");
  const id = await getDb().transaction(async (tx) => {
    const { base, timezone } = await workspaceMoneySettings(ctx, tx);
    const today = todayIn(timezone);
    const name = input.name.trim();
    if (!name) throw invalid("name", "Enter a name");
    let weight: string | null = null;
    let purity: string | null = null;
    if (input.kind === "gold") {
      if (!input.weightGrams || !/^\d{1,9}(\.\d{1,3})?$/.test(input.weightGrams.trim()) || Number(input.weightGrams) <= 0) throw invalid("weightGrams", "Enter the weight in grams, like 25 or 11.66", "required");
      const p = (input.purity ?? "").trim();
      const fine = /^\d{1,2}k$/i.test(p) ? Number(p.slice(0, -1)) / 24 : Number(p);
      if (!Number.isFinite(fine) || fine <= 0 || fine > 1) throw invalid("purity", "Enter purity as 22k or 0.916", "required");
      weight = input.weightGrams.trim();
      purity = fine.toFixed(4);
    }
    let ownershipBp: number | null = null;
    if (input.kind === "business_equity") {
      const pct = Number((input.ownershipPercent ?? "").trim());
      if (!Number.isFinite(pct) || pct <= 0 || pct > 100) throw invalid("ownershipPercent", "Enter your ownership share, 0-100%", "required");
      ownershipBp = Math.round(pct * 100);
    }
    if (input.investmentAccountId) {
      const [fa] = await tx.select({ kind: financialAccounts.kind }).from(financialAccounts).where(and(eq(financialAccounts.id, input.investmentAccountId), eq(financialAccounts.tenantId, ctx.tenantId)));
      if (!fa || fa.kind !== "investment") throw invalid("investmentAccountId", "Choose an investment account", "invalid");
    }
    if (input.linkedLoanId) {
      if (input.kind !== "property" && input.kind !== "vehicle" && input.kind !== "other") throw invalid("linkedLoanId", "Only a property, vehicle or other asset can have financing", "invalid");
      const [l] = await tx.select({ direction: loans.direction }).from(loans).where(and(eq(loans.id, input.linkedLoanId), eq(loans.tenantId, ctx.tenantId)));
      if (!l || l.direction !== "borrowed") throw invalid("linkedLoanId", "Choose a loan you borrowed", "invalid");
    }
    const [root] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.tenantId, ctx.tenantId), eq(ledgerAccounts.code, "1000")));
    const code = await nextCode(tx, ctx.tenantId, "14");
    const [la] = await tx
      .insert(ledgerAccounts)
      .values({ tenantId: ctx.tenantId, code, nameAr: `أصل: ${name}`.slice(0, 120), nameEn: `Asset: ${name}`.slice(0, 120), accountClass: "asset", parentId: root?.id ?? null, currency: base })
      .returning({ id: ledgerAccounts.id });
    const [a] = await tx
      .insert(assets)
      .values({
        tenantId: ctx.tenantId, kind: input.kind, name, symbol: input.symbol?.trim().toUpperCase() || null, currency: base, ledgerAccountId: la.id,
        investmentAccountId: input.investmentAccountId || null, linkedLoanId: input.linkedLoanId || null, weightGrams: weight, purity, ownershipBp,
        notes: input.notes?.trim() || null, createdByUserId: ctx.userId,
      })
      .returning();
    if (input.cost && !UNIT_KINDS.has(input.kind)) {
      const cost = parseAmountMinor(input.cost, base, "cost");
      await postTrade(tx, ctx, a, { kind: "buy", date: input.acquiredOn || today, amountMinor: cost, feesMinor: 0n, units: null, accountId: input.accountId || null });
    }
    if (input.value) {
      const v = parseAmountMinor(input.value, base, "value");
      await tx.insert(assetValuations).values({ tenantId: ctx.tenantId, assetId: a.id, valuedOn: input.acquiredOn || today, ...(UNIT_KINDS.has(input.kind) || input.kind === "gold" ? { unitPriceMinor: v } : { valueMinor: v }), createdByUserId: ctx.userId });
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "asset.created", entityType: "asset", entityId: a.id, after: { kind: a.kind, name }, request });
    return a.id;
  });
  return getAsset(ctx, id);
}

// ------------------------------------------------------------------ trades

type AssetRow = typeof assets.$inferSelect;

async function postTrade(
  tx: DbExecutor,
  ctx: WorkspaceContext,
  a: AssetRow,
  t: { kind: "buy" | "sell" | "dividend"; date: string; amountMinor: bigint; feesMinor: bigint; units: bigint | null; accountId: string | null; costMinor?: bigint },
) {
  const cur = a.currency;
  let cash: string;
  if (t.accountId) {
    const acc = await accountForPosting(tx, ctx, t.accountId, "accountId");
    if (acc.currency !== cur) throw invalid("accountId", `Choose a ${cur} account`, "currency_mismatch");
    cash = acc.ledgerAccountId;
  } else {
    if (t.kind !== "buy") throw invalid("accountId", "Choose the account the money went to", "required");
    cash = (await systemLedger(tx, ctx.tenantId, "opening_balance_equity")).id;
  }
  const lines: LineInput[] = [];
  let realized: bigint | null = null;
  let description: string;
  if (t.kind === "buy") {
    lines.push(line(a.ledgerAccountId, "debit", t.amountMinor, cur));
    if (t.feesMinor > 0n) lines.push(line((await systemLedger(tx, ctx.tenantId, "expense")).id, "debit", t.feesMinor, cur, await ensureCategory(tx, ctx.tenantId, "investment_fees", "expense", "رسوم استثمار", "Investment fees")));
    lines.push(line(cash, "credit", t.amountMinor + t.feesMinor, cur));
    description = `شراء ${a.name}`;
  } else if (t.kind === "sell") {
    const cost = t.costMinor ?? 0n;
    const net = t.amountMinor - t.feesMinor;
    if (net < 0n) throw invalid("fees", "Fees cannot be more than the proceeds", "invalid");
    realized = net - cost;
    if (net > 0n) lines.push(line(cash, "debit", net, cur));
    if (realized < 0n) lines.push(line((await systemLedger(tx, ctx.tenantId, "expense")).id, "debit", -realized, cur, await ensureCategory(tx, ctx.tenantId, "investment_losses", "expense", "خسائر استثمار محققة", "Realized investment losses")));
    if (cost > 0n) lines.push(line(a.ledgerAccountId, "credit", cost, cur));
    if (realized > 0n) lines.push(line((await systemLedger(tx, ctx.tenantId, "income")).id, "credit", realized, cur, await ensureCategory(tx, ctx.tenantId, "investment_gains", "income", "أرباح استثمار محققة", "Realized investment gains")));
    description = `بيع ${a.name}`;
  } else {
    lines.push(line(cash, "debit", t.amountMinor, cur), line((await systemLedger(tx, ctx.tenantId, "income")).id, "credit", t.amountMinor, cur, await ensureCategory(tx, ctx.tenantId, "dividends", "income", "توزيعات ودخل استثمار", "Dividends and investment income")));
    description = `توزيعات ${a.name}`;
  }
  if (!lines.length) throw invalid("amount", "Nothing to record", "too_small");
  const posted = await postTransaction(tx, ctx, {
    kind: t.accountId ? "adjustment" : "opening_balance",
    occurredOn: t.date,
    description,
    amountMinor: t.kind === "sell" ? t.amountMinor : t.amountMinor + (t.kind === "buy" ? t.feesMinor : 0n),
    currency: cur,
    sourceType: t.accountId ? "manual" : "opening_balance",
    sourceMeta: { assetId: a.id, trade: t.kind },
    idempotencyKey: `asset-${t.kind}:${a.id}:${crypto.randomUUID()}`,
    lines,
  });
  await tx.insert(assetTrades).values({
    tenantId: ctx.tenantId, assetId: a.id, kind: t.kind, occurredOn: t.date, units: t.units == null ? null : unitsText(t.units), amountMinor: t.amountMinor, feesMinor: t.feesMinor,
    costMinor: t.kind === "sell" ? (t.costMinor ?? 0n) : null, realizedMinor: realized, transactionId: posted.transactionId, createdByUserId: ctx.userId,
  });
  return posted.transactionId;
}

async function lockAsset(tx: DbExecutor, ctx: WorkspaceContext, id: string) {
  const [a] = await tx.select().from(assets).where(and(eq(assets.id, id), eq(assets.tenantId, ctx.tenantId))).for("update");
  if (!a) throw notFound("Asset not found");
  return a;
}

export interface TradeInput {
  kind: "buy" | "sell" | "dividend";
  date: string;
  units?: string | null;
  price?: string | null;
  amount?: string | null;
  fees?: string | null;
  accountId?: string | null;
}

/** M19-F02/F07/F08. Stocks/funds trade in units x price; other assets buy/sell for an amount (a sale disposes of the whole asset). */
export async function recordTrade(ctx: WorkspaceContext, id: string, input: TradeInput, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  await getDb().transaction(async (tx) => {
    const a = await lockAsset(tx, ctx, id);
    if (a.archivedAt) throw conflict("This asset is closed");
    const cur = a.currency as CurrencyCode;
    const fees = input.fees ? parseAmountMinor(input.fees, cur, "fees") : 0n;
    const accountId = input.accountId || (input.kind !== "buy" ? a.investmentAccountId : null) || null;
    const pos = (await positionsFor(tx, ctx, [a.id], todayIn((await workspaceMoneySettings(ctx, tx)).timezone))).get(a.id)!;
    if (input.kind === "dividend") {
      if (!input.amount) throw invalid("amount", "Enter the amount received", "required");
      await postTrade(tx, ctx, a, { kind: "dividend", date: input.date, amountMinor: parseAmountMinor(input.amount, cur, "amount"), feesMinor: 0n, units: null, accountId });
    } else if (UNIT_KINDS.has(a.kind)) {
      if (!input.units || !input.price) throw invalid(input.units ? "price" : "units", "Enter units and price", "required");
      const units = parseUnits(input.units);
      const price = parseAmountMinor(input.price, cur, "price");
      const gross = roundDiv(units * price, MICRO);
      if (input.kind === "buy") {
        await postTrade(tx, ctx, a, { kind: "buy", date: input.date, amountMinor: gross, feesMinor: fees, units, accountId: input.accountId || a.investmentAccountId || null });
      } else {
        if (units > pos.unitsMicro) throw invalid("units", `You hold ${unitsText(pos.unitsMicro)} units`, "too_big");
        const cost = units === pos.unitsMicro ? pos.costMinor : roundDiv(pos.costMinor * units, pos.unitsMicro);
        await postTrade(tx, ctx, a, { kind: "sell", date: input.date, amountMinor: gross, feesMinor: fees, units, accountId, costMinor: cost });
      }
    } else {
      if (!input.amount) throw invalid("amount", "Enter the amount", "required");
      const amount = parseAmountMinor(input.amount, cur, "amount");
      if (input.kind === "buy") {
        await postTrade(tx, ctx, a, { kind: "buy", date: input.date, amountMinor: amount, feesMinor: fees, units: null, accountId: input.accountId || null });
      } else {
        await postTrade(tx, ctx, a, { kind: "sell", date: input.date, amountMinor: amount, feesMinor: fees, units: null, accountId, costMinor: pos.costMinor });
        await tx.update(assets).set({ archivedAt: new Date() }).where(eq(assets.id, a.id));
      }
    }
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: `asset.${input.kind}`, entityType: "asset", entityId: a.id, after: { ...input }, request });
  });
  return getAsset(ctx, id);
}

/** M19-F04/F05/F09: a dated valuation; an earlier one is kept, the same day is replaced. Never posts. */
export async function addValuation(ctx: WorkspaceContext, id: string, input: { date: string; value: string; note?: string | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  await getDb().transaction(async (tx) => {
    const a = await lockAsset(tx, ctx, id);
    const v = parseAmountMinor(input.value, a.currency as CurrencyCode, "value");
    const perUnit = UNIT_KINDS.has(a.kind) || a.kind === "gold";
    const values = { unitPriceMinor: perUnit ? v : null, valueMinor: perUnit ? null : v, note: input.note?.trim() || null, createdByUserId: ctx.userId };
    await tx
      .insert(assetValuations)
      .values({ tenantId: ctx.tenantId, assetId: a.id, valuedOn: input.date, ...values })
      .onConflictDoUpdate({ target: [assetValuations.assetId, assetValuations.valuedOn], set: values });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "asset.valued", entityType: "asset", entityId: a.id, after: { date: input.date, value: input.value }, request });
  });
  return getAsset(ctx, id);
}

// ------------------------------------------------------------------ views

interface Position {
  unitsMicro: bigint;
  costMinor: bigint;
  realizedMinor: bigint;
  dividendsMinor: bigint;
  buyFeesMinor: bigint;
  sellFeesMinor: bigint;
  investedMinor: bigint;
}

/** Live trades only (a voided trade drops out), up to and including `asOf`. */
async function positionsFor(db: DbExecutor, ctx: WorkspaceContext, ids: string[], asOf: string) {
  const out = new Map<string, Position>(ids.map((i) => [i, { unitsMicro: 0n, costMinor: 0n, realizedMinor: 0n, dividendsMinor: 0n, buyFeesMinor: 0n, sellFeesMinor: 0n, investedMinor: 0n }]));
  if (!ids.length) return out;
  const rows = await db
    .select({ t: assetTrades })
    .from(assetTrades)
    .innerJoin(transactions, and(eq(transactions.id, assetTrades.transactionId), eq(transactions.tenantId, assetTrades.tenantId)))
    .where(and(eq(assetTrades.tenantId, ctx.tenantId), inArray(assetTrades.assetId, ids), inArray(transactions.status, [...LIVE]), sql`${assetTrades.occurredOn} <= ${asOf}`))
    .orderBy(asc(assetTrades.occurredOn), asc(assetTrades.createdAt));
  for (const { t } of rows) {
    const p = out.get(t.assetId)!;
    const u = t.units ? parseUnits(t.units) : 0n;
    if (t.kind === "buy") {
      p.unitsMicro += u;
      p.costMinor += t.amountMinor;
      p.buyFeesMinor += t.feesMinor;
      p.investedMinor += t.amountMinor + t.feesMinor;
    } else if (t.kind === "sell") {
      p.unitsMicro -= u;
      p.costMinor -= t.costMinor ?? 0n;
      p.realizedMinor += t.realizedMinor ?? 0n;
      p.sellFeesMinor += t.feesMinor;
    } else p.dividendsMinor += t.amountMinor;
  }
  return out;
}

export interface AssetView {
  id: string;
  kind: AssetKind;
  group: "investments" | "assets";
  name: string;
  symbol: string | null;
  currency: string;
  units: string | null;
  weightGrams: string | null;
  purity: string | null;
  ownershipPercent: string | null;
  investmentAccountId: string | null;
  linkedLoanId: string | null;
  closed: boolean;
  cost: string;
  costMinor: bigint;
  value: string;
  valueMinor: bigint;
  /** "valuation" when a dated price/value exists on or before the date; otherwise "cost". */
  valueBasis: "valuation" | "cost";
  valuedOn: string | null;
  /** Price per unit (stocks/funds) or per gram of pure gold, as entered. */
  unitPrice: string | null;
  /** Business equity: value of 100% of the company. */
  companyValue: string | null;
  stale: boolean;
  unrealized: string;
  unrealizedMinor: bigint;
  realized: string;
  dividends: string;
  fees: string;
  totalReturn: string;
  returnPercent: string | null;
  linkedDebt: string | null;
  netEquity: string | null;
  valuations: { date: string; unitPrice: string | null; value: string | null }[];
}

async function buildViews(ctx: WorkspaceContext, rows: AssetRow[], asOf: string, db: DbExecutor = getDb()): Promise<AssetView[]> {
  const ids = rows.map((r) => r.id);
  const pos = await positionsFor(db, ctx, ids, asOf);
  const vals = ids.length ? await db.select().from(assetValuations).where(and(eq(assetValuations.tenantId, ctx.tenantId), inArray(assetValuations.assetId, ids))).orderBy(asc(assetValuations.valuedOn)) : [];
  const out: AssetView[] = [];
  for (const a of rows) {
    const p = pos.get(a.id)!;
    const cur = a.currency;
    const mine = vals.filter((v) => v.assetId === a.id);
    const latest = [...mine].reverse().find((v) => v.valuedOn <= asOf) ?? null;
    let valueMinor = p.costMinor;
    let basis: "valuation" | "cost" = "cost";
    if (latest) {
      basis = "valuation";
      if (UNIT_KINDS.has(a.kind)) valueMinor = roundDiv(p.unitsMicro * latest.unitPriceMinor!, MICRO);
      else if (a.kind === "gold") {
        // grams x fineness x price per gram of pure gold.
        const gramsMilli = BigInt(Math.round(Number(a.weightGrams) * 1000));
        const fine = BigInt(Math.round(Number(a.purity) * 10000));
        valueMinor = roundDiv(gramsMilli * fine * latest.unitPriceMinor!, 10_000_000n);
      } else if (a.kind === "business_equity") valueMinor = roundDiv(latest.valueMinor! * BigInt(a.ownershipBp ?? 0), 10000n);
      else valueMinor = latest.valueMinor!;
    }
    const closed = !!a.archivedAt && p.costMinor === 0n && (!UNIT_KINDS.has(a.kind) || p.unitsMicro === 0n);
    if (closed || (UNIT_KINDS.has(a.kind) && p.unitsMicro === 0n)) valueMinor = 0n;
    const unrealized = valueMinor - p.costMinor;
    const total = unrealized + p.realizedMinor + p.dividendsMinor - p.buyFeesMinor;
    let linkedDebt: bigint | null = null;
    if (a.linkedLoanId) {
      const l = await getLoan(ctx, a.linkedLoanId).catch(() => null);
      linkedDebt = l ? l.outstandingMinor : null;
    }
    out.push({
      id: a.id, kind: a.kind, group: ASSET_GROUP[a.kind], name: a.name, symbol: a.symbol, currency: cur,
      units: UNIT_KINDS.has(a.kind) ? unitsText(p.unitsMicro) : null, weightGrams: a.weightGrams, purity: a.purity,
      ownershipPercent: a.ownershipBp == null ? null : (a.ownershipBp / 100).toString(), investmentAccountId: a.investmentAccountId, linkedLoanId: a.linkedLoanId,
      closed, cost: dec(p.costMinor, cur), costMinor: p.costMinor, value: dec(valueMinor, cur), valueMinor, valueBasis: basis, valuedOn: latest?.valuedOn ?? null,
      unitPrice: latest?.unitPriceMinor != null ? dec(latest.unitPriceMinor, cur) : null,
      companyValue: a.kind === "business_equity" && latest?.valueMinor != null ? dec(latest.valueMinor, cur) : null,
      stale: !!latest && daysBetween(latest.valuedOn, asOf) > STALE_DAYS,
      unrealized: dec(unrealized, cur), unrealizedMinor: unrealized, realized: dec(p.realizedMinor, cur), dividends: dec(p.dividendsMinor, cur),
      fees: dec(p.buyFeesMinor + p.sellFeesMinor, cur), totalReturn: dec(total, cur),
      returnPercent: p.investedMinor > 0n ? (Number((total * 10000n) / p.investedMinor) / 100).toFixed(2) : null,
      linkedDebt: linkedDebt == null ? null : dec(linkedDebt, cur), netEquity: linkedDebt == null ? null : dec(valueMinor - linkedDebt, cur),
      valuations: mine.map((v) => ({ date: v.valuedOn, unitPrice: v.unitPriceMinor == null ? null : dec(v.unitPriceMinor, cur), value: v.valueMinor == null ? null : dec(v.valueMinor, cur) })).reverse(),
    });
  }
  return out;
}

export async function listAssets(ctx: WorkspaceContext, asOf?: string) {
  assertPermission(ctx, "reports:read");
  const date = asOf ?? todayIn((await workspaceMoneySettings(ctx)).timezone);
  const rows = await getDb().select().from(assets).where(eq(assets.tenantId, ctx.tenantId)).orderBy(asc(assets.kind), asc(assets.name));
  return buildViews(ctx, rows, date);
}

export async function getAsset(ctx: WorkspaceContext, id: string, asOf?: string) {
  assertPermission(ctx, "reports:read");
  const [a] = await getDb().select().from(assets).where(and(eq(assets.id, id), eq(assets.tenantId, ctx.tenantId)));
  if (!a) throw notFound("Asset not found");
  const date = asOf ?? todayIn((await workspaceMoneySettings(ctx)).timezone);
  return (await buildViews(ctx, [a], date))[0];
}

// ------------------------------------------------------------------ net worth (M19-F12)

/**
 * Net worth as of a date, in the base currency, from finalized journal lines on or before it:
 *   cash (bank/cash/wallet accounts) + money in investment accounts + investments + other assets
 *   + receivables and other assets − liabilities.
 * Investments and assets are at their latest valuation on or before the date (cost when none),
 * so net worth = book net assets + (value − cost) of the assets. A linked mortgage is counted once,
 * under liabilities; the asset only shows it alongside for its net equity.
 */
export async function netWorth(ctx: WorkspaceContext, asOf?: string) {
  assertPermission(ctx, "reports:read");
  const db = getDb();
  const { base, timezone } = await workspaceMoneySettings(ctx);
  const date = asOf ?? todayIn(timezone);
  const balances = (await db.execute<{ ledger_account_id: string; account_class: string; net: string }>(sql`
    select l.ledger_account_id, la.account_class, sum(case when l.direction = 'debit' then l.functional_amount_minor else -l.functional_amount_minor end)::text as net
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join ledger_accounts la on la.id = l.ledger_account_id
    where l.tenant_id = ${ctx.tenantId} and e.finalized_at is not null and e.entry_date <= ${date}
      and la.account_class in ('asset', 'liability')
    group by l.ledger_account_id, la.account_class`)) as unknown as { ledger_account_id: string; account_class: string; net: string }[];
  const fin = await db.select({ ledgerAccountId: financialAccounts.ledgerAccountId, kind: financialAccounts.kind }).from(financialAccounts).where(eq(financialAccounts.tenantId, ctx.tenantId));
  const finKind = new Map(fin.map((f) => [f.ledgerAccountId, f.kind]));
  const assetRows = await db.select().from(assets).where(and(eq(assets.tenantId, ctx.tenantId)));
  const views = await buildViews(ctx, assetRows, date);
  const assetLedger = new Set(assetRows.map((a) => a.ledgerAccountId));
  let cash = 0n, investmentCash = 0n, receivables = 0n, liabilities = 0n, book = 0n;
  for (const b of balances) {
    const n = BigInt(b.net);
    book += n;
    if (b.account_class === "liability") liabilities += -n;
    else if (assetLedger.has(b.ledger_account_id)) continue;
    else if (finKind.get(b.ledger_account_id) === "investment") investmentCash += n;
    else if (finKind.has(b.ledger_account_id)) cash += n;
    else receivables += n;
  }
  let investments = 0n, other = 0n, revaluation = 0n;
  for (const v of views) {
    if (v.group === "investments") investments += v.valueMinor;
    else other += v.valueMinor;
    revaluation += v.valueMinor - v.costMinor;
  }
  // Book value of each asset is its ledger balance; the views' cost comes from live trades. They agree unless a trade was voided after the date.
  const total = cash + investmentCash + investments + other + receivables - liabilities;
  return {
    asOf: date,
    currency: base,
    cash: dec(cash, base),
    investmentCash: dec(investmentCash, base),
    investments: dec(investments, base),
    otherAssets: dec(other, base),
    receivables: dec(receivables, base),
    liabilities: dec(liabilities, base),
    liabilitiesMinor: liabilities,
    netWorth: dec(total, base),
    netWorthMinor: total,
    bookNetAssets: dec(book, base),
    revaluation: dec(revaluation, base),
    reconciles: total === book + revaluation,
    assets: views.filter((v) => !v.closed).map((v) => ({ id: v.id, name: v.name, kind: v.kind, value: v.value, basis: v.valueBasis, valuedOn: v.valuedOn, stale: v.stale })),
    note: "الأصول والاستثمارات بآخر تقييم في التاريخ أو قبله (أو بالتكلفة إن لم يوجد). حصص الشركات تقدير وليست نقدًا متاحًا. القرض المرتبط بعقار يُحسب مرة واحدة ضمن الالتزامات.",
  };
}

export async function investmentAccounts(ctx: WorkspaceContext) {
  return getDb()
    .select({ id: financialAccounts.id, name: financialAccounts.name })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.tenantId, ctx.tenantId), eq(financialAccounts.kind, "investment"), isNull(financialAccounts.archivedAt)));
}
