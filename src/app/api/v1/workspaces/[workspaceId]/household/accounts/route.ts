import { z } from "zod";
import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { createHouseholdAccount } from "@/server/services/household";
import { createAccountSchema } from "@/server/validation/capture";

const schema = createAccountSchema.extend({ visibility: z.enum(["shared", "private"]) });

/** M24-F07: add a shared account to the family space, or a private one to your own personal space. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "accounts:write");
  const { visibility, ...input } = await readJson(request, schema);
  return json({ data: await createHouseholdAccount(ctx, input, visibility, meta) }, 201, meta.requestId);
});
