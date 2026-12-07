import "server-only";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { decodeText, detectDelimiter, parseCsv, type Delimiter } from "@/lib/import/csv";
import { HEADER_HINTS, dateFormatOptions, parseAmount, parseDate, westernDigits, type DateFormat } from "@/lib/import/normalize";
import { readXlsx } from "@/lib/import/xlsx";
import { Money, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { categories, statementImports, statementRows, transactions, type StatementMapping } from "../db/schema";
import { conflict, notFound, validationFailed } from "../errors";
import { reconcile } from "./accounts";
import { accountForPosting, assertCategory, buildCaptureLines, postTransaction, voidTransaction, workspaceMoneySettings } from "./ledger";
import { setTarget } from "./budgetplan";
import { ensureCategory } from "./loans";
import { applyRules, compiledRules } from "./merchants";

/**
 * M07 statement import (CSV / XLSX). A file becomes a staged job; nothing reaches the ledger until the
 * user commits approved rows.
 *
 *  F02 CSV       delimiter , ; tab | auto-detected (or chosen); UTF-8 or Windows-1256; quoted fields.
 *  F03 XLSX      read as data only: formulas are never evaluated (cached value or the formula text), macros never read.
 *  F05 layout    a header row is recognised from English/Arabic synonyms; anything else asks for a column mapping.
 *  F06 mapping   date, value date, description, signed amount or debit + credit, balance, reference.
 *  F07 normalise Arabic digits, currency marks, (1.00) / 1.00- / DR negatives; an ambiguous 03/04 needs a format
 *                choice. The original cells are kept on every row.
 *  F08 account   one active account of this workspace is chosen at upload and checked again at commit.
 *  F09 balances  opening + Σ rows vs closing, tolerance one minor unit; a difference is explained and blocks
 *                reconciling the account from this statement.
 *  F10 rows      repeated header rows and blank rows are skipped; a line with text only (no date, no amount)
 *                is a wrapped description and is joined to the row above.
 *  F11 review    edit date/description/amount/category, approve or reject; only approved rows post, once each.
 *  F12 matching  a row equal (account, date, amount) to an existing entry from any channel, or with the
 *                fingerprint of a row posted by an earlier import, is marked duplicate and not posted.
 *  F13 history   jobs with counts and errors; rollback voids the batch's posted, unreconciled entries and
 *                reports the locked (reconciled / already void) ones.
 */

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 5000;
const invalid = (path: string, message: string, code = "invalid") => validationFailed([{ path: [path], message, code }]);
const OPENING = /^(opening\s*balance|balance\s*(brought|b\/)\s*f(or)?w(ar)?d|brought\s*forward|previous\s*balance|الرصيد\s*الافتتاحي|رصيد\s*افتتاحي|الرصيد\s*السابق|رصيد\s*سابق|رصيد\s*منقول)/i;
const CLOSING = /^(closing\s*balance|balance\s*carried\s*f(or)?w(ar)?d|carried\s*forward|الرصيد\s*الختامي|رصيد\s*ختامي|الرصيد\s*الحالي)/i;

function toMinor(dec: string, cur: string): bigint | null {
  if (dec === "0") return 0n;
  const neg = dec.startsWith("-");
  try {
    const m = Money.parse(neg ? dec.slice(1) : dec, (isCurrencyCode(cur) ? cur : "AED") as CurrencyCode).amountMinor;
    return neg ? -m : m;
  } catch {
    return null;
  }
}
const fmt = (minor: bigint | null, cur: string) => (minor === null ? null : isCurrencyCode(cur) ? Money.ofMinor(minor, cur as CurrencyCode).toDecimalString() : minor.toString());
const norm = (s: string) => westernDigits(s).toLowerCase().replace(/\s+/g, " ").trim();

// ------------------------------------------------------------------ reading files

export interface UploadInput {
  fileName: string;
  contentBase64: string;
  accountId: string;
  delimiter?: Delimiter | null;
  encoding?: "auto" | "utf-8" | "windows-1256";
  sheet?: string | null;
}

function readTable(input: UploadInput, bytes: Uint8Array) {
  const isXlsx = /\.xlsx$/i.test(input.fileName) || (bytes[0] === 0x50 && bytes[1] === 0x4b);
  if (isXlsx) {
    let sheets;
    try {
      sheets = readXlsx(bytes);
    } catch (e) {
      throw invalid("contentBase64", `This Excel file could not be read: ${(e as Error).message}`, "unreadable");
    }
    if (!sheets.length) throw invalid("contentBase64", "The workbook has no sheets", "empty");
    const sheet = input.sheet ? sheets.find((s) => s.name === input.sheet) : sheets.find((s) => s.rows.length > 1) ?? sheets[0];
    if (!sheet) throw invalid("sheet", "No sheet with that name", "not_found");
    return { format: "xlsx" as const, rows: sheet.rows, detail: { sheet: sheet.name, sheets: sheets.map((s) => s.name) } };
  }
  if (!/\.(csv|txt|tsv)$/i.test(input.fileName)) throw invalid("fileName", "Upload a .csv or .xlsx file. PDF statements are not supported yet", "unsupported");
  let decoded;
  try {
    decoded = decodeText(bytes, input.encoding ?? "auto");
  } catch (e) {
    throw invalid("encoding", (e as Error).message, "bad_encoding");
  }
  const delimiter = input.delimiter ?? detectDelimiter(decoded.text);
  return { format: "csv" as const, rows: parseCsv(decoded.text, delimiter), detail: { delimiter, encoding: decoded.encoding } };
}

/** F05: a header row whose cells name at least a date, a description and an amount (or debit/credit). */
export function detectMapping(rows: string[][]): StatementMapping | null {
  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const found: Record<string, number> = {};
    rows[r].forEach((cell, i) => {
      const c = westernDigits(cell).trim();
      for (const [k, re] of Object.entries(HEADER_HINTS)) if (found[k] === undefined && re.test(c)) found[k] = i;
    });
    const hasAmount = found.amount !== undefined || (found.debit !== undefined && found.credit !== undefined);
    if (found.date !== undefined && found.description !== undefined && hasAmount) {
      return {
        headerRow: r,
        date: found.date,
        valueDate: found.valueDate ?? null,
        description: found.description,
        amount: found.debit !== undefined && found.credit !== undefined ? null : found.amount,
        debit: found.debit ?? null,
        credit: found.credit ?? null,
        balance: found.balance ?? null,
        reference: found.reference ?? null,
        positiveIs: "in",
      };
    }
  }
  return null;
}

