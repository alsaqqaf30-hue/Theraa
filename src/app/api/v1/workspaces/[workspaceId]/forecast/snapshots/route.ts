import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { forecastAccuracy, takeSnapshot } from "@/server/services/forecast";
import { forecastSnapshotSchema } from "@/server/validation/capture";

type P = { workspaceId: string };

export const GET = apiRoute<P>(async ({ session, params }) => forecastAccuracy(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read")));

export const POST = apiRoute<P>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return json({ data: await takeSnapshot(ctx, await readJson(request, forecastSnapshotSchema), meta) }, 201, meta.requestId);
});
