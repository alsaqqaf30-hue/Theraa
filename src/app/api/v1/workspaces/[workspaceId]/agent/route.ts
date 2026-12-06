import { z } from "zod";
import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { agentUsage, listPendingActions, runAgent } from "@/server/services/agent";

const agentSchema = z
  .object({
    messages: z
      .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().trim().min(1).max(4000) }).strict())
      .min(1)
      .max(40),
    locale: z.enum(["ar", "en"]).default("ar"),
  })
  .strict();

/** AI agent turn. Reads go through the permission-checked services; writes come back as proposals to confirm. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read");
  const { messages, locale } = await readJson(request, agentSchema);
  return runAgent(ctx, messages, locale);
});

/** Open proposals of this user in this workspace, and today's usage. */
export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read");
  return { pending: await listPendingActions(ctx), usage: await agentUsage(session.user.id) };
});
