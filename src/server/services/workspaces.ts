import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { assertPermission, type WorkspaceContext } from "../authz/workspace-access";
import { getDb, type DbExecutor } from "../db/client";
import {
  businessEntities,
  categories,
  ledgerAccounts,
  memberships,
  personalWorkspaces,
  tenants,
  userProfiles,
} from "../db/schema";
import { conflict, notFound } from "../errors";
import type {
  CreateBusinessInput,
  CreatePersonalWorkspaceInput,
  UpdateWorkspaceInput,
} from "../validation/workspace";
import { categoryTemplateFor, ledgerTemplateFor } from "./templates";

export interface Actor {
  userId: string;
  displayName: string;
  request?: RequestMeta;
}

export interface WorkspaceSummary {
  id: string;
  kind: "personal" | "business" | "household";
  displayName: string;
  baseCurrency: string;
  role: string;
}

export interface WorkspaceDetail {
  id: string;
  kind: "personal" | "business" | "household";
  displayName: string;
  baseCurrency: string;
  timezone: string;
  fiscalYearStartMonth: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  business: null | {
    legalName: string;
    tradeName: string | null;
    tradeLicenseNumber: string | null;
    taxRegistrationNumber: string | null;
    countryCode: string;
    contactEmail: string | null;
    contactPhone: string | null;
    industry: string | null;
  };
}

/** Seeds the workspace's own chart of accounts and categories. */
async function seedWorkspaceDefaults(tx: DbExecutor, tenantId: string, kind: "personal" | "business" | "household") {
  const ledger = ledgerTemplateFor(kind);
  const inserted = await tx
    .insert(ledgerAccounts)
    .values(
      ledger.map((l) => ({
        tenantId,
        code: l.code,
        nameAr: l.nameAr,
        nameEn: l.nameEn,
        accountClass: l.accountClass,
        systemKey: l.systemKey ?? null,
        isControl: l.isControl ?? false,
      })),
    )
    .returning({ id: ledgerAccounts.id, code: ledgerAccounts.code });
  const idByCode = new Map(inserted.map((r) => [r.code, r.id]));
  for (const l of ledger) {
    if (!l.parent) continue;
    await tx
      .update(ledgerAccounts)
      .set({ parentId: idByCode.get(l.parent)! })
      .where(and(eq(ledgerAccounts.tenantId, tenantId), eq(ledgerAccounts.code, l.code)));
  }

  let order = 0;
  for (const c of categoryTemplateFor(kind)) {
    const [parent] = await tx
      .insert(categories)
      .values({
        tenantId,
        kind: c.kind,
        nameAr: c.nameAr,
        nameEn: c.nameEn,
        systemKey: c.key,
        spendingClass: c.spendingClass ?? null,
        sortOrder: order++,
      })
      .returning({ id: categories.id });
    if (c.children?.length) {
      await tx.insert(categories).values(
        c.children.map((child, i) => ({
          tenantId,
          parentId: parent.id,
          kind: c.kind,
          nameAr: child.nameAr,
          nameEn: child.nameEn,
          systemKey: child.key,
          spendingClass: child.spendingClass ?? null,
          sortOrder: i,
        })),
      );
    }
  }
}

export async function createPersonalWorkspace(
  actor: Actor,
  input: CreatePersonalWorkspaceInput,
): Promise<WorkspaceSummary> {
  const db = getDb();
  try {
    return await db.transaction(async (tx) => {
      const existing = await tx
        .select({ tenantId: personalWorkspaces.tenantId })
        .from(personalWorkspaces)
        .where(eq(personalWorkspaces.ownerUserId, actor.userId))
        .limit(1);
      if (existing.length) throw conflict("A personal workspace already exists for this user");

      const displayName = input.displayName ?? actor.displayName;
      const [tenant] = await tx
        .insert(tenants)
        .values({
          kind: "personal",
          displayName,
          baseCurrency: input.baseCurrency,
          timezone: input.timezone,
          fiscalYearStartMonth: input.fiscalYearStartMonth,
          createdByUserId: actor.userId,
        })
        .returning();
      await tx.insert(personalWorkspaces).values({ tenantId: tenant.id, ownerUserId: actor.userId });
      await tx.insert(memberships).values({ tenantId: tenant.id, userId: actor.userId, role: "owner" });
      await seedWorkspaceDefaults(tx, tenant.id, "personal");
      await recordAudit(tx, {
        tenantId: tenant.id,
        actorUserId: actor.userId,
        action: "workspace.created",
        entityType: "tenant",
        entityId: tenant.id,
        after: { kind: "personal", displayName, baseCurrency: tenant.baseCurrency, timezone: tenant.timezone },
        request: actor.request,
      });
      return {
        id: tenant.id,
        kind: "personal" as const,
        displayName: tenant.displayName,
        baseCurrency: tenant.baseCurrency,
        role: "owner",
      };
    });
  } catch (err) {
    // Concurrent double-submit: the unique owner constraint fires.
    if (isUniqueViolation(err, "personal_workspaces_owner_user_id_unique")) {
      throw conflict("A personal workspace already exists for this user");
    }
    throw err;
  }
}

