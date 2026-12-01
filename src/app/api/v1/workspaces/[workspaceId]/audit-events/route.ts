import { z } from "zod";
import { apiRoute, parseQuery } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { listAuditEvents } from "@/server/services/audit-log";

const query = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  before: z
    .string()
    .regex(/^[0-9]{1,19}$/)
    .transform((v) => BigInt(v))
    .optional(),
});

export const GET = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "audit:read");
  const q = parseQuery(request, query);
  return listAuditEvents(ctx, q);
});
