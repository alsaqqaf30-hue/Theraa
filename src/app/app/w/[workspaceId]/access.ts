import "server-only";
import { notFound } from "next/navigation";
import { cache } from "react";
import { requirePageSession } from "@/server/auth/session";
import { resolveWorkspaceAccess } from "@/server/authz/workspace-access";

/** Page-level workspace authorisation: same rules as the API, 404 when not a member. */
export const getPageWorkspace = cache(async (workspaceId: string) => {
  const session = await requirePageSession();
  const ctx = await resolveWorkspaceAccess(session.user.id, workspaceId);
  if (!ctx || !ctx.permissions.has("workspace:read")) notFound();
  return { session, ctx };
});