export async function createBusinessWorkspace(actor: Actor, input: CreateBusinessInput): Promise<WorkspaceSummary> {
  const db = getDb();
  return db.transaction(async (tx) => {
    const displayName = input.tradeName ?? input.legalName;
    const [tenant] = await tx
      .insert(tenants)
      .values({
        kind: "business",
        displayName,
        baseCurrency: input.baseCurrency,
        timezone: input.timezone,
        fiscalYearStartMonth: input.fiscalYearStartMonth,
        createdByUserId: actor.userId,
      })
      .returning();
    await tx.insert(businessEntities).values({
      tenantId: tenant.id,
      legalName: input.legalName,
      tradeName: input.tradeName ?? null,
      tradeLicenseNumber: input.tradeLicenseNumber ?? null,
      taxRegistrationNumber: input.taxRegistrationNumber ?? null,
      countryCode: input.countryCode,
      contactEmail: input.contactEmail ?? null,
      contactPhone: input.contactPhone ?? null,
      industry: input.industry ?? null,
    });
    await tx.insert(memberships).values({ tenantId: tenant.id, userId: actor.userId, role: "owner" });
    await seedWorkspaceDefaults(tx, tenant.id, "business");
    await recordAudit(tx, {
      tenantId: tenant.id,
      actorUserId: actor.userId,
      action: "workspace.created",
      entityType: "tenant",
      entityId: tenant.id,
      after: { kind: "business", legalName: input.legalName, displayName, baseCurrency: tenant.baseCurrency },
      request: actor.request,
    });
    return {
      id: tenant.id,
      kind: "business" as const,
      displayName: tenant.displayName,
      baseCurrency: tenant.baseCurrency,
      role: "owner",
    };
  });
}

/**
 * M24-F07 / M02-F09: a family (household) space. It is shared by invitation; what each member keeps
 * private stays in their own personal space, which is never shared.
 */
export async function createHouseholdWorkspace(actor: Actor, input: { displayName: string; baseCurrency: string; timezone: string; fiscalYearStartMonth: number }): Promise<WorkspaceSummary> {
  return getDb().transaction(async (tx) => {
    const [tenant] = await tx
      .insert(tenants)
      .values({ kind: "household", displayName: input.displayName, baseCurrency: input.baseCurrency, timezone: input.timezone, fiscalYearStartMonth: input.fiscalYearStartMonth, createdByUserId: actor.userId })
      .returning();
    await tx.insert(memberships).values({ tenantId: tenant.id, userId: actor.userId, role: "owner" });
    await seedWorkspaceDefaults(tx, tenant.id, "household");
    await recordAudit(tx, {
      tenantId: tenant.id,
      actorUserId: actor.userId,
      action: "workspace.created",
      entityType: "tenant",
      entityId: tenant.id,
      after: { kind: "household", displayName: tenant.displayName, baseCurrency: tenant.baseCurrency },
      request: actor.request,
    });
    return { id: tenant.id, kind: "household" as const, displayName: tenant.displayName, baseCurrency: tenant.baseCurrency, role: "owner" };
  });
}

