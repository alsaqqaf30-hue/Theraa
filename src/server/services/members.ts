import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { PERMISSIONS, isPermission, type Permission, type Role } from "../authz/permissions";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import { auditEvents, membershipPermissionGrants, memberships, tenants, users, workspaceInvitations } from "../db/schema";
import { getEnv } from "../env";
import { AppError, conflict, forbidden, notFound, validationFailed } from "../errors";
import { sendMail } from "../mail/mailer";
import { BASE_PATH } from "@/lib/base-path";

/**
 * Phase 4 membership (M24). Rules enforced here, on the server:
 * - Only BUSINESS workspaces can be shared; a personal workspace refuses
 *   invitations, so a business role never reaches anyone's personal data.
 * - Invitations: random 32-byte token, only its SHA-256 is stored, 7-day
 *   expiry, single use, bound to the invited email (must match the signed-in,
 *   verified account). Accepting grants exactly ONE workspace.
 * - Owner role is never granted by invitation or role change (ownership
 *   transfer is not built). The DB keeps at least one active owner.
 * - Revocation takes effect on the next request: access is resolved from the
 *   database every time, so a stale session sees 404.
 */

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const ASSIGNABLE_ROLES = ["admin", "accountant", "manager", "contributor", "viewer"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];
/** Never grantable as an exception: these stay with the owner. */
const OWNER_ONLY: Permission[] = ["members:manage", "workspace:archive"];

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const normEmail = (e: string) => e.trim().toLowerCase();

function assertShareable(ctx: WorkspaceContext) {
  if (ctx.kind === "personal") throw new AppError("FORBIDDEN", 403, "A personal workspace cannot be shared");
}

export interface MemberView {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: Role;
  status: string;
  isYou: boolean;
  grants: { permission: string; effect: "allow" | "deny" }[];
  joinedAt: string;
}

export async function listMembers(ctx: WorkspaceContext, db: DbExecutor = getDb()): Promise<MemberView[]> {
  assertPermission(ctx, "members:read");
  const rows = await db
    .select({ m: memberships, name: users.name, email: users.email })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.tenantId, ctx.tenantId), eq(memberships.status, "active")))
    .orderBy(memberships.createdAt);
  const grants = rows.length
    ? await db
        .select()
        .from(membershipPermissionGrants)
        .where(and(eq(membershipPermissionGrants.tenantId, ctx.tenantId), inArray(membershipPermissionGrants.membershipId, rows.map((r) => r.m.id))))
    : [];
  return rows.map(({ m, name, email }) => ({
    membershipId: m.id,
    userId: m.userId,
    name,
    email,
    role: m.role,
    status: m.status,
    isYou: m.userId === ctx.userId,
    grants: grants.filter((g) => g.membershipId === m.id).map((g) => ({ permission: g.permission, effect: g.effect })),
    joinedAt: m.createdAt.toISOString(),
  }));
}

export async function listInvitations(ctx: WorkspaceContext, db: DbExecutor = getDb()) {
  assertPermission(ctx, "members:manage");
  const rows = await db
    .select({ id: workspaceInvitations.id, email: workspaceInvitations.email, role: workspaceInvitations.role, expiresAt: workspaceInvitations.expiresAt, createdAt: workspaceInvitations.createdAt })
    .from(workspaceInvitations)
    .where(and(eq(workspaceInvitations.tenantId, ctx.tenantId), isNull(workspaceInvitations.acceptedAt), isNull(workspaceInvitations.revokedAt), gt(workspaceInvitations.expiresAt, new Date())))
    .orderBy(desc(workspaceInvitations.createdAt));
  return rows.map((r) => ({ ...r, expiresAt: r.expiresAt.toISOString(), createdAt: r.createdAt.toISOString() }));
}

/**
 * Creates an invitation and emails the link through the mail boundary (the
 * local dev outbox in development; no real email provider is configured).
 * Returns the raw token to the caller ONLY for the mail body and tests; the
 * API route never returns it.
 */
