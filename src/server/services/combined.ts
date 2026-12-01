import "server-only";
import { resolveWorkspaceAccess } from "../authz/workspace-access";
import { listWorkspacesForUser, type WorkspaceSummary } from "./workspaces";

export type CombinedScope = "all" | "businesses";

export interface CombinedView {
  scope: CombinedScope;
  /** Only workspaces where the user currently holds reports:read (M04-F01). */
  workspaces: WorkspaceSummary[];
  /**
   * Consolidated figures are NOT computed in checkpoint A. They require the
   * ledger (checkpoint B) and the reporting engine with internal-flow
   * elimination (checkpoint C). Always null here, never a placeholder number.
   */
  figures: null;
  status: "not_implemented";
}

/**
 * Builds the read-only combined scope. Membership is re-checked per workspace
 * at request time, so a revoked workspace drops out immediately.
 */
export async function getCombinedView(userId: string, scope: CombinedScope): Promise<CombinedView> {
  const all = await listWorkspacesForUser(userId);
  const included: WorkspaceSummary[] = [];
  for (const ws of all) {
    if (scope === "businesses" && ws.kind !== "business") continue;
    const ctx = await resolveWorkspaceAccess(userId, ws.id);
    if (ctx?.permissions.has("reports:read")) included.push(ws);
  }
  return { scope, workspaces: included, figures: null, status: "not_implemented" };
}