function checkMapping(m: StatementMapping, width: number) {
  const cols = [m.date, m.description, m.amount, m.debit, m.credit, m.balance, m.reference, m.valueDate].filter((x): x is number => x !== null && x !== undefined);
  if (cols.some((c) => !Number.isInteger(c) || c < 0 || c >= width)) throw invalid("mapping", "A mapped column is outside the table", "bad_column");
  const hasAmount = (m.amount ?? null) !== null || ((m.debit ?? null) !== null && (m.credit ?? null) !== null);
  if (!hasAmount) throw invalid("mapping", "Map a signed amount column, or both debit and credit columns", "no_amount");
  if (!Number.isInteger(m.headerRow) || m.headerRow < -1) throw invalid("mapping", "Bad header row", "bad_header");
}

// ------------------------------------------------------------------ staging

interface Staged {
  rowNo: number;
  raw: string[];
  occurredOn: string | null;
  description: string | null;
  amountMinor: bigint | null;
  balanceMinor: bigint | null;
  reference: string | null;
  issues: string[];
}

function extractRows(table: string[][], m: StatementMapping, fmtDate: DateFormat | null, cur: string) {
  const header = m.headerRow >= 0 ? table[m.headerRow].map(norm).join("|") : null;
  const out: Staged[] = [];
  let opening: bigint | null = null;
  let closing: bigint | null = null;
  let skippedHeaders = 0;
  const cell = (r: string[], i: number | null | undefined) => (i === null || i === undefined ? "" : (r[i] ?? "").trim());
  for (let r = m.headerRow + 1; r < table.length; r++) {
    const row = table[r];
    if (!row.some((c) => c.trim())) continue;
    if (header && row.map(norm).join("|") === header) {
      skippedHeaders++;
      continue;
    }
    const dateRaw = cell(row, m.date);
    const desc = cell(row, m.description);
    let amount: string | null = null;
    let badAmount = false;
    if (m.amount !== null && m.amount !== undefined) {
      const raw = cell(row, m.amount);
      amount = parseAmount(raw);
      if (raw && amount === null) badAmount = true;
      if (amount && m.positiveIs === "out") amount = amount.startsWith("-") ? amount.slice(1) : amount === "0" ? "0" : `-${amount}`;
    } else {
      const dRaw = cell(row, m.debit);
      const cRaw = cell(row, m.credit);
      const d = parseAmount(dRaw);
      const c = parseAmount(cRaw);
      if ((dRaw && d === null) || (cRaw && c === null)) badAmount = true;
      const dAbs = d?.replace(/^-/, "") ?? null;
      const cAbs = c?.replace(/^-/, "") ?? null;
      if (dAbs && dAbs !== "0" && cAbs && cAbs !== "0") badAmount = true;
      else if (dAbs && dAbs !== "0") amount = `-${dAbs}`;
      else if (cAbs && cAbs !== "0") amount = cAbs;
      else if (dAbs === "0" || cAbs === "0") amount = "0";
    }
    const balRaw = cell(row, m.balance);
    const balDec = balRaw ? parseAmount(balRaw) : null;
    const balance = balDec !== null ? toMinor(balDec, cur) : null;
    // Opening / closing balance lines are statement facts, not transactions.
    if (OPENING.test(norm(desc)) && (amount === null || amount === "0")) {
      if (balance !== null) opening = balance;
      continue;
    }
    if (CLOSING.test(norm(desc)) && (amount === null || amount === "0")) {
      if (balance !== null) closing = balance;
      continue;
    }
    // F10: text only → continuation of the previous row's description.
    if (!dateRaw && amount === null && !badAmount && desc && out.length) {
      const prev = out[out.length - 1];
      prev.description = `${prev.description ?? ""} ${desc}`.trim().slice(0, 300);
      prev.raw = [...prev.raw, ...row.filter((c) => c.trim())];
      continue;
    }
    const issues: string[] = [];
    const occurredOn = dateRaw ? parseDate(dateRaw, fmtDate) : null;
    if (!dateRaw) issues.push("missing_date");
    else if (!occurredOn) issues.push("bad_date");
    let amountMinor: bigint | null = null;
    if (badAmount) issues.push("bad_amount");
    else if (amount === null) issues.push("missing_amount");
    else {
      amountMinor = toMinor(amount, cur);
      if (amountMinor === null) issues.push("bad_amount");
      else if (amountMinor === 0n) issues.push("zero_amount");
    }
    out.push({ rowNo: r + 1, raw: row, occurredOn, description: desc ? desc.slice(0, 300) : null, amountMinor, balanceMinor: balance, reference: cell(row, m.reference) || null, issues });
  }
  return { rows: out, opening, closing, skippedHeaders };
}

function fingerprint(accountId: string, r: Staged) {
  return createHash("sha256")
    .update([accountId, r.occurredOn, r.amountMinor?.toString(), norm(r.description ?? ""), r.reference ?? ""].join("|"))
    .digest("hex")
    .slice(0, 40);
}

/** F12: existing live entries on the account (any channel), as signed money-in amounts per date. */
async function existingEntries(tx: DbExecutor, ctx: WorkspaceContext, ledgerAccountId: string, from: string, to: string) {
  const rows = (await tx.execute(sql`
    select t.id, e.entry_date::text as date,
           sum(case when l.direction = 'debit' then l.amount_minor else -l.amount_minor end)::text as signed
    from journal_entry_lines l
    join journal_entries e on e.id = l.journal_entry_id and e.tenant_id = l.tenant_id
    join transactions t on t.id = e.transaction_id and t.tenant_id = e.tenant_id
    where l.tenant_id = ${ctx.tenantId} and l.ledger_account_id = ${ledgerAccountId}
      and e.status = 'posted' and e.reversal_of_entry_id is null and e.finalized_at is not null
      and t.status in ('posted', 'reconciled') and t.kind <> 'opening_balance'
      and e.entry_date between ${from} and ${to}
    group by t.id, e.entry_date`)) as unknown as { id: string; date: string; signed: string }[];
  return rows.map((r) => ({ id: r.id, date: r.date, signed: BigInt(r.signed) }));
}

