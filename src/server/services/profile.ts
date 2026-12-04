import "server-only";
import { eq } from "drizzle-orm";
import { recordAudit, type RequestMeta } from "../audit/audit";
import { getDb } from "../db/client";
import { userProfiles, users } from "../db/schema";
import type { UpdatePreferencesInput } from "../validation/workspace";

export async function getProfile(userId: string) {
  const rows = await getDb()
    .select({
      userId: users.id,
      email: users.email,
      name: users.name,
      emailVerified: users.emailVerified,
      displayName: userProfiles.displayName,
      locale: userProfiles.locale,
      theme: userProfiles.theme,
      timezone: userProfiles.timezone,
      defaultCurrency: userProfiles.defaultCurrency,
      weekStartsOn: userProfiles.weekStartsOn,
    })
    .from(users)
    .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0] ?? null;
}

export async function updatePreferences(userId: string, input: UpdatePreferencesInput, request?: RequestMeta) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(userProfiles).where(eq(userProfiles.userId, userId)).limit(1);
    const values = { ...input, updatedAt: new Date() };
    const [after] = before
      ? await tx.update(userProfiles).set(values).where(eq(userProfiles.userId, userId)).returning()
      : await tx
          .insert(userProfiles)
          .values({ userId, displayName: input.displayName ?? "", ...values })
          .returning();
    await recordAudit(tx, {
      actorUserId: userId,
      action: "profile.updated",
      entityType: "user_profile",
      entityId: userId,
      before: before ?? null,
      after,
      request,
    });
    return after;
  });
}
