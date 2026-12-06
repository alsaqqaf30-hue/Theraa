import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { detectRecurring, dismissRecurring, undismissRecurring } from "@/server/services/recurring";
import { recurringDismissSchema } from "@/server/validation/capture";

export const GET = apiRoute<{ workspaceId: string }>(async ({ session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read");
  return detectRecurring(ctx);
});

/** Decline a suggestion (M14-F04): hides it; no transaction changes. */
export const POST = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return dismissRecurring(ctx, (await readJson(request, recurringDismissSchema)).key);
});

export const DELETE = apiRoute<{ workspaceId: string }>(async ({ request, session, params }) => {
  const ctx = await requireWorkspaceAccess(session.user.id, params.workspaceId, "budgets:write");
  return undismissRecurring(ctx, (await readJson(request, recurringDismissSchema)).key);
});
