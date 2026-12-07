import "server-only";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { getDb, type DbExecutor } from "../db/client";
import { accountDeletionRequests, memberships, tenants, users } from "../db/schema";
import { AppError, notFound, validationFailed } from "../errors";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { requireRecentSignIn, type AuthSession } from "../auth/session";
import { sendMail } from "../mail/mailer";
import { getEnv } from "../env";
import { BASE_PATH } from "@/lib/base-path";

/**
 * M25-F11: account deletion workflow.
 *
 * request (step-up + typed email) → 7-day grace, cancellable → runner purges:
 *  - workspaces where the user is the only active member (personal + solo business): the whole tenant,
 *    including its ledger and its audit rows (the immutability triggers allow only this whole-tenant case);
 *  - memberships in shared business workspaces are revoked; rows they created there stay with that
 *    business (its books, a retention exception);
 *  - sign-in data (sessions, password, passkeys, authenticator), settings, WhatsApp / push / reminder data;
 *  - the user row is kept only as an anonymous id so account-level security events still make sense.
 * An owner of a business workspace that has other members is blocked until they hand it over or remove them.
 */

export const GRACE_DAYS = 7;
/** Backup copies age out this many days after the deletion runs (see docs: retention exceptions). */
export const BACKUP_RETENTION_DAYS = 35;
const DAY = 86_400_000;

export const RETENTION_EXCEPTIONS = [
  "shared_business_records", // entries you made inside someone else's business stay in its books
  "security_log", // account-level sign-in/security events keep an anonymous id (no name/email)
  "backups", // copies in backups expire after BACKUP_RETENTION_DAYS
] as const;

type Plan = {
  purge: { id: string; name: string; kind: string }[];
  leave: { id: string; name: string; role: string }[];
  blockers: { id: string; name: string; reason: "owner_with_members" }[];
};

/** What deletion would do right now, and what blocks it. */
export async function deletionPlan(userId: string, db: DbExecutor = getDb()): Promise<Plan> {
  const mine = await db
    .select({ id: tenants.id, name: tenants.displayName, kind: tenants.kind, role: memberships.role })
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .where(and(eq(memberships.userId, userId), eq(memberships.status, "active")));
  const plan: Plan = { purge: [], leave: [], blockers: [] };
  for (const w of mine) {
    const others = await db
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.tenantId, w.id), eq(memberships.status, "active"), sql`${memberships.userId} <> ${userId}`));
    if (others.length === 0) plan.purge.push({ id: w.id, name: w.name, kind: w.kind });
    else if (w.role === "owner" && !others.some((o) => o.role === "owner")) plan.blockers.push({ id: w.id, name: w.name, reason: "owner_with_members" });
    else plan.leave.push({ id: w.id, name: w.name, role: w.role });
  }
  return plan;
}

function view(r: typeof accountDeletionRequests.$inferSelect | undefined) {
  if (!r) return null;
  return {
    id: r.id,
    status: r.status,
    requestedAt: r.requestedAt.toISOString(),
    scheduledFor: r.scheduledFor.toISOString(),
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
    completedAt: r.completedAt?.toISOString() ?? null,
    backupExpiryAt: r.backupExpiryAt?.toISOString() ?? null,
    summary: r.summary,
  };
}

export async function deletionStatus(userId: string) {
  const [latest] = await getDb()
    .select()
    .from(accountDeletionRequests)
    .where(eq(accountDeletionRequests.userId, userId))
    .orderBy(desc(accountDeletionRequests.requestedAt))
    .limit(1);
  return { request: view(latest), plan: await deletionPlan(userId), graceDays: GRACE_DAYS, backupRetentionDays: BACKUP_RETENTION_DAYS, exceptions: RETENTION_EXCEPTIONS };
}

export async function requestDeletion(session: AuthSession, input: { confirmEmail: string }, meta?: RequestMeta, now = new Date()) {
  requireRecentSignIn(session, now);
  if (input.confirmEmail.trim().toLowerCase() !== session.user.email.toLowerCase()) {
    throw validationFailed([{ path: ["confirmEmail"], message: "Type your account email to confirm" }]);
  }
  const userId = session.user.id;
  const plan = await deletionPlan(userId);
  if (plan.blockers.length) throw new AppError("CONFLICT", 409, "Hand over or remove members from your shared business workspaces first", { blockers: plan.blockers });
  const db = getDb();
  const [existing] = await db
    .select()
    .from(accountDeletionRequests)
    .where(and(eq(accountDeletionRequests.userId, userId), eq(accountDeletionRequests.status, "pending")))
    .limit(1);
  if (existing) return view(existing);
  const scheduledFor = new Date(now.getTime() + GRACE_DAYS * DAY);
  const [row] = await db.insert(accountDeletionRequests).values({ userId, requestedAt: now, scheduledFor, summary: { plan } }).returning();
  await recordAudit(db, { actorUserId: userId, action: "account.deletion_requested", entityType: "user", entityId: userId, metadata: { scheduledFor: scheduledFor.toISOString(), purge: plan.purge.length, leave: plan.leave.length }, request: meta });
  const url = `${new URL(getEnv().BETTER_AUTH_URL).origin}${BASE_PATH}/app/settings/privacy`;
  await sendMail({
    to: session.user.email,
    kind: "account-deletion",
    subject: "THARAA | ثراء — طلب حذف الحساب / Account deletion request",
    text: `طلبت حذف حسابك في ثراء. سيُنفَّذ الحذف بعد ${GRACE_DAYS} أيام (${scheduledFor.toISOString().slice(0, 10)}). يمكنك الإلغاء قبل ذلك من صفحة الخصوصية.\nYou asked to delete your THARAA account. It will be deleted after ${GRACE_DAYS} days unless you cancel it on the privacy page.\n${url}`,
    actionUrl: url,
  });
  return view(row);
}

