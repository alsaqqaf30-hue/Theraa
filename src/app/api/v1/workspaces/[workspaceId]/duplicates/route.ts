import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { findDuplicates, keepAsNotDuplicates } from "@/server/services/txn-meta";
import { keepDuplicatesSchema } from "@/server/validation/capture";

/** Probable duplicates (M06-F17). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return findDuplicates(ctx);
});

/** "Keep both": the listed transactions are legitimate; they are not flagged again. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:write");
  return keepAsNotDuplicates(ctx, (await readJson(request, keepDuplicatesSchema)).ids, meta);
});