export async function createInvitation(ctx: WorkspaceContext, input: { email: string; role: AssignableRole }, request?: RequestMeta, now = new Date()) {
  assertPermission(ctx, "members:manage");
  assertShareable(ctx);
  if (!(ASSIGNABLE_ROLES as readonly string[]).includes(input.role)) throw validationFailed([{ path: ["role"], message: "Role cannot be granted by invitation", code: "invalid_role" }]);
  const email = normEmail(input.email);
  const token = randomBytes(32).toString("base64url");
  const result = await getDb().transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.tenantId, ctx.tenantId), eq(memberships.status, "active"), sql`lower(${users.email}) = ${email}`));
    if (existing) throw conflict("This person is already a member");
    // A new invitation replaces any pending one for the same email.
    await tx
      .update(workspaceInvitations)
      .set({ revokedAt: now })
      .where(and(eq(workspaceInvitations.tenantId, ctx.tenantId), eq(workspaceInvitations.email, email), isNull(workspaceInvitations.acceptedAt), isNull(workspaceInvitations.revokedAt)));
    const [inv] = await tx
      .insert(workspaceInvitations)
      .values({ tenantId: ctx.tenantId, email, role: input.role, tokenHash: hashToken(token), invitedByUserId: ctx.userId, expiresAt: new Date(now.getTime() + INVITE_TTL_MS) })
      .returning({ id: workspaceInvitations.id, expiresAt: workspaceInvitations.expiresAt });
    const [ws] = await tx.select({ name: tenants.displayName }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "member.invited", entityType: "workspace_invitation", entityId: inv.id, after: { role: input.role }, request });
    return { id: inv.id, email, role: input.role, expiresAt: inv.expiresAt.toISOString(), workspaceName: ws.name };
  });
  const url = `${new URL(getEnv().BETTER_AUTH_URL).origin}${BASE_PATH}/app/invite/${token}`;
  await sendMail({
    to: email,
    kind: "workspace-invite",
    subject: `THARAA | ثراء — دعوة للانضمام إلى ${result.workspaceName}`,
    text: `دُعيت للانضمام إلى «${result.workspaceName}» في ثراء. الرابط صالح ٧ أيام ولمرة واحدة.\nYou were invited to join "${result.workspaceName}" on THARAA. The link works once and expires in 7 days.\n${url}`,
    actionUrl: url,
  });
  return { invitation: result, token };
}

export async function revokeInvitation(ctx: WorkspaceContext, id: string, request?: RequestMeta) {
  assertPermission(ctx, "members:manage");
  return getDb().transaction(async (tx) => {
    const [u] = await tx
      .update(workspaceInvitations)
      .set({ revokedAt: new Date() })
      .where(and(eq(workspaceInvitations.id, id), eq(workspaceInvitations.tenantId, ctx.tenantId), isNull(workspaceInvitations.acceptedAt), isNull(workspaceInvitations.revokedAt)))
      .returning({ id: workspaceInvitations.id });
    if (!u) throw notFound("Invitation not found");
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "member.invite_revoked", entityType: "workspace_invitation", entityId: id, request });
    return { id, revoked: true };
  });
}

async function findInvitation(db: DbExecutor, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const [row] = await db
    .select({ inv: workspaceInvitations, workspaceName: tenants.displayName, tenantKind: tenants.kind })
    .from(workspaceInvitations)
    .innerJoin(tenants, eq(tenants.id, workspaceInvitations.tenantId))
    .where(eq(workspaceInvitations.tokenHash, hashToken(token)));
  return row ?? null;
}

const usable = (inv: typeof workspaceInvitations.$inferSelect, now: Date) => !inv.acceptedAt && !inv.revokedAt && inv.expiresAt > now;

/** What the accept page may show. Nothing about the workspace leaks for an unusable token. */
export async function previewInvitation(token: string, user: { email: string }, now = new Date()) {
  const row = await findInvitation(getDb(), token);
  if (!row || !usable(row.inv, now)) return { valid: false as const };
  return { valid: true as const, workspaceName: row.workspaceName, role: row.inv.role, emailMatches: normEmail(user.email) === row.inv.email };
}

export async function acceptInvitation(user: { id: string; email: string; emailVerified: boolean }, token: string, request?: RequestMeta, now = new Date()) {
  if (!user.emailVerified) throw forbidden("Verify your email first");
  return getDb().transaction(async (tx) => {
    const row = await findInvitation(tx, token);
    if (!row || !usable(row.inv, now) || row.tenantKind === "personal") throw new AppError("NOT_FOUND", 404, "Invitation is invalid, expired or revoked");
    const [locked] = await tx.select().from(workspaceInvitations).where(eq(workspaceInvitations.id, row.inv.id)).for("update");
    if (!usable(locked, now)) throw new AppError("NOT_FOUND", 404, "Invitation is invalid, expired or revoked");
    if (normEmail(user.email) !== locked.email) throw forbidden("This invitation is for another email address");
    const [prior] = await tx.select().from(memberships).where(and(eq(memberships.tenantId, locked.tenantId), eq(memberships.userId, user.id)));
    let membershipId: string;
    if (prior?.status === "active") throw conflict("You are already a member of this workspace");
    if (prior) {
      // Re-joining after removal: fresh role, no leftover permission exceptions.
      await tx.delete(membershipPermissionGrants).where(eq(membershipPermissionGrants.membershipId, prior.id));
      await tx.update(memberships).set({ status: "active", role: locked.role, revokedAt: null, invitedByUserId: locked.invitedByUserId, updatedAt: now }).where(eq(memberships.id, prior.id));
      membershipId = prior.id;
    } else {
      const [m] = await tx
        .insert(memberships)
        .values({ tenantId: locked.tenantId, userId: user.id, role: locked.role, status: "active", invitedByUserId: locked.invitedByUserId })
        .returning({ id: memberships.id });
      membershipId = m.id;
    }
    await tx.update(workspaceInvitations).set({ acceptedAt: now, acceptedByUserId: user.id }).where(eq(workspaceInvitations.id, locked.id));
    await recordAudit(tx, { tenantId: locked.tenantId, actorUserId: user.id, action: "member.joined", entityType: "membership", entityId: membershipId, after: { role: locked.role }, request });
    return { workspaceId: locked.tenantId, membershipId, role: locked.role };
  });
}