async function stage(tx: DbExecutor, ctx: WorkspaceContext, importId: string) {
  const [imp] = await tx.select().from(statementImports).where(and(eq(statementImports.id, importId), eq(statementImports.tenantId, ctx.tenantId)));
  if (!imp.mapping || !imp.financialAccountId) return;
  const acc = await accountForPosting(tx, ctx, imp.financialAccountId, "accountId");
  const ex = extractRows(imp.rawTable, imp.mapping, imp.dateFormat as DateFormat | null, acc.currency);
  if (ex.rows.length > MAX_ROWS) throw invalid("contentBase64", `At most ${MAX_ROWS} rows per file`, "too_big");
  await tx.delete(statementRows).where(and(eq(statementRows.importId, importId), eq(statementRows.tenantId, ctx.tenantId)));

  // Fingerprints: identical rows inside one file are legitimate (two coffees), so number the repeats.
  const seen = new Map<string, number>();
  const prints = ex.rows.map((r) => {
    if (r.occurredOn === null || r.amountMinor === null) return null;
    const base = fingerprint(acc.postsToAccountId, r);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}#${n}`;
  });
  const dated = ex.rows.filter((r) => r.occurredOn).map((r) => r.occurredOn!).sort();
  const prior = new Set<string>();
  const live = dated.length ? await existingEntries(tx, ctx, acc.ledgerAccountId, dated[0], dated[dated.length - 1]) : [];
  const usedTxn = new Set<string>();
  const printList = prints.filter((p): p is string => !!p);
  if (printList.length) {
    const rows = await tx
      .select({ fp: statementRows.fingerprint })
      .from(statementRows)
      .where(and(eq(statementRows.tenantId, ctx.tenantId), eq(statementRows.status, "posted"), inArray(statementRows.fingerprint, printList), ne(statementRows.importId, importId)));
    for (const r of rows) if (r.fp) prior.add(r.fp);
  }
  const rules = await compiledRules(ctx, tx);
  const ruleCats = new Map<number, string | null>();
  for (const [i, r] of ex.rows.entries()) {
    if (!rules.length || r.amountMinor === null || !r.description) continue;
    const hit = await applyRules(ctx, r.description, r.amountMinor < 0n ? "expense" : "income", tx, rules);
    ruleCats.set(i, hit?.categoryId ?? null);
  }
  const values = ex.rows.map((r, i) => {
    let status = r.issues.length ? "pending" : "approved";
    let matched: string | null = null;
    const issues = [...r.issues];
    if (!r.issues.length) {
      if (prints[i] && prior.has(prints[i]!)) {
        status = "duplicate";
        issues.push("already_imported");
      } else {
        const hit = live.find((e) => !usedTxn.has(e.id) && e.date === r.occurredOn && e.signed === r.amountMinor);
        if (hit) {
          usedTxn.add(hit.id);
          matched = hit.id;
          status = "duplicate";
          issues.push("matches_existing_entry");
        }
      }
    }
    return {
      tenantId: ctx.tenantId,
      importId,
      rowNo: r.rowNo,
      raw: r.raw,
      occurredOn: r.occurredOn,
      description: r.description,
      amountMinor: r.amountMinor,
      balanceMinor: r.balanceMinor,
      reference: r.reference,
      status,
      issues,
      fingerprint: prints[i],
      matchedTransactionId: matched,
      categoryId: ruleCats.get(i) ?? null,
    };
  });
  for (let i = 0; i < values.length; i += 500) if (values.slice(i, i + 500).length) await tx.insert(statementRows).values(values.slice(i, i + 500));
  const errors = ex.skippedHeaders ? [`skipped_repeated_headers:${ex.skippedHeaders}`] : [];
  await tx
    .update(statementImports)
    .set({ status: "staged", rowCount: values.length, openingBalanceMinor: imp.openingBalanceMinor ?? ex.opening, closingBalanceMinor: imp.closingBalanceMinor ?? ex.closing, errors, updatedAt: new Date() })
    .where(eq(statementImports.id, importId));
}

// ------------------------------------------------------------------ API

export async function uploadStatement(ctx: WorkspaceContext, input: UploadInput, request?: RequestMeta) {
  assertPermission(ctx, "transactions:write");
  const fileName = input.fileName.trim().slice(0, 200);
  if (!fileName) throw invalid("fileName", "Enter the file name", "required");
  const bytes = Uint8Array.from(Buffer.from(input.contentBase64 ?? "", "base64"));
  if (!bytes.length) throw invalid("contentBase64", "The file is empty", "empty");
  if (bytes.length > MAX_BYTES) throw invalid("contentBase64", "Files up to 2 MB", "too_big");
  const table = readTable({ ...input, fileName }, bytes);
  if (!table.rows.length) throw invalid("contentBase64", "No rows found in the file", "empty");
  if (table.rows.length > MAX_ROWS + 50) throw invalid("contentBase64", `At most ${MAX_ROWS} rows per file`, "too_big");
  const width = Math.max(...table.rows.map((r) => r.length));
  const rawTable = table.rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
  const fileHash = createHash("sha256").update(bytes).digest("hex");
  const mapping = detectMapping(rawTable);
  const id = await getDb().transaction(async (tx) => {
    await accountForPosting(tx, ctx, input.accountId, "accountId"); // F08
    let dateFormat: DateFormat | null = null;
    let needs = !mapping;
    if (mapping) {
      const opts = dateFormatOptions(rawTable.slice(mapping.headerRow + 1).map((r) => r[mapping.date] ?? "").filter(Boolean));
      if (opts.ambiguous || !opts.formats.length) needs = true;
      else dateFormat = opts.formats[0];
    }
    const [prev] = await tx
      .select({ id: statementImports.id })
      .from(statementImports)
      .where(and(eq(statementImports.tenantId, ctx.tenantId), eq(statementImports.fileHash, fileHash), eq(statementImports.financialAccountId, input.accountId), ne(statementImports.status, "rolled_back")))
      .limit(1);
    const [imp] = await tx
      .insert(statementImports)
      .values({
        tenantId: ctx.tenantId,
        financialAccountId: input.accountId,
        fileName,
        fileHash,
        format: table.format,
        detail: { ...table.detail, layout: mapping ? "header_detected" : "unknown" } as never,
        status: "needs_mapping",
        mapping,
        dateFormat,
        rawTable,
        errors: prev ? ["same_file_imported_before"] : [],
        createdByUserId: ctx.userId,
      })
      .returning({ id: statementImports.id });
    if (!needs) await stage(tx, ctx, imp.id);
    if (prev) await tx.update(statementImports).set({ errors: sql`${statementImports.errors} || '["same_file_imported_before"]'::jsonb` }).where(eq(statementImports.id, imp.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "statement.uploaded", entityType: "statement_import", entityId: imp.id, after: { fileName, format: table.format, rows: rawTable.length }, request });
    return imp.id;
  });
  return getImport(ctx, id);
}

