import { apiRoute } from "@/server/api/handler";
import { requireWorkspaceAccess } from "@/server/authz/workspace-access";
import { dismissReceipt, getReceipt } from "@/server/services/receipts";

type P = { workspaceId: string; receiptId: string };
export const GET = apiRoute<P>(async ({ session, params }) => getReceipt(await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read"), params.receiptId));
export const DELETE = apiRoute<P>(async ({ session, params, meta }) => dismissReceipt(await requireWorkspaceAccess(session.user.id, params.workspaceId, "transactions:read"), params.receiptId, meta));