export async function cancelDeletion(userId: string, meta?: RequestMeta, now = new Date()) {
  const db = getDb();
  const [row] = await db
    .update(accountDeletionRequests)
    .set({ status: "cancelled", cancelledAt: now })
    .where(and(eq(accountDeletionRequests.userId, userId), eq(accountDeletionRequests.status, "pending")))
    .returning();
  if (!row) throw notFound("No pending deletion request");
  await recordAudit(db, { actorUserId: userId, action: "account.deletion_cancelled", entityType: "user", entityId: userId, request: meta });
  return view(row);
}

async function tablesWithTenant(db: DbExecutor): Promise<string[]> {
  const rows = (await db.execute(sql`
    select c.table_name as t from information_schema.columns c
    join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
    where c.table_schema = 'public' and c.column_name = 'tenant_id' and c.table_name <> 'audit_events'
    order by 1`)) as unknown as { t: string }[];
  return rows.map((r) => r.t);
}

/** User-level tables (user_id, no tenant_id) to clear. The users row and the request itself stay. */
async function userTables(db: DbExecutor): Promise<string[]> {
  const rows = (await db.execute(sql`
    select c.table_name as t from information_schema.columns c
    join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
    where c.table_schema = 'public' and c.column_name = 'user_id'
      and c.table_name not in (select table_name from information_schema.columns where table_schema = 'public' and column_name = 'tenant_id')
      and c.table_name not in ('users', 'account_deletion_requests')
    order by 1`)) as unknown as { t: string }[];
  return rows.map((r) => r.t);
}

async function executeOne(req: typeof accountDeletionRequests.$inferSelect, now: Date) {
  return getDb().transaction(async (tx) => {
    const plan = await deletionPlan(req.userId, tx);
    if (plan.blockers.length) {
      await tx.update(accountDeletionRequests).set({ summary: { ...(req.summary as object), blockedAt: now.toISOString(), blockers: plan.blockers } }).where(eq(accountDeletionRequests.id, req.id));
      return { id: req.id, outcome: "blocked" as const };
    }
    // Rows inside a purged workspace reference each other; check those links at commit instead.
    if (plan.purge.length) await tx.execute(sql`set constraints all deferred`);
    const tenantTables = plan.purge.length ? await tablesWithTenant(tx) : [];
    for (const w of plan.purge) {
      await tx.delete(tenants).where(eq(tenants.id, w.id));
      // Rows that hang off another row without their own cascade from tenants (journal lines under entries,
      // for example): with the tenant gone, the immutability triggers let these go too.
      for (const t of tenantTables) await tx.execute(sql`delete from ${sql.identifier(t)} where tenant_id = ${w.id}`);
    }
    for (const w of plan.leave) {
      await tx.update(memberships).set({ status: "revoked", revokedAt: now, updatedAt: now }).where(and(eq(memberships.tenantId, w.id), eq(memberships.userId, req.userId)));
    }
    const removed: Record<string, number> = {};
    // Delete children before parents where user tables reference each other (retry until stable).
    let pending = await userTables(tx);
    for (let pass = 0; pass < 4 && pending.length; pass++) {
      const next: string[] = [];
      for (const t of pending) {
        try {
          await tx.execute(sql`savepoint del_user_table`);
          const res = (await tx.execute(sql`delete from ${sql.identifier(t)} where user_id = ${req.userId} returning 1`)) as unknown as unknown[];
          await tx.execute(sql`release savepoint del_user_table`);
          if (res.length) removed[t] = res.length;
        } catch {
          await tx.execute(sql`rollback to savepoint del_user_table`);
          next.push(t);
        }
      }
      pending = next;
    }
    if (pending.length) throw new Error(`account deletion could not clear: ${pending.join(", ")}`);
    await tx.execute(sql`delete from auth_verifications where value = ${req.userId}`);
    await tx
      .update(users)
      .set({ name: "Deleted user", email: `deleted+${req.userId}@deleted.invalid`, emailVerified: false, image: null, twoFactorEnabled: false, updatedAt: now })
      .where(eq(users.id, req.userId));
    const backupExpiryAt = new Date(now.getTime() + BACKUP_RETENTION_DAYS * DAY);
    const summary = {
      purgedWorkspaces: plan.purge.length,
      leftWorkspaces: plan.leave.length,
      removed,
      retained: RETENTION_EXCEPTIONS,
    };
    await tx.update(accountDeletionRequests).set({ status: "completed", completedAt: now, backupExpiryAt, summary }).where(eq(accountDeletionRequests.id, req.id));
    await recordAudit(tx, { actorUserId: req.userId, action: "account.deleted", entityType: "user", entityId: req.userId, metadata: { purgedWorkspaces: plan.purge.length, leftWorkspaces: plan.leave.length } });
    return { id: req.id, outcome: "completed" as const };
  });
}

/** Runs due requests once (cron / `pnpm account-deletions:run`). Completed requests are never re-run. */
export async function runAccountDeletions(now = new Date()) {
  const due = await getDb()
    .select()
    .from(accountDeletionRequests)
    .where(and(eq(accountDeletionRequests.status, "pending"), lte(accountDeletionRequests.scheduledFor, now)))
    .orderBy(accountDeletionRequests.scheduledFor)
    .limit(50);
  const results = [];
  for (const r of due) results.push(await executeOne(r, now));
  return results;
}
