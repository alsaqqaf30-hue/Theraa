import "server-only";
import { and, desc, eq, lt } from "drizzle-orm";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb } from "../db/client";
import { auditEvents } from "../db/schema";

/** Read access to a workspace's audit trail (owner/accountant only). Keyset paginated. */
export async function listAuditEvents(ctx: WorkspaceContext, opts: { limit: number; before?: bigint }) {
  assertPermission(ctx, "audit:read");
  const rows = await getDb()
    .select({
      id: auditEvents.id,
      action: auditEvents.action,
      entityType: auditEvents.entityType,
      entityId: auditEvents.entityId,
      actorUserId: auditEvents.actorUserId,
      occurredAt: auditEvents.occurredAt,
    })
    .from(auditEvents)
    .where(
      and(eq(auditEvents.tenantId, ctx.tenantId), opts.before ? lt(auditEvents.id, opts.before) : undefined),
    )
    .orderBy(desc(auditEvents.id))
    .limit(opts.limit + 1);
  const page = rows.slice(0, opts.limit);
  return {
    items: page.map((r) => ({ ...r, id: r.id.toString(), occurredAt: r.occurredAt.toISOString() })),
    nextCursor: rows.length > opts.limit ? page[page.length - 1].id.toString() : null,
  };
}
