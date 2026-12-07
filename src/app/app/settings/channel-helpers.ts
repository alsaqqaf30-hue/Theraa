import "server-only";
import { resolveWorkspaceAccess } from "@/server/authz/workspace-access";
import { listWorkspacesForUser } from "@/server/services/workspaces";

/** Workspaces where the user may record transactions (business ones must be chosen explicitly). */
export async function writableWorkspaces(userId: string, labels: { personal: string; business: string; household?: string }, need: string[] = ["transactions:write"]) {
  const out: { id: string; label: string }[] = [];
  for (const w of await listWorkspacesForUser(userId)) {
    const ctx = await resolveWorkspaceAccess(userId, w.id);
    if (ctx && need.every((p) => ctx.permissions.has(p as never))) out.push({ id: w.id, label: `${w.displayName} · ${w.kind === "business" ? labels.business : w.kind === "household" ? (labels.household ?? labels.personal) : labels.personal}` });
  }
  return out;
}