async function lockMember(tx: DbExecutor, ctx: WorkspaceContext, membershipId: string) {
  const [m] = await tx.select().from(memberships).where(and(eq(memberships.id, membershipId), eq(memberships.tenantId, ctx.tenantId), eq(memberships.status, "active"))).for("update");
  if (!m) throw notFound("Member not found");
  return m;
}

export async function changeRole(ctx: WorkspaceContext, membershipId: string, role: AssignableRole, request?: RequestMeta) {
  assertPermission(ctx, "members:manage");
  assertShareable(ctx);
  if (!(ASSIGNABLE_ROLES as readonly string[]).includes(role)) throw validationFailed([{ path: ["role"], message: "Ownership transfer is a separate step", code: "invalid_role" }]);
  return getDb().transaction(async (tx) => {
    const m = await lockMember(tx, ctx, membershipId);
    if (m.userId === ctx.userId) throw forbidden("You cannot change your own role");
    if (m.role === "owner") throw forbidden("An owner's role is changed only by ownership transfer");
    await tx.update(memberships).set({ role, updatedAt: new Date() }).where(eq(memberships.id, m.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "member.role_changed", entityType: "membership", entityId: m.id, before: { role: m.role }, after: { role }, request });
    return { membershipId: m.id, role };
  });
}

/** Revokes access immediately (M24-F11). History they created stays attributed to them. */
export async function removeMember(ctx: WorkspaceContext, membershipId: string, request?: RequestMeta) {
  assertPermission(ctx, "members:manage");
  return getDb().transaction(async (tx) => {
    const m = await lockMember(tx, ctx, membershipId);
    if (m.userId === ctx.userId) throw forbidden("You cannot remove yourself");
    if (m.role === "owner") throw forbidden("An owner cannot be removed; transfer ownership first");
    await tx.update(memberships).set({ status: "revoked", revokedAt: new Date(), updatedAt: new Date() }).where(eq(memberships.id, m.id));
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "member.removed", entityType: "membership", entityId: m.id, before: { role: m.role }, request });
    return { membershipId: m.id, status: "revoked" as const };
  });
}

/** Per-member exception on top of the role (M24-F08). `effect: null` clears it. */
export async function setGrant(ctx: WorkspaceContext, membershipId: string, permission: string, effect: "allow" | "deny" | null, request?: RequestMeta) {
  assertPermission(ctx, "members:manage");
  assertShareable(ctx);
  if (!isPermission(permission) || OWNER_ONLY.includes(permission)) throw validationFailed([{ path: ["permission"], message: "This permission cannot be granted", code: "invalid_permission" }]);
  return getDb().transaction(async (tx) => {
    const m = await lockMember(tx, ctx, membershipId);
    if (m.role === "owner" || m.userId === ctx.userId) throw forbidden("Owner permissions cannot be overridden");
    await tx.delete(membershipPermissionGrants).where(and(eq(membershipPermissionGrants.membershipId, m.id), eq(membershipPermissionGrants.permission, permission)));
    if (effect) await tx.insert(membershipPermissionGrants).values({ membershipId: m.id, tenantId: ctx.tenantId, permission, effect, grantedByUserId: ctx.userId });
    await recordAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.userId, action: "member.grant_changed", entityType: "membership", entityId: m.id, after: { permission, effect }, request });
    return { membershipId: m.id, permission, effect };
  });
}

export const GRANTABLE_PERMISSIONS = PERMISSIONS.filter((p) => !OWNER_ONLY.includes(p));

/** Who did what, when (M24-F10). Actor names come from the user table; no amounts or payloads. */
export async function activity(ctx: WorkspaceContext, limit = 50, db: DbExecutor = getDb()) {
  assertPermission(ctx, "audit:read");
  const rows = await db
    .select({ id: auditEvents.id, action: auditEvents.action, entityType: auditEvents.entityType, entityId: auditEvents.entityId, occurredAt: auditEvents.occurredAt, actorName: users.name, actorUserId: auditEvents.actorUserId })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.actorUserId))
    .where(eq(auditEvents.tenantId, ctx.tenantId))
    .orderBy(desc(auditEvents.id))
    .limit(Math.max(1, Math.min(200, limit)));
  return rows.map((r) => ({ ...r, id: r.id.toString(), occurredAt: r.occurredAt.toISOString() }));
}
