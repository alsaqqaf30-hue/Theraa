import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, type DbExecutor } from "../db/client";
import { membershipPermissionGrants, memberships, tenants } from "../db/schema";
import { forbidden, notFound } from "../errors";
import { effectivePermissions, type Permission, type Role } from "./permissions";

/**
 * Proof that a user may act in one workspace. Every workspace-scoped service
 * takes a WorkspaceContext and filters by `ctx.tenantId`; the only way to get
 * one is through requireWorkspaceAccess, which checks an active membership in
 * the database. UI hiding is never relied on.
 */
export interface WorkspaceContext {
  readonly tenantId: string;
  readonly kind: "personal" | "business" | "household";
  readonly userId: string;
  readonly membershipId: string;
  readonly role: Role;
  readonly permissions: ReadonlySet<Permission>;
}

const workspaceIdSchema = z.string().uuid();

export async function resolveWorkspaceAccess(
  userId: string,
  workspaceId: string,
  db: DbExecutor = getDb(),
): Promise<WorkspaceContext | null> {
  if (!workspaceIdSchema.safeParse(workspaceId).success) return null;
  const rows = await db
    .select({
      tenantId: tenants.id,
      kind: tenants.kind,
      membershipId: memberships.id,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .where(
      and(
        eq(memberships.tenantId, workspaceId),
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
        eq(tenants.status, "active"),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const grants = await db
    .select({ permission: membershipPermissionGrants.permission, effect: membershipPermissionGrants.effect })
    .from(membershipPermissionGrants)
    .where(
      and(
        eq(membershipPermissionGrants.membershipId, row.membershipId),
        eq(membershipPermissionGrants.tenantId, row.tenantId),
      ),
    );
  return {
    tenantId: row.tenantId,
    kind: row.kind,
    userId,
    membershipId: row.membershipId,
    role: row.role,
    permissions: effectivePermissions(row.role, grants),
  };
}

/**
 * Deny by default. A workspace that does not exist and a workspace the user
 * is not a member of produce the SAME 404, so guessed IDs reveal nothing.
 * A member lacking a specific permission gets 403.
 */
export async function requireWorkspaceAccess(
  userId: string,
  workspaceId: string,
  permission: Permission,
  db: DbExecutor = getDb(),
): Promise<WorkspaceContext> {
  const ctx = await resolveWorkspaceAccess(userId, workspaceId, db);
  if (!ctx) throw notFound("Workspace not found");
  if (!ctx.permissions.has(permission)) throw forbidden();
  return ctx;
}

export function assertPermission(ctx: WorkspaceContext, permission: Permission): void {
  if (!ctx.permissions.has(permission)) throw forbidden();
}
