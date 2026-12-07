import "server-only";
import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { memberships, tenants, users } from "../db/schema";
import { resolveWorkspaceAccess, type WorkspaceContext } from "../authz/workspace-access";
import { forbidden, notFound } from "../errors";
import { recordAudit, type RequestMeta } from "../audit/audit";

/**
 * M25-F12: data export and portability. One JSON file with every table row that belongs to the
 * selected workspaces (filtered by tenant_id, so another tenant's rows can never appear) plus the
 * user's own settings. Sign-in secrets, tokens, hashes and push keys are never exported.
 */

export const EXPORT_FORMAT = "tharaa-export";
export const EXPORT_VERSION = 1;

/** Tables that hold sign-in material or one-time codes only: never exported. */
const SKIP_TABLES = new Set([
  "auth_sessions",
  "auth_identities",
  "auth_verifications",
  "auth_passkeys",
  "auth_two_factors",
  "whatsapp_link_challenges",
  "push_subscriptions",
  "__drizzle_migrations",
]);

/** Columns that are credentials or one-way hashes (useless outside THARAA, risky if leaked). */
const SECRET_COLUMN = /^(password|token|token_hash|code_hash|access_token|refresh_token|id_token|endpoint|auth|p256dh|public_key|secret|backup_codes|idempotency_key)$/;

type Row = Record<string, unknown>;

async function tablesWith(column: "tenant_id" | "user_id"): Promise<{ table: string; columns: string[] }[]> {
  const rows = (await getDb().execute(sql`
    select c.table_name as t, array_agg(c.column_name::text order by c.ordinal_position) as cols
    from information_schema.columns c
    join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
    where c.table_schema = 'public'
      and c.table_name in (select table_name from information_schema.columns where table_schema = 'public' and column_name = ${column})
    group by c.table_name
    order by c.table_name`)) as unknown as { t: string; cols: string[] }[];
  return rows.filter((r) => !SKIP_TABLES.has(r.t)).map((r) => ({ table: r.t, columns: r.cols }));
}

function selectList(columns: string[]) {
  const safe = columns.filter((c) => !SECRET_COLUMN.test(c));
  return sql.join(safe.map((c) => sql.identifier(c)), sql`, `);
}

async function rowsFor(table: string, columns: string[], column: "tenant_id" | "user_id", value: string): Promise<Row[]> {
  const order = columns.includes("created_at") ? sql`order by created_at, 1` : sql`order by 1`;
  return (await getDb().execute(
    sql`select ${selectList(columns)} from ${sql.identifier(table)} where ${sql.identifier(column)} = ${value} ${order}`,
  )) as unknown as Row[];
}

export interface ExportScope {
  /** Workspaces to include; empty = every workspace where the user may export. */
  workspaceIds?: string[];
  includeSettings?: boolean;
}

export interface ExportedWorkspace {
  id: string;
  name: string;
  kind: string;
  role: string;
  baseCurrency: string;
  tables: Record<string, Row[]>;
}

export interface AccountExport {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  user: { id: string; name: string; email: string } | null;
  settings: Record<string, Row[]> | null;
  workspaces: ExportedWorkspace[];
  skipped: { id: string; name: string; reason: "no_export_permission" }[];
  notes: string[];
}

/** Workspaces the user is an active member of, with whether they may export each. */
export async function exportableWorkspaces(userId: string) {
  const rows = await getDb()
    .select({ id: tenants.id, name: tenants.displayName, kind: tenants.kind })
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), eq(tenants.status, "active")))
    .orderBy(tenants.kind, tenants.displayName);
  const out: { id: string; name: string; kind: string; canExport: boolean }[] = [];
  for (const r of rows) {
    const ctx = await resolveWorkspaceAccess(userId, r.id);
    out.push({ ...r, canExport: Boolean(ctx?.permissions.has("data:export")) });
  }
  return out;
}

async function exportWorkspace(ctx: WorkspaceContext, tenantTables: { table: string; columns: string[] }[]): Promise<ExportedWorkspace> {
  const [t] = await getDb().select().from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
  const out: Record<string, Row[]> = {};
  for (const { table, columns } of tenantTables) {
    // The security log needs its own permission; everything else is covered by data:export.
    if (table === "audit_events" && !ctx.permissions.has("audit:read")) continue;
    const rows = await rowsFor(table, columns, "tenant_id", ctx.tenantId);
    if (rows.length) out[table] = rows;
  }
  out.tenants = [{ ...t } as unknown as Row];
  return { id: ctx.tenantId, name: t.displayName, kind: t.kind, role: ctx.role, baseCurrency: t.baseCurrency, tables: out };
}

export async function buildAccountExport(userId: string, scope: ExportScope, meta?: RequestMeta, now = new Date()): Promise<AccountExport> {
  const available = await exportableWorkspaces(userId);
  const wanted = scope.workspaceIds?.length ? scope.workspaceIds : available.filter((w) => w.canExport).map((w) => w.id);
  const tenantTables = await tablesWith("tenant_id");
  const workspaces: ExportedWorkspace[] = [];
  for (const id of wanted) {
    const ctx = await resolveWorkspaceAccess(userId, id);
    if (!ctx) throw notFound("Workspace not found");
    if (!ctx.permissions.has("data:export")) throw forbidden();
    workspaces.push(await exportWorkspace(ctx, tenantTables));
  }
  let settings: Record<string, Row[]> | null = null;
  let user: AccountExport["user"] = null;
  if (scope.includeSettings !== false) {
    const [u] = await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
    user = u ?? null;
    settings = {};
    for (const { table, columns } of await tablesWith("user_id")) {
      if (columns.includes("tenant_id")) continue; // workspace rows are exported per workspace above
      const rows = await rowsFor(table, columns, "user_id", userId);
      if (rows.length) settings[table] = rows;
    }
  }
  const skipped = available
    .filter((w) => !w.canExport && !scope.workspaceIds?.length)
    .map((w) => ({ id: w.id, name: w.name, reason: "no_export_permission" as const }));
  for (const w of workspaces) {
    await recordAudit(getDb(), {
      tenantId: w.id,
      actorUserId: userId,
      action: "data.exported",
      entityType: "tenant",
      entityId: w.id,
      request: meta,
      metadata: { tables: Object.keys(w.tables).length },
    });
  }
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now.toISOString(),
    user,
    settings,
    workspaces,
    skipped,
    notes: [
      "Amounts are decimal strings in each row's currency; functional_amount is in the workspace base currency.",
      "Attachments and photos are not stored by THARAA yet, so none are included.",
      "Passwords, passkeys, authenticator secrets, session tokens and push keys are never exported.",
    ],
  };
}
