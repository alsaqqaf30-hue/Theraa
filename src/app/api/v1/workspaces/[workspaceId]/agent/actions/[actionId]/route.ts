import { z } from "zod";
import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { notFound } from "@/server/errors";
import { decideAgentAction } from "@/server/services/agent";

const decisionSchema = z.object({ decision: z.enum(["confirm", "cancel"]), post: z.boolean().optional() }).strict();

/** The user's explicit confirmation (or cancellation) of an AI proposal. */
export const POST = apiRoute<{ workspaceId: string; actionId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read");
  const { decision, post } = await readJson(request, decisionSchema);
  if (!z.string().uuid().safeParse(params.actionId).success) throw notFound("Action not found");
  return decideAgentAction(ctx, params.actionId, decision, { post, request: meta });
});
