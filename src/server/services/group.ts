import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { todayIn } from "@/lib/capture/parse";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { convert, convertInverse } from "@/lib/money/exchange";
import { resolveWorkspaceAccess, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { assets, groupFxRates, groupLinks, groupOwnership, groupSettings, transactions } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { netWorth } from "./assets";
import { workspaceMoneySettings } from "./ledger";
import { daysInRange } from "./reports";
import { listWorkspacesForUser, type WorkspaceSummary } from "./workspaces";

/**
 * Consolidated management reporting (M04). Read-only over each workspace's
 * own ledger; nothing here posts. Rules:
 *  - scope = workspaces where the user holds reports:read right now (re-checked on every call);
 *  - "businesses" scope never includes a personal workspace;
 *  - flows are each workspace's posted income/expense and external cash movements
 *    (transfers between a workspace's own accounts are already internal);
 *  - a link joins two records of one movement in two workspaces; when both sides are in
 *    scope, both sides' income/expense and cash effects are eliminated once;
 *  - every amount is converted to the reporting currency at the user's documented rate
 *    in force on the transaction date (flows) or the as-of date (net worth); a missing rate is
 *    flagged and that amount is left out of the totals, never guessed;
 *  - net worth: business net assets at 100 % (full view) or × ownership (ownership view);
 *    a personal asset recorded as the stake in an in-scope business is left out, so the
 *    stake and the business's assets are never both counted.
 */

const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const dec = (minor: bigint, cur: string) => (isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const CASH_KINDS = ["bank_current", "bank_savings", "cash_wallet", "digital_wallet"];

export type GroupScope = "all" | "businesses";
export type LinkKind = "transfer" | "owner_contribution" | "owner_distribution" | "intercompany";

export async function includedWorkspaces(userId: string, scope: GroupScope) {
  const out: { ws: WorkspaceSummary; ctx: WorkspaceContext }[] = [];
  for (const ws of await listWorkspacesForUser(userId)) {
    if (scope === "businesses" && ws.kind !== "business") continue;
    const ctx = await resolveWorkspaceAccess(userId, ws.id);
    if (ctx?.permissions.has("reports:read")) out.push({ ws, ctx });
  }
  return out;
}

// ------------------------------------------------------------------ settings, rates, ownership

export async function getGroupSettings(userId: string) {
  const db = getDb();
  const [s] = await db.select().from(groupSettings).where(eq(groupSettings.userId, userId));
  const all = await listWorkspacesForUser(userId);
  const reportingCurrency = s?.reportingCurrency ?? all.find((w) => w.kind === "personal")?.baseCurrency ?? all[0]?.baseCurrency ?? "AED";
  const rates = await db.select().from(groupFxRates).where(eq(groupFxRates.userId, userId)).orderBy(desc(groupFxRates.asOf));
  const own = await db.select().from(groupOwnership).where(eq(groupOwnership.userId, userId));
  return {
    reportingCurrency,
    rates: rates.map((r) => ({ id: r.id, from: r.fromCurrency, to: r.toCurrency, rate: r.rate, asOf: r.asOf, source: r.source })),
    ownership: own.map((o) => ({ workspaceId: o.tenantId, ownershipPct: (o.ownershipBp / 100).toFixed(2), stakeAssetId: o.stakeAssetId })),
  };
}

export async function setReportingCurrency(userId: string, currency: string) {
  if (!isCurrencyCode(currency)) throw invalid("reportingCurrency", "Unknown currency");
  await getDb().insert(groupSettings).values({ userId, reportingCurrency: currency }).onConflictDoUpdate({ target: groupSettings.userId, set: { reportingCurrency: currency, updatedAt: new Date() } });
  return getGroupSettings(userId);
}

export async function addRate(userId: string, input: { from: string; to: string; rate: string; asOf: string; source?: string | null }) {
  if (!isCurrencyCode(input.from) || !isCurrencyCode(input.to)) throw invalid("from", "Unknown currency");
  if (input.from === input.to) throw invalid("to", "Choose two different currencies");
  if (!/^\d{1,12}(\.\d{1,12})?$/.test(input.rate) || Number(input.rate) <= 0) throw invalid("rate", "Enter a positive rate like 3.6725");
  await getDb()
    .insert(groupFxRates)
    .values({ userId, fromCurrency: input.from, toCurrency: input.to, rate: input.rate, asOf: input.asOf, source: input.source?.trim() || null })
    .onConflictDoUpdate({ target: [groupFxRates.userId, groupFxRates.fromCurrency, groupFxRates.toCurrency, groupFxRates.asOf], set: { rate: input.rate, source: input.source?.trim() || null } });
  return getGroupSettings(userId);
}

export async function deleteRate(userId: string, id: string) {
  await getDb().delete(groupFxRates).where(and(eq(groupFxRates.id, id), eq(groupFxRates.userId, userId)));
  return getGroupSettings(userId);
}

export async function setOwnership(userId: string, input: { workspaceId: string; ownershipPct: string; stakeAssetId?: string | null }) {
  const ctx = await resolveWorkspaceAccess(userId, input.workspaceId);
  if (!ctx || !ctx.permissions.has("reports:read")) throw notFound("Workspace not found");
  if (ctx.kind !== "business") throw invalid("workspaceId", "Choose a business workspace");
  const pct = Number(input.ownershipPct);
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(input.ownershipPct) || pct <= 0 || pct > 100) throw invalid("ownershipPct", "Between 0.01 and 100");
  const bp = Math.round(pct * 100);
  if (input.stakeAssetId) {
    const [a] = await getDb().select({ tenantId: assets.tenantId, kind: assets.kind }).from(assets).where(eq(assets.id, input.stakeAssetId));
    const actx = a ? await resolveWorkspaceAccess(userId, a.tenantId) : null;
    if (!a || !actx || a.kind !== "business_equity" || a.tenantId === input.workspaceId) throw invalid("stakeAssetId", "Choose a business stake from another of your workspaces");
  }
  await getDb()
    .insert(groupOwnership)
    .values({ userId, tenantId: input.workspaceId, ownershipBp: bp, stakeAssetId: input.stakeAssetId ?? null })
    .onConflictDoUpdate({ target: [groupOwnership.userId, groupOwnership.tenantId], set: { ownershipBp: bp, stakeAssetId: input.stakeAssetId ?? null, updatedAt: new Date() } });
  return getGroupSettings(userId);
}

/** Business-stake assets the user can choose to map to a business (F09). */
export async function stakeAssets(userId: string) {
  const ids = (await includedWorkspaces(userId, "all")).map((x) => x.ws.id);
  if (!ids.length) return [];
  return getDb().select({ id: assets.id, name: assets.name, tenantId: assets.tenantId }).from(assets).where(and(inArray(assets.tenantId, ids), eq(assets.kind, "business_equity")));
}

// ------------------------------------------------------------------ links (F03..F06)

export async function createLink(userId: string, input: { kind: LinkKind; aTransactionId: string; bTransactionId: string; note?: string | null }) {
  const db = getDb();
  const txns = await db.select({ id: transactions.id, tenantId: transactions.tenantId, status: transactions.status }).from(transactions).where(inArray(transactions.id, [input.aTransactionId, input.bTransactionId]));
  const a = txns.find((t) => t.id === input.aTransactionId);
  const b = txns.find((t) => t.id === input.bTransactionId);
  for (const [t, path] of [[a, "aTransactionId"], [b, "bTransactionId"]] as const) {
    if (!t) throw invalid(path, "Transaction not found", "not_found");
    const ctx = await resolveWorkspaceAccess(userId, t.tenantId);
    if (!ctx || !ctx.permissions.has("transactions:read")) throw invalid(path, "Transaction not found", "not_found");
    if (!["posted", "reconciled"].includes(t.status)) throw invalid(path, "Only posted transactions can be linked", "not_posted");
  }
  if (a!.tenantId === b!.tenantId) throw invalid("bTransactionId", "Choose a transaction in another workspace", "same_workspace");
  try {
    const [l] = await db.insert(groupLinks).values({ userId, kind: input.kind, aTenantId: a!.tenantId, aTransactionId: a!.id, bTenantId: b!.tenantId, bTransactionId: b!.id, note: input.note?.trim() || null }).returning();
    return l.id;
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
    if (c?.code === "23505") throw conflict("One of these transactions is already linked");
    throw e;
  }
}

export async function deleteLink(userId: string, id: string) {
  const r = await getDb().delete(groupLinks).where(and(eq(groupLinks.id, id), eq(groupLinks.userId, userId))).returning({ id: groupLinks.id });
  if (!r.length) throw notFound("Link not found");
}

// ------------------------------------------------------------------ conversion (F07)

type Rate = { from: string; to: string; rate: string; asOf: string };

function converter(rates: Rate[], target: string) {
  return (minor: bigint, from: string, date: string): bigint | null => {
    if (from === target) return minor;
    if (!isCurrencyCode(from) || !isCurrencyCode(target)) return null;
    const direct = rates.filter((r) => r.from === from && r.to === target && r.asOf <= date).sort((x, y) => y.asOf.localeCompare(x.asOf))[0];
    if (direct) return convert(Money.ofMinor(minor, from), target, direct.rate).amountMinor;
    const inv = rates.filter((r) => r.from === target && r.to === from && r.asOf <= date).sort((x, y) => y.asOf.localeCompare(x.asOf))[0];
    if (inv) return convertInverse(Money.ofMinor(minor, from), target, inv.rate).amountMinor;
    return null;
  };
}

// ------------------------------------------------------------------ the consolidated report (F01..F10)

interface TxnFlow {
  id: string;
  date: string;
  description: string | null;
  income: bigint;
  expense: bigint;
  cashIn: bigint;
  cashOut: bigint;
}

async function flows(ctx: WorkspaceContext, from: string, to: string): Promise<TxnFlow[]> {
  const rows = (await getDb().execute(sql`
    select t.id, min(e.entry_date)::text as date, t.description,
      coalesce(sum(case when la.account_class = 'income' then (case when l.direction = 'credit' then 1 else -1 end) * l.functional_amount_minor end), 0)::text as income,
      coalesce(sum(case when la.account_class = 'expense' then (case when l.direction = 'debit' then 1 else -1 end) * l.functional_amount_minor end), 0)::text as expense,
      coalesce(sum(case when f.id is not null and l.direction = 'debit' then l.functional_amount_minor end), 0)::text as cash_in,
      coalesce(sum(case when f.id is not null and l.direction = 'credit' then l.functional_amount_minor end), 0)::text as cash_out
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    join ledger_accounts la on la.id = l.ledger_account_id and la.tenant_id = l.tenant_id
    left join financial_accounts f on f.ledger_account_id = l.ledger_account_id and f.tenant_id = l.tenant_id and f.kind in ${sql.raw(`(${CASH_KINDS.map((k) => `'${k}'`).join(", ")})`)}
    where l.tenant_id = ${ctx.tenantId} and e.status = 'posted' and e.reversal_of_entry_id is null and e.finalized_at is not null
      and t.status in ('posted', 'reconciled') and t.kind not in ('transfer', 'opening_balance')
      and e.entry_date >= ${from} and e.entry_date <= ${to}
    group by t.id, t.description`)) as unknown as { id: string; date: string; description: string | null; income: string; expense: string; cash_in: string; cash_out: string }[];
  return rows.map((r) => ({ id: r.id, date: r.date, description: r.description, income: BigInt(r.income), expense: BigInt(r.expense), cashIn: BigInt(r.cash_in), cashOut: BigInt(r.cash_out) }));
}

export interface ConsolidateQuery {
  scope?: GroupScope;
  from: string;
  to: string;
  asOf?: string;
  view?: "full" | "ownership";
}

export async function consolidate(userId: string, q: ConsolidateQuery) {
  const scope = q.scope ?? "all";
  const view = q.view ?? "full";
  if (q.from > q.to) throw invalid("from", "The start date must be on or before the end date");
  if (daysInRange(q.from, q.to) > 7320) throw invalid("from", "Choose twenty years or less");
  const included = await includedWorkspaces(userId, scope);
  const settings = await getGroupSettings(userId);
  const cur = settings.reportingCurrency;
  const conv = converter(settings.rates, cur);
  const tz = included.length ? (await workspaceMoneySettings(included[0].ctx)).timezone : "Asia/Dubai";
  const asOf = q.asOf ?? todayIn(tz);
  const inScope = new Set(included.map((x) => x.ws.id));
  const links = (await getDb().select().from(groupLinks).where(eq(groupLinks.userId, userId))).filter((l) => inScope.has(l.aTenantId) && inScope.has(l.bTenantId));
  const missing: { workspace: string; currency: string; date: string }[] = [];
  const flag = (workspace: string, currency: string, date: string) => {
    if (!missing.some((m) => m.workspace === workspace && m.currency === currency && m.date === date)) missing.push({ workspace, currency, date });
  };

  const own = new Map(settings.ownership.map((o) => [o.workspaceId, o]));
  const stakeOf = new Map(settings.ownership.filter((o) => o.stakeAssetId && inScope.has(o.workspaceId)).map((o) => [o.stakeAssetId!, o.workspaceId]));
  const txnById = new Map<string, { ws: string; f: TxnFlow; base: string }>();
  const entities: {
    id: string; name: string; kind: string; baseCurrency: string; ownershipPct: string | null;
    income: bigint; expense: bigint; cashIn: bigint; cashOut: bigint; netWorth: bigint | null; netWorthLocal: string; excludedStake: bigint;
  }[] = [];

  for (const { ws, ctx } of included) {
    const fl = await flows(ctx, q.from, q.to);
    let income = 0n, expense = 0n, cashIn = 0n, cashOut = 0n;
    for (const f of fl) {
      txnById.set(f.id, { ws: ws.id, f, base: ws.baseCurrency });
      const c = (v: bigint) => {
        const x = conv(v, ws.baseCurrency, f.date);
        if (x === null) flag(ws.displayName, ws.baseCurrency, f.date);
        return x ?? 0n;
      };
      income += c(f.income);
      expense += c(f.expense);
      cashIn += c(f.cashIn);
      cashOut += c(f.cashOut);
    }
    const nw = await netWorth(ctx, asOf);
    let local = nw.netWorthMinor;
    let excludedStake = 0n;
    // F09: drop a personal stake asset that stands for an in-scope business.
    for (const a of nw.assets) {
      if (!stakeOf.has(a.id)) continue;
      const v = Money.parse(a.value, ws.baseCurrency as CurrencyCode).amountMinor;
      local -= v;
      excludedStake += v;
    }
    const o = own.get(ws.id);
    const bp = BigInt(ws.kind === "business" ? Math.round(Number(o?.ownershipPct ?? "100") * 100) : 10000);
    const adjusted = view === "ownership" ? (local * bp) / 10000n : local;
    const converted = conv(adjusted, ws.baseCurrency, asOf);
    if (converted === null) flag(ws.displayName, ws.baseCurrency, asOf);
    entities.push({
      id: ws.id, name: ws.displayName, kind: ws.kind, baseCurrency: ws.baseCurrency, ownershipPct: ws.kind === "business" ? (o?.ownershipPct ?? "100.00") : null,
      income, expense, cashIn, cashOut, netWorth: converted, netWorthLocal: dec(adjusted, ws.baseCurrency), excludedStake: conv(excludedStake, ws.baseCurrency, asOf) ?? 0n,
    });
  }

  // Eliminations: each linked transaction in scope and in the period, once.
  const elim = { income: 0n, expense: 0n, cashIn: 0n, cashOut: 0n };
  const elimRows = links.map((l) => {
    const sides = [l.aTransactionId, l.bTransactionId].map((id) => txnById.get(id)).filter((x): x is { ws: string; f: TxnFlow; base: string } => !!x);
    const row = { income: 0n, expense: 0n, cashIn: 0n, cashOut: 0n };
    for (const s of sides) {
      const c = (v: bigint) => conv(v, s.base, s.f.date) ?? 0n;
      row.income += c(s.f.income);
      row.expense += c(s.f.expense);
      row.cashIn += c(s.f.cashIn);
      row.cashOut += c(s.f.cashOut);
    }
    elim.income += row.income;
    elim.expense += row.expense;
    elim.cashIn += row.cashIn;
    elim.cashOut += row.cashOut;
    const amount = sides.reduce((m, s) => {
      const v = conv(s.f.cashIn > s.f.cashOut ? s.f.cashIn : s.f.cashOut, s.base, s.f.date) ?? 0n;
      return v > m ? v : m;
    }, 0n);
    return {
      id: l.id, kind: l.kind as LinkKind, note: l.note, inPeriod: sides.length,
      sides: sides.map((s) => ({ workspace: entities.find((e) => e.id === s.ws)?.name ?? "", date: s.f.date, description: s.f.description })),
      amount: dec(amount, cur), amountMinor: amount,
      income: dec(row.income, cur), expense: dec(row.expense, cur), cashIn: dec(row.cashIn, cur), cashOut: dec(row.cashOut, cur),
    };
  });

  const sum = (k: "income" | "expense" | "cashIn" | "cashOut") => entities.reduce((s, e) => s + e[k], 0n);
  const combined = { income: sum("income") - elim.income, expense: sum("expense") - elim.expense, cashIn: sum("cashIn") - elim.cashIn, cashOut: sum("cashOut") - elim.cashOut };
  const nwTotal = entities.reduce((s, e) => s + (e.netWorth ?? 0n), 0n);
  const ownerFlows = (k: LinkKind) => elimRows.filter((r) => r.kind === k).reduce((s, r) => s + r.amountMinor, 0n);
  return {
    label: "تقرير إداري مجمّع — ليس قوائم مالية نظامية",
    scope, view, from: q.from, to: q.to, asOf, currency: cur,
    entities: entities.map((e) => ({
      id: e.id, name: e.name, kind: e.kind, baseCurrency: e.baseCurrency, ownershipPct: e.ownershipPct,
      income: dec(e.income, cur), expense: dec(e.expense, cur), cashIn: dec(e.cashIn, cur), cashOut: dec(e.cashOut, cur),
      netWorth: e.netWorth === null ? null : dec(e.netWorth, cur), netWorthLocal: e.netWorthLocal, excludedStake: dec(e.excludedStake, cur),
    })),
    eliminations: { rows: elimRows.map((r) => ({ id: r.id, kind: r.kind, note: r.note, inPeriod: r.inPeriod, sides: r.sides, amount: r.amount, income: r.income, expense: r.expense, cashIn: r.cashIn, cashOut: r.cashOut })), income: dec(elim.income, cur), expense: dec(elim.expense, cur), cashIn: dec(elim.cashIn, cur), cashOut: dec(elim.cashOut, cur) },
    combined: {
      income: dec(combined.income, cur), expense: dec(combined.expense, cur), net: dec(combined.income - combined.expense, cur),
      externalCashIn: dec(combined.cashIn, cur), externalCashOut: dec(combined.cashOut, cur), externalNetCash: dec(combined.cashIn - combined.cashOut, cur),
      netWorth: dec(nwTotal, cur),
    },
    ownerFlows: { contributions: dec(ownerFlows("owner_contribution"), cur), distributions: dec(ownerFlows("owner_distribution"), cur), transfers: dec(ownerFlows("transfer"), cur), intercompany: dec(ownerFlows("intercompany"), cur) },
    /** Entity subtotals − eliminations = combined (F10); always true by construction, reported for the reader. */
    reconciles: sum("income") - elim.income === combined.income && sum("cashIn") - elim.cashIn === combined.cashIn,
    missingRates: missing,
    complete: missing.length === 0,
  };
}

/** Recent posted transactions across in-scope workspaces, for the link form. */
export async function linkCandidates(userId: string) {
  const inc = await includedWorkspaces(userId, "all");
  if (!inc.length) return [];
  const rows = await getDb()
    .select({ id: transactions.id, tenantId: transactions.tenantId, description: transactions.description, amountMinor: transactions.amountMinor, currency: transactions.currency, occurredAt: transactions.occurredAt })
    .from(transactions)
    .where(and(inArray(transactions.tenantId, inc.map((x) => x.ws.id)), inArray(transactions.status, ["posted", "reconciled"])))
    .orderBy(desc(transactions.occurredAt))
    .limit(60);
  return rows.map((r) => ({ id: r.id, workspace: inc.find((x) => x.ws.id === r.tenantId)!.ws.displayName, date: r.occurredAt.toISOString().slice(0, 10), description: r.description, amount: dec(r.amountMinor, r.currency), currency: r.currency }));
}

export async function listLinks(userId: string) {
  return getDb().select({ id: groupLinks.id, kind: groupLinks.kind, note: groupLinks.note }).from(groupLinks).where(eq(groupLinks.userId, userId));
}
