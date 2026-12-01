import "server-only";
import type { DbExecutor } from "../db/client";
import { auditEvents } from "../db/schema";

export interface RequestMeta {
  requestId?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface AuditInput {
  tenantId?: string | null;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  metadata?: Record<string, unknown>;
  request?: RequestMeta;
}

/** Appends an audit event. Call inside the same DB transaction as the change. */
export async function recordAudit(db: DbExecutor, input: AuditInput): Promise<void> {
  await db.insert(auditEvents).values({
    tenantId: input.tenantId ?? null,
    actorUserId: input.actorUserId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    before: input.before ?? null,
    after: input.after ?? null,
    metadata: input.metadata ?? {},
    requestId: input.request?.requestId ?? null,
    ipAddress: input.request?.ipAddress ?? null,
    userAgent: input.request?.userAgent?.slice(0, 512) ?? null,
  });
}