/** All active workspaces the user is an active member of. */
export async function listWorkspacesForUser(userId: string): Promise<WorkspaceSummary[]> {
  const rows = await getDb()
    .select({
      id: tenants.id,
      kind: tenants.kind,
      displayName: tenants.displayName,
      baseCurrency: tenants.baseCurrency,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
    .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"), eq(tenants.status, "active")))
    .orderBy(sql`case when ${tenants.kind} = 'personal' then 0 else 1 end`, asc(tenants.createdAt));
  return rows;
}

export async function getWorkspaceDetail(ctx: WorkspaceContext, db: DbExecutor = getDb()): Promise<WorkspaceDetail> {
  assertPermission(ctx, "workspace:read");
  const rows = await db
    .select({ tenant: tenants, business: businessEntities })
    .from(tenants)
    .leftJoin(businessEntities, eq(businessEntities.tenantId, tenants.id))
    .where(eq(tenants.id, ctx.tenantId))
    .limit(1);
  const row = rows[0];
  if (!row) throw notFound("Workspace not found");
  const { tenant: t, business: b } = row;
  return {
    id: t.id,
    kind: t.kind,
    displayName: t.displayName,
    baseCurrency: t.baseCurrency,
    timezone: t.timezone,
    fiscalYearStartMonth: t.fiscalYearStartMonth,
    version: t.version,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    business: b
      ? {
          legalName: b.legalName,
          tradeName: b.tradeName,
          tradeLicenseNumber: b.tradeLicenseNumber,
          taxRegistrationNumber: b.taxRegistrationNumber,
          countryCode: b.countryCode,
          contactEmail: b.contactEmail,
          contactPhone: b.contactPhone,
          industry: b.industry,
        }
      : null,
  };
}

/**
 * Updates workspace settings / business profile with optimistic locking:
 * the caller must send the version it read; a stale version is a 409.
 * Base currency is deliberately not updatable (M25-F15).
 */
export async function updateWorkspace(
  ctx: WorkspaceContext,
  input: UpdateWorkspaceInput,
  request?: RequestMeta,
): Promise<WorkspaceDetail> {
  assertPermission(ctx, "workspace:update");
  const db = getDb();
  return db.transaction(async (tx) => {
    const before = await getWorkspaceDetail(ctx, tx);
    if (input.business && ctx.kind !== "business") throw conflict("Only business workspaces have a business profile");

    const tenantPatch: Partial<typeof tenants.$inferInsert> = {};
    if (input.displayName !== undefined) tenantPatch.displayName = input.displayName;
    if (input.timezone !== undefined) tenantPatch.timezone = input.timezone;
    if (input.fiscalYearStartMonth !== undefined) tenantPatch.fiscalYearStartMonth = input.fiscalYearStartMonth;

    const updated = await tx
      .update(tenants)
      .set({ ...tenantPatch, version: sql`${tenants.version} + 1`, updatedAt: new Date() })
      .where(and(eq(tenants.id, ctx.tenantId), eq(tenants.version, input.version)))
      .returning({ id: tenants.id });
    if (updated.length === 0) throw conflict("Workspace was modified by someone else; reload and try again");

    if (input.business && Object.keys(input.business).length) {
      await tx
        .update(businessEntities)
        .set({ ...input.business, updatedAt: new Date() })
        .where(eq(businessEntities.tenantId, ctx.tenantId));
    }
    const after = await getWorkspaceDetail(ctx, tx);
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "workspace.updated",
      entityType: "tenant",
      entityId: ctx.tenantId,
      before,
      after,
      request,
    });
    return after;
  });
}

export async function listCategories(ctx: WorkspaceContext) {
  assertPermission(ctx, "categories:read");
  return getDb()
    .select({
      id: categories.id,
      parentId: categories.parentId,
      kind: categories.kind,
      nameAr: categories.nameAr,
      nameEn: categories.nameEn,
      spendingClass: categories.spendingClass,
      archived: sql<boolean>`${categories.archivedAt} is not null`,
    })
    .from(categories)
    .where(eq(categories.tenantId, ctx.tenantId))
    .orderBy(asc(categories.kind), asc(categories.sortOrder), asc(categories.nameEn));
}

export async function listLedgerAccounts(ctx: WorkspaceContext) {
  assertPermission(ctx, "accounts:read");
  return getDb()
    .select({
      id: ledgerAccounts.id,
      code: ledgerAccounts.code,
      nameAr: ledgerAccounts.nameAr,
      nameEn: ledgerAccounts.nameEn,
      accountClass: ledgerAccounts.accountClass,
      systemKey: ledgerAccounts.systemKey,
      isControl: ledgerAccounts.isControl,
      parentId: ledgerAccounts.parentId,
    })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.tenantId, ctx.tenantId))
    .orderBy(asc(ledgerAccounts.code));
}

export async function getUserProfile(userId: string) {
  const rows = await getDb().select().from(userProfiles).where(eq(userProfiles.userId, userId)).limit(1);
  return rows[0] ?? null;
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  const c = e?.cause ?? e;
  return c?.code === "23505" && (!constraint || c?.constraint_name === constraint);
}