async function loadImport(tx: DbExecutor, ctx: WorkspaceContext, id: string, lock = false) {
  if (lock) await tx.execute(sql`select id from statement_imports where id = ${id} and tenant_id = ${ctx.tenantId} for update`);
  const [imp] = await tx.select().from(statementImports).where(and(eq(statementImports.id, id), eq(statementImports.tenantId, ctx.tenantId)));
  if (!imp) throw notFound("Import not found");
  return imp;
}

export async function setMapping(
  ctx: WorkspaceContext,
  id: string,
  input: { mapping?: StatementMapping | null; dateFormat?: DateFormat | null; openingBalance?: string | null; closingBalance?: string | null },
  request?: RequestMeta,
) {
  assertPermission(ctx, "transactions:write");
  await getDb().transaction(async (tx) => {
    const imp = await loadImport(tx, ctx, id, true);
    if (!["needs_mapping", "staged"].includes(imp.status)) throw conflict("This import has already been committed");
    const mapping = input.mapping ?? imp.mapping;
    if (!mapping) throw invalid("mapping", "Map the columns first", "required");
    checkMapping(mapping, imp.rawTable[0]?.length ?? 0);
    const opts = dateFormatOptions(imp.rawTable.slice(mapping.headerRow + 1).map((r) => r[mapping.date] ?? "").filter(Boolean));
    let dateFormat = input.dateFormat ?? (input.mapping ? null : (imp.dateFormat as DateFormat | null));
    if (dateFormat && opts.formats.length && !opts.formats.includes(dateFormat) && dateFormat !== "YMD") throw invalid("dateFormat", `Dates in this file do not fit ${dateFormat}`, "date_format_mismatch");
    if (!dateFormat) {
      if (opts.ambiguous) throw invalid("dateFormat", "Dates like 03/04 are ambiguous: choose day/month or month/day", "date_format_ambiguous");
      dateFormat = opts.formats[0] ?? null;
    }
    const acc = await accountForPosting(tx, ctx, imp.financialAccountId!, "accountId");
    const bal = (v: string | null | undefined, path: string) => {
      if (v === undefined) return undefined;
      if (v === null || !v.trim()) return null;
      const d = parseAmount(v);
      const m = d === null ? null : toMinor(d, acc.currency);
      if (m === null) throw invalid(path, "Enter an amount", "invalid_amount");
      return m;
    };
    const opening = bal(input.openingBalance, "openingBalance");
    const closing = bal(input.closingBalance, "closingBalance");
    await tx
      .update(statementImports)
      .set({ mapping, dateFormat, ...(opening !== undefined ? { openingBalanceMinor: opening } : {}), ...(closing !== undefined ? { closingBalanceMinor: closing } : {}), updatedAt: new Date() })
      .where(eq(statementImports.id, id));
    await stage(tx, ctx, id);
    // Opening/closing typed by the user win over lines found in the file.
    if (opening !== undefined || closing !== undefined)
      await tx.update(statementImports).set({ ...(opening !== undefined ? { openingBalanceMinor: opening } : {}), ...(closing !== undefined ? { closingBalanceMinor: closing } : {}) }).where(eq(statementImports.id, id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "statement.mapped", entityType: "statement_import", entityId: id, after: { mapping, dateFormat }, request });
  });
  return getImport(ctx, id);
}

/** F09: opening + Σ(rows) vs closing. Balances come from the user, opening/closing lines, or the balance column. */
function balanceCheck(imp: typeof statementImports.$inferSelect, rows: (typeof statementRows.$inferSelect)[], cur: string) {
  const usable = rows.filter((r) => r.amountMinor !== null && r.occurredOn);
  const tol = 1n;
  let opening = imp.openingBalanceMinor;
  let closing = imp.closingBalanceMinor;
  const withBal = usable.filter((r) => r.balanceMinor !== null);
  if ((opening === null || closing === null) && withBal.length) {
    const desc = usable.length > 1 && usable[0].occurredOn! > usable[usable.length - 1].occurredOn!;
    const chrono = desc ? [...withBal].reverse() : withBal;
    if (opening === null) opening = chrono[0].balanceMinor! - chrono[0].amountMinor!;
    if (closing === null) closing = chrono[chrono.length - 1].balanceMinor!;
  }
  // Row-level running balance breaks help explain a difference.
  const breaks: number[] = [];
  const desc = usable.length > 1 && usable[0].occurredOn! > usable[usable.length - 1].occurredOn!;
  const chrono = desc ? [...usable].reverse() : usable;
  let prevBal: bigint | null = opening;
  for (const r of chrono) {
    if (r.balanceMinor !== null && prevBal !== null) {
      const d = prevBal + r.amountMinor! - r.balanceMinor;
      if (d > tol || d < -tol) breaks.push(r.rowNo);
    }
    prevBal = r.balanceMinor ?? (prevBal === null ? null : prevBal + r.amountMinor!);
  }
  const sum = usable.reduce((a, r) => a + r.amountMinor!, 0n);
  if (opening === null || closing === null) return { available: false as const, sum: fmt(sum, cur) };
  const expected = opening + sum;
  const diff = closing - expected;
  const ok = diff <= tol && diff >= -tol;
  return {
    available: true as const,
    opening: fmt(opening, cur),
    closing: fmt(closing, cur),
    sum: fmt(sum, cur),
    expectedClosing: fmt(expected, cur),
    difference: fmt(diff, cur),
    ok,
    breaks,
    explanation: ok
      ? null
      : `opening ${fmt(opening, cur)} + rows ${fmt(sum, cur)} = ${fmt(expected, cur)}, but the statement closes at ${fmt(closing, cur)} (difference ${fmt(diff, cur)})${breaks.length ? `; running balance breaks at row ${breaks.slice(0, 5).join(", ")}` : ""}`,
  };
}

