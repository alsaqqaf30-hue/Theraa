import { z } from "zod";
import { apiRoute, json, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { contribute } from "@/server/services/household";

const schema = z
  .object({
    fromAccountId: z.string().uuid(),
    toAccountId: z.string().uuid(),
    amount: z.string().trim().min(1).max(32),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    note: z.string().trim().max(200).nullish(),
  })
  .strict();

/** M02-F09: put your own money (from a private account) into a shared family account. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:post");
  return json({ data: await contribute(ctx, await readJson(request, schema), meta) }, 201, meta.requestId);
});
