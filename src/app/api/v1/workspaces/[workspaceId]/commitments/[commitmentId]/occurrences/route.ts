import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { matchOccurrence, prepareOccurrenceDraft, rescheduleOccurrence, skipOccurrence } from "@/server/services/commitments";
import { occurrenceActionSchema } from "@/server/validation/capture";

/** prepare = create a draft to pay it (still needs posting); skip; match an existing posted transaction. */
export const POST = apiRoute<{ workspaceId: string; commitmentId: string }>(async ({ request, session, params, meta }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "workspace:read");
  const body = await readJson(request, occurrenceActionSchema);
  if (body.action === "prepare") return prepareOccurrenceDraft(ctx, params.commitmentId, body.dueDate, meta);
  if (body.action === "skip") return skipOccurrence(ctx, params.commitmentId, body.dueDate, meta);
  if (body.action === "reschedule") return rescheduleOccurrence(ctx, params.commitmentId, body.dueDate, body.newDate!, meta);
  return matchOccurrence(ctx, params.commitmentId, body.dueDate, body.transactionId!, meta);
});