export async function getImport(ctx: WorkspaceContext, id: string) {
  assertPermission(ctx, "transactions:read");
  const db = getDb();
  const imp = await loadImport(db, ctx, id);
  const rows = await db.select().from(statementRows).where(and(eq(statementRows.importId, id), eq(statementRows.tenantId, ctx.tenantId))).orderBy(asc(statementRows.rowNo));
  const acc = imp.financialAccountId ? await accountForPosting(db, ctx, imp.financialAccountId, "accountId").catch(() => null) : null;
  const cur = acc?.currency ?? "AED";
  const counts: Record<string, number> = { pending: 0, approved: 0, rejected: 0, duplicate: 0, posted: 0, rolled_back: 0 };
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const header = imp.mapping && imp.mapping.headerRow >= 0 ? imp.rawTable[imp.mapping.headerRow] : null;
  const dateCol = imp.mapping?.date ?? detectMapping(imp.rawTable)?.date;
  const dateOpts = dateCol !== undefined ? dateFormatOptions(imp.rawTable.slice((imp.mapping?.headerRow ?? 0) + 1).map((r) => r[dateCol] ?? "").filter(Boolean)) : null;
  return {
    id: imp.id,
    fileName: imp.fileName,
    format: imp.format,
    detail: imp.detail,
    status: imp.status,
    accountId: imp.financialAccountId,
    accountName: acc?.name ?? null,
    currency: cur,
    mapping: imp.mapping,
    dateFormat: imp.dateFormat,
    dateFormatOptions: dateOpts,
    header,
    preview: imp.rawTable.slice(0, 12),
    errors: imp.errors,
    counts,
    balance: rows.length ? balanceCheck(imp, rows, cur) : null,
    createdAt: imp.createdAt.toISOString(),
    rows: rows.map((r) => ({
      id: r.id,
      rowNo: r.rowNo,
      raw: r.raw,
      occurredOn: r.occurredOn,
      description: r.description,
      amount: fmt(r.amountMinor, cur),
      balance: fmt(r.balanceMinor, cur),
      reference: r.reference,
      categoryId: r.categoryId,
      status: r.status,
      issues: r.issues,
      matchedTransactionId: r.matchedTransactionId,
      transactionId: r.transactionId,
    })),
  };
}

export async function listImports(ctx: WorkspaceContext) {
  assertPermission(ctx, "transactions:read");
  const rows = await getDb()
    .select({ id: statementImports.id, fileName: statementImports.fileName, format: statementImports.format, status: statementImports.status, rowCount: statementImports.rowCount, postedCount: statementImports.postedCount, errors: statementImports.errors, accountId: statementImports.financialAccountId, createdAt: statementImports.createdAt })
    .from(statementImports)
    .where(eq(statementImports.tenantId, ctx.tenantId))
    .orderBy(desc(statementImports.createdAt))
    .limit(100);
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/** F11: correct a staged row, or approve / reject it. */
export async function updateRow(
  ctx: WorkspaceContext,
  importId: string,
  rowId: string,
  input: { occurredOn?: string; description?: string | null; amount?: string; categoryId?: string | null; status?: "approved" | "rejected" | "pending" },
  request?: RequestMeta,
) {
  assertPermission(ctx, "transactions:write");
  await getDb().transaction(async (tx) => {
    const imp = await loadImport(tx, ctx, importId, true);
    if (imp.status === "rolled_back" || imp.status === "needs_mapping") throw conflict("This import cannot be edited");
    const [row] = await tx.select().from(statementRows).where(and(eq(statementRows.id, rowId), eq(statementRows.importId, importId), eq(statementRows.tenantId, ctx.tenantId)));
    if (!row) throw notFound("Row not found");
    if (row.status === "posted" || row.status === "rolled_back") throw conflict("This row has already been posted");
    const acc = await accountForPosting(tx, ctx, imp.financialAccountId!, "accountId");
    const patch: Partial<typeof statementRows.$inferInsert> = { updatedAt: new Date() };
    let issues = row.issues.filter((i) => !["missing_date", "bad_date", "missing_amount", "bad_amount", "zero_amount"].includes(i));
    let date = row.occurredOn;
    let amount = row.amountMinor;
    if (input.occurredOn !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.occurredOn) || !parseDate(input.occurredOn, null)) throw invalid("occurredOn", "Use YYYY-MM-DD", "invalid_date");
      date = input.occurredOn;
    }
    if (input.amount !== undefined) {
      const d = parseAmount(input.amount);
      const m = d === null ? null : toMinor(d, acc.currency);
      if (m === null || m === 0n) throw invalid("amount", "Enter a signed amount (negative = money out)", "invalid_amount");
      amount = m;
    }
    if (input.description !== undefined) patch.description = input.description?.trim().slice(0, 300) || null;
    if (input.categoryId !== undefined) {
      if (input.categoryId) {
        const kind = (amount ?? 0n) < 0n ? "expense" : "income";
        await assertCategory(tx, ctx, input.categoryId, kind, "categoryId");
      }
      patch.categoryId = input.categoryId;
    }
    if (!date) issues.push("missing_date");
    if (amount === null) issues.push("missing_amount");
    issues = [...new Set(issues)];
    patch.occurredOn = date;
    patch.amountMinor = amount;
    patch.issues = issues;
    if (date !== row.occurredOn || amount !== row.amountMinor) patch.fingerprint = null; // a corrected row is no longer the file's row
    if (input.status) {
      if (input.status === "approved" && (!date || amount === null)) throw invalid("status", "Fill the date and amount before approving", "incomplete");
      patch.status = input.status;
    } else if (row.status === "pending" && date && amount !== null) patch.status = "approved";
    await tx.update(statementRows).set(patch).where(eq(statementRows.id, rowId));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "statement.row_updated", entityType: "statement_import", entityId: importId, metadata: { rowNo: row.rowNo, ...input }, request });
  });
  return getImport(ctx, importId);
}

/** Approve or reject every row of one status at once (e.g. approve all duplicates the user checked by hand). */
export async function bulkRows(ctx: WorkspaceContext, importId: string, input: { from: "pending" | "approved" | "rejected" | "duplicate"; to: "approved" | "rejected" }) {
  assertPermission(ctx, "transactions:write");
  await getDb().transaction(async (tx) => {
    const imp = await loadImport(tx, ctx, importId, true);
    if (imp.status !== "staged" && imp.status !== "partly_committed" && imp.status !== "committed") throw conflict("This import cannot be edited");
    const where = and(eq(statementRows.importId, importId), eq(statementRows.tenantId, ctx.tenantId), eq(statementRows.status, input.from));
    if (input.to === "approved") {
      // Rows still missing a date or amount cannot be approved.
      await tx.update(statementRows).set({ status: "approved", updatedAt: new Date() }).where(and(where, sql`${statementRows.occurredOn} is not null and ${statementRows.amountMinor} is not null and ${statementRows.amountMinor} <> 0`));
    } else await tx.update(statementRows).set({ status: "rejected", updatedAt: new Date() }).where(where);
  });
  return getImport(ctx, importId);
}

