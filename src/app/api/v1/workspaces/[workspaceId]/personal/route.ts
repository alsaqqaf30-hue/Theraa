import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { validationFailed } from "@/server/errors";
import { familySupport, giving, healthSnapshot, personalSummary } from "@/server/services/personal";
import { personalQuerySchema } from "@/server/validation/capture";

/** GET ?report=summary&from&to · family&from&to&recipients=id,id · giving&year · health&asOf */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  const q = parseQuery(request, personalQuerySchema);
  if (q.report === "giving") return giving(ctx, q.year);
  if (q.report === "health") return healthSnapshot(ctx, q.asOf);
  if (!q.from || !q.to) throw validationFailed([{ path: ["from"], message: "Choose a period", code: "required" }]);
  if (q.report === "family") return familySupport(ctx, q.from, q.to, (q.recipients ?? "").split(",").filter(Boolean));
  return personalSummary(ctx, q.from, q.to);
});
