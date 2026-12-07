import { apiRoute, readJson } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { deleteRule, setRuleActive } from "@/server/services/merchants";
import { ruleToggleSchema } from "@/server/validation/capture";

type P = { workspaceId: string; ruleId: string };
export const PATCH = apiRoute<P>(async ({ request, session, params }) =>
  setRuleActive(await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read"), params.ruleId, (await readJson(request, ruleToggleSchema)).active),
);
export const DELETE = apiRoute<P>(async ({ session, params }) => deleteRule(await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read"), params.ruleId));