/** F11/F12: posts approved rows once each. Optionally reconciles the account when the balances agree (F09). */
export async function commitImport(ctx: WorkspaceContext, id: string, input: { reconcile?: boolean } = {}, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  const result = await getDb().transaction(async (tx) => {
    const imp = await loadImport(tx, ctx, id, true);
    if (imp.status === "needs_mapping") throw conflict("Map the columns first");
    if (imp.status === "rolled_back") throw conflict("This import was rolled back");
    if (!imp.financialAccountId) throw invalid("accountId", "Choose the account first", "required");
    const acc = await accountForPosting(tx, ctx, imp.financialAccountId, "accountId"); // F08, checked again
    const rows = await tx
      .select()
      .from(statementRows)
      .where(and(eq(statementRows.importId, id), eq(statementRows.tenantId, ctx.tenantId), eq(statementRows.status, "approved")))
      .orderBy(asc(statementRows.rowNo));
    if (!rows.length) throw conflict("No approved rows to post");
    const fallbackOut = await ensureCategory(tx, ctx.tenantId, "uncategorized_expense", "expense", "غير مصنف", "Uncategorized");
    const fallbackIn = await ensureCategory(tx, ctx.tenantId, "other_income", "income", "دخل آخر", "Other income");
    let posted = 0;
    for (const r of rows) {
      if (!r.occurredOn || r.amountMinor === null || r.amountMinor === 0n) continue;
      const out = r.amountMinor < 0n;
      const amount = out ? -r.amountMinor : r.amountMinor;
      const kind = out ? "expense" : "income";
      let categoryId = r.categoryId ?? (out ? fallbackOut : fallbackIn);
      const [c] = await tx.select({ kind: categories.kind }).from(categories).where(and(eq(categories.id, categoryId), eq(categories.tenantId, ctx.tenantId)));
      if (!c || c.kind !== kind) categoryId = out ? fallbackOut : fallbackIn;
      const lines = await buildCaptureLines(tx, ctx, { kind, amountMinor: amount, currency: acc.currency as CurrencyCode, categoryId, financialAccountId: imp.financialAccountId, fxRate: null });
      const p = await postTransaction(tx, ctx, {
        kind,
        occurredOn: r.occurredOn,
        description: r.description ?? imp.fileName,
        amountMinor: amount,
        currency: acc.currency,
        sourceType: "import_file",
        sourceMeta: { importId: id, rowNo: r.rowNo, fileName: imp.fileName, reference: r.reference },
        idempotencyKey: `stmt:${r.id}`,
        lines,
      });
      await tx.update(statementRows).set({ status: "posted", transactionId: p.transactionId, categoryId, updatedAt: new Date() }).where(eq(statementRows.id, r.id));
      posted++;
    }
    const [left] = (await tx.execute(sql`select count(*)::int as n from statement_rows where import_id = ${id} and status in ('pending', 'approved')`)) as unknown as { n: number }[];
    const total = (imp.postedCount ?? 0) + posted;
    await tx.update(statementImports).set({ status: left.n > 0 ? "partly_committed" : "committed", postedCount: total, updatedAt: new Date() }).where(eq(statementImports.id, id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "statement.committed", entityType: "statement_import", entityId: id, after: { posted }, request });
    return { posted };
  });
  let reconciliation: unknown = null;
  if (input.reconcile) {
    const view = await getImport(ctx, id);
    const b = view.balance;
    if (!b || !b.available) reconciliation = { done: false, reason: "No opening/closing balance in this statement" };
    else if (!b.ok) reconciliation = { done: false, reason: b.explanation };
    else {
      const last = view.rows.filter((r) => r.occurredOn).map((r) => r.occurredOn!).sort().pop()!;
      const rec = await reconcile(ctx, view.accountId!, { statementDate: last, statementBalance: b.closing! }, request);
      reconciliation = { done: rec.status === "closed", reconciliation: rec };
    }
  }
  return { ...result, reconciliation, import: await getImport(ctx, id) };
}

/** F13: void the batch's posted, unreconciled entries; report the ones that are locked. */
export async function rollbackImport(ctx: WorkspaceContext, id: string, reason: string, request?: RequestMeta) {
  assertPermission(ctx, "transactions:void");
  const why = reason?.trim();
  if (!why) throw invalid("reason", "Enter a reason", "required");
  const imp = await loadImport(getDb(), ctx, id);
  if (imp.status === "rolled_back") throw conflict("Already rolled back");
  const rows = await getDb()
    .select({ id: statementRows.id, rowNo: statementRows.rowNo, transactionId: statementRows.transactionId, txnStatus: transactions.status })
    .from(statementRows)
    .innerJoin(transactions, and(eq(transactions.id, statementRows.transactionId), eq(transactions.tenantId, statementRows.tenantId)))
    .where(and(eq(statementRows.importId, id), eq(statementRows.tenantId, ctx.tenantId), eq(statementRows.status, "posted")));
  const locked: { rowNo: number; reason: string }[] = [];
  let voided = 0;
  for (const r of rows) {
    if (r.txnStatus !== "posted") {
      locked.push({ rowNo: r.rowNo, reason: r.txnStatus === "reconciled" ? "reconciled" : r.txnStatus });
      continue;
    }
    try {
      await voidTransaction(ctx, r.transactionId!, `import rollback: ${why}`.slice(0, 200), request);
      await getDb().update(statementRows).set({ status: "rolled_back", updatedAt: new Date() }).where(eq(statementRows.id, r.id));
      voided++;
    } catch (e) {
      locked.push({ rowNo: r.rowNo, reason: (e as Error).message });
    }
  }
  await getDb().transaction(async (tx) => {
    const errors = locked.length ? [...imp.errors, ...locked.map((l) => `locked_row:${l.rowNo}:${l.reason}`)] : imp.errors;
    await tx
      .update(statementImports)
      .set({ status: locked.length ? "partly_committed" : "rolled_back", postedCount: imp.postedCount - voided, errors, updatedAt: new Date() })
      .where(eq(statementImports.id, id));
    if (!locked.length) await tx.update(statementRows).set({ status: "rejected" }).where(and(eq(statementRows.importId, id), inArray(statementRows.status, ["pending", "approved"])));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "statement.rolled_back", entityType: "statement_import", entityId: id, after: { voided, locked }, request });
  });
  return { voided, locked, import: await getImport(ctx, id) };
}

// ------------------------------------------------------------------ F14 Google Sheet migration wizard

