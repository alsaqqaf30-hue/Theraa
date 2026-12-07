import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { validationFailed } from "@/server/errors";
import { sheetMigrationCommit, sheetMigrationDryRun } from "@/server/services/statements";
import { sheetMigrationSchema } from "@/server/validation/capture";

/** POST { dryRun, fileName, contentBase64, accountId?, dateFormat? } — Google Sheet migration (M07-F14). Dry run changes nothing. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  const b = await readJson(request, sheetMigrationSchema, 3 * 1024 * 1024);
  if (b.dryRun) return sheetMigrationDryRun(ctx, b);
  if (!b.accountId) throw validationFailed([{ path: ["accountId"], message: "Choose the account", code: "required" }]);
  return sheetMigrationCommit(ctx, { fileName: b.fileName, contentBase64: b.contentBase64, accountId: b.accountId, dateFormat: b.dateFormat }, meta);
});
