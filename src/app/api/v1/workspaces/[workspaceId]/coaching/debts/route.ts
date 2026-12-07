import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { debtGuidance } from "@/server/services/coaching";
import { debtGuidanceSchema } from "@/server/validation/capture";

/** M10-F13: snowball vs avalanche over loans and cards (read-only; nothing is paid). */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) =>
  debtGuidance(await requireWorkspaceAccess(session.user.id, params.workspaceId, "reports:read"), await readJson(request, debtGuidanceSchema)),
);