/**
 * A workbook exported from the old Google Sheet (File → Download → .xlsx) with sheets
 * Expenses, Income, Category Setup and Budget Targets (English or Arabic names).
 * The dry run changes nothing and reports row counts, category mapping, date issues and totals.
 * Commit creates the missing categories, stages every Expenses/Income row as an import job
 * (raw cells kept) and posts it through the same path as a statement, so history and rollback
 * work the same way; budget targets become monthly category targets. The file itself is never changed.
 */
const SHEETS = {
  expenses: /^(expenses?|المصروفات|المصاريف)$/i,
  income: /^(income|incomes|الدخل|الإيرادات)$/i,
  categories: /^(category\s*setup|categories|إعداد\s*الفئات|الفئات)$/i,
  targets: /^(budget\s*targets?|budgets?|أهداف\s*الميزانية|الميزانية)$/i,
};
const COLS = {
  date: /^(date|التاريخ|تاريخ)$/i,
  category: /^(category|source|الفئة|التصنيف|المصدر)$/i,
  amount: /^(amount|المبلغ|القيمة)$/i,
  description: /^(description|notes?|details|item|البيان|الوصف|ملاحظات)$/i,
  type: /^(type|kind|النوع)$/i,
  target: /^(monthly\s*target|target|budget|amount|الهدف|الميزانية|المبلغ)$/i,
  month: /^(month|الشهر)$/i,
};

interface SheetRow { sheet: "expenses" | "income"; rowNo: number; raw: string[]; date: string | null; dateRaw: string; category: string; amount: string | null; description: string | null }

function readWorkbook(contentBase64: string) {
  const bytes = Uint8Array.from(Buffer.from(contentBase64 ?? "", "base64"));
  if (!bytes.length) throw invalid("contentBase64", "The file is empty", "empty");
  if (bytes.length > MAX_BYTES) throw invalid("contentBase64", "Files up to 2 MB", "too_big");
  let sheets;
  try {
    sheets = readXlsx(bytes);
  } catch (e) {
    throw invalid("contentBase64", `This Excel file could not be read: ${(e as Error).message}`, "unreadable");
  }
  const find = (re: RegExp) => sheets.find((s) => re.test(s.name.trim()));
  const colIdx = (header: string[], re: RegExp) => header.findIndex((h) => re.test(h.trim()));
  const rows: SheetRow[] = [];
  const dateCells: string[] = [];
  for (const kind of ["expenses", "income"] as const) {
    const sh = find(SHEETS[kind]);
    if (!sh || !sh.rows.length) continue;
    const h = sh.rows[0];
    const c = { date: colIdx(h, COLS.date), category: colIdx(h, COLS.category), amount: colIdx(h, COLS.amount), description: colIdx(h, COLS.description) };
    if (c.date < 0 || c.amount < 0) throw invalid("contentBase64", `Sheet "${sh.name}" needs Date and Amount columns`, "bad_sheet");
    sh.rows.slice(1).forEach((r, i) => {
      const dateRaw = (r[c.date] ?? "").trim();
      if (dateRaw) dateCells.push(dateRaw);
      rows.push({ sheet: kind, rowNo: i + 2, raw: r, date: null, dateRaw, category: c.category >= 0 ? (r[c.category] ?? "").trim() : "", amount: parseAmount(r[c.amount] ?? ""), description: c.description >= 0 ? (r[c.description] ?? "").trim() || null : null });
    });
  }
  const setup: { name: string; kind: "expense" | "income" }[] = [];
  const cs = find(SHEETS.categories);
  if (cs && cs.rows.length) {
    const h = cs.rows[0];
    const n = Math.max(0, colIdx(h, COLS.category));
    const t = colIdx(h, COLS.type);
    for (const r of cs.rows.slice(1)) {
      const name = (r[n] ?? "").trim();
      if (name) setup.push({ name, kind: t >= 0 && /inc|دخل|إيراد/i.test(r[t] ?? "") ? "income" : "expense" });
    }
  }
  const targets: { category: string; month: string | null; amount: string | null; rowNo: number }[] = [];
  const ts = find(SHEETS.targets);
  if (ts && ts.rows.length) {
    const h = ts.rows[0];
    const n = Math.max(0, colIdx(h, COLS.category));
    const a = colIdx(h, COLS.target);
    const m = colIdx(h, COLS.month);
    ts.rows.slice(1).forEach((r, i) => {
      const name = (r[n] ?? "").trim();
      if (!name) return;
      const monthRaw = m >= 0 ? westernDigits(r[m] ?? "").trim() : "";
      const month = /^\d{4}-\d{2}$/.test(monthRaw) ? monthRaw : /^\d{4}-\d{2}-\d{2}$/.test(monthRaw) ? monthRaw.slice(0, 7) : null;
      targets.push({ category: name, month, amount: a >= 0 ? parseAmount(r[a] ?? "") : null, rowNo: i + 2 });
    });
  }
  if (!rows.length && !setup.length && !targets.length) throw invalid("contentBase64", "No Expenses, Income, Category Setup or Budget Targets sheet found", "no_sheets");
  return { rows, dateCells, setup, targets, sheetNames: sheets.map((s) => s.name), hash: createHash("sha256").update(bytes).digest("hex") };
}

async function planMigration(tx: DbExecutor, ctx: WorkspaceContext, input: { contentBase64: string; dateFormat?: DateFormat | null }) {
  const wb = readWorkbook(input.contentBase64);
  const opts = dateFormatOptions(wb.dateCells);
  const dateFormat = input.dateFormat ?? (opts.ambiguous ? null : opts.formats[0] ?? null);
  const existing = await tx.select({ id: categories.id, nameAr: categories.nameAr, nameEn: categories.nameEn, kind: categories.kind }).from(categories).where(and(eq(categories.tenantId, ctx.tenantId), sql`${categories.archivedAt} is null`));
  const want = new Map<string, { name: string; kind: "expense" | "income" }>();
  for (const s of wb.setup) want.set(`${s.kind}|${norm(s.name)}`, s);
  for (const r of wb.rows) if (r.category) want.set(`${r.sheet === "income" ? "income" : "expense"}|${norm(r.category)}`, { name: r.category, kind: r.sheet === "income" ? "income" : "expense" });
  for (const t of wb.targets) if (![...want.values()].some((w) => norm(w.name) === norm(t.category))) want.set(`expense|${norm(t.category)}`, { name: t.category, kind: "expense" });
  const mapping = [...want.values()].map((w) => {
    const hit = existing.find((c) => c.kind === w.kind && (norm(c.nameAr) === norm(w.name) || norm(c.nameEn) === norm(w.name)));
    return { name: w.name, kind: w.kind, categoryId: hit?.id ?? null, action: hit ? ("existing" as const) : ("create" as const) };
  });
  const dateIssues: { sheet: string; rowNo: number; value: string; issue: string }[] = [];
  const totals = { expenses: 0n, income: 0n };
  const counts = { expenses: 0, income: 0, skipped: 0, categories: wb.setup.length, targets: wb.targets.length };
  const currency = (await workspaceMoneySettings(ctx, tx)).base as string;
  for (const r of wb.rows) {
    if (!r.dateRaw && r.amount === null) {
      counts.skipped++;
      continue;
    }
    r.date = r.dateRaw ? parseDate(r.dateRaw, dateFormat) : null;
    if (!r.dateRaw) dateIssues.push({ sheet: r.sheet, rowNo: r.rowNo, value: "", issue: "missing_date" });
    else if (!r.date) dateIssues.push({ sheet: r.sheet, rowNo: r.rowNo, value: r.dateRaw, issue: opts.ambiguous && !dateFormat ? "ambiguous_date" : "bad_date" });
    counts[r.sheet]++;
    const m = r.amount === null ? null : toMinor(r.amount.replace(/^-/, ""), currency);
    if (m !== null) totals[r.sheet] += m;
  }
  return { wb, dateFormat, opts, mapping, dateIssues, totals, counts, currency };
}

