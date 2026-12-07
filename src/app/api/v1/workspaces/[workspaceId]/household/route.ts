import { z } from "zod";
import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { householdOverview } from "@/server/services/household";

const q = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });

/** M02-F09: family overview for a month (who paid, who put money in, by category). */
export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read");
  return householdOverview(ctx, parseQuery(request, q).month);
});