export async function sheetMigrationDryRun(ctx: WorkspaceContext, input: { contentBase64: string; dateFormat?: DateFormat | null }) {
  assertPermission(ctx, "transactions:read");
  const p = await planMigration(getDb(), ctx, input);
  return {
    sheets: p.wb.sheetNames,
    counts: p.counts,
    dateFormat: p.dateFormat,
    dateFormatOptions: p.opts,
    categoryMapping: p.mapping,
    dateIssues: p.dateIssues.slice(0, 200),
    totals: { expenses: fmt(p.totals.expenses, p.currency), income: fmt(p.totals.income, p.currency), net: fmt(p.totals.income - p.totals.expenses, p.currency) },
    targets: p.wb.targets.map((t) => ({ ...t })),
    sourceUnchanged: true,
  };
}

export async function sheetMigrationCommit(ctx: WorkspaceContext, input: { fileName: string; contentBase64: string; accountId: string; dateFormat?: DateFormat | null }, request?: RequestMeta) {
  assertPermission(ctx, "transactions:post");
  assertPermission(ctx, "categories:write");
  const importId = await getDb().transaction(async (tx) => {
    const p = await planMigration(tx, ctx, input);
    if (p.opts.ambiguous && !p.dateFormat) throw invalid("dateFormat", "Dates like 03/04 are ambiguous: choose day/month or month/day", "date_format_ambiguous");
    const acc = await accountForPosting(tx, ctx, input.accountId, "accountId");
    const [prev] = await tx.select({ id: statementImports.id }).from(statementImports).where(and(eq(statementImports.tenantId, ctx.tenantId), eq(statementImports.fileHash, p.wb.hash), ne(statementImports.status, "rolled_back"))).limit(1);
    if (prev) throw conflict("This workbook was already migrated; roll that import back first");
    const ids = new Map<string, string>();
    for (const m of p.mapping) {
      let id = m.categoryId;
      if (!id) {
        const [c] = await tx.insert(categories).values({ tenantId: ctx.tenantId, kind: m.kind, nameAr: m.name.slice(0, 80), nameEn: m.name.slice(0, 80), sortOrder: 500 }).returning({ id: categories.id });
        id = c.id;
      }
      ids.set(`${m.kind}|${norm(m.name)}`, id);
    }
    const fallbackOut = await ensureCategory(tx, ctx.tenantId, "uncategorized_expense", "expense", "غير مصنف", "Uncategorized");
    const fallbackIn = await ensureCategory(tx, ctx.tenantId, "other_income", "income", "دخل آخر", "Other income");
    const [imp] = await tx
      .insert(statementImports)
      .values({ tenantId: ctx.tenantId, financialAccountId: input.accountId, fileName: input.fileName.trim().slice(0, 200) || "sheet.xlsx", fileHash: p.wb.hash, format: "xlsx", detail: { layout: "sheet_migration" } as never, status: "staged", mapping: null, dateFormat: p.dateFormat, rawTable: [], createdByUserId: ctx.userId })
      .returning({ id: statementImports.id });
    const values = p.wb.rows
      .filter((r) => r.dateRaw || r.amount !== null)
      .map((r, i) => {
        const kind = r.sheet === "income" ? "income" : "expense";
        const abs = r.amount === null ? null : toMinor(r.amount.replace(/^-/, ""), acc.currency);
        const issues = [...(r.date ? [] : [r.dateRaw ? "bad_date" : "missing_date"]), ...(abs === null ? ["bad_amount"] : abs === 0n ? ["zero_amount"] : [])];
        return {
          tenantId: ctx.tenantId,
          importId: imp.id,
          rowNo: i + 1,
          raw: [r.sheet, String(r.rowNo), ...r.raw],
          occurredOn: r.date,
          description: (r.description ?? r.category) || null,
          amountMinor: abs === null ? null : kind === "income" ? abs : -abs,
          reference: `${r.sheet}:${r.rowNo}`,
          categoryId: (r.category && ids.get(`${kind}|${norm(r.category)}`)) || (kind === "income" ? fallbackIn : fallbackOut),
          status: issues.length ? "pending" : "approved",
          issues,
        };
      });
    for (let i = 0; i < values.length; i += 500) if (values.slice(i, i + 500).length) await tx.insert(statementRows).values(values.slice(i, i + 500));
    await tx.update(statementImports).set({ rowCount: values.length }).where(eq(statementImports.id, imp.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "statement.sheet_migration", entityType: "statement_import", entityId: imp.id, after: { rows: values.length, categoriesCreated: p.mapping.filter((m) => m.action === "create").length }, request });
    return { id: imp.id, targets: p.wb.targets, ids };
  });
  let targetsSet = 0;
  for (const t of importId.targets) {
    const id = importId.ids.get(`expense|${norm(t.category)}`);
    if (!id || t.amount === null || t.amount.startsWith("-")) continue;
    await setTarget(ctx, { categoryId: id, month: t.month, amount: t.amount }, request);
    targetsSet++;
  }
  const view = await getImport(ctx, importId.id);
  const committed = view.counts.approved ? await commitImport(ctx, importId.id, {}, request) : { posted: 0 };
  return { importId: importId.id, posted: committed.posted, pending: view.counts.pending, targetsSet, import: await getImport(ctx, importId.id) };
}
