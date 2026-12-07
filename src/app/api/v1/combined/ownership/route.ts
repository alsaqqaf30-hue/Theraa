import { apiRoute, readJson } from "@/server/api/handler";
import { setOwnership } from "@/server/services/group";
import { groupOwnershipSchema } from "@/server/validation/capture";

/** PUT { workspaceId (business), ownershipPct, stakeAssetId? } */
export const PUT = apiRoute(async ({ request, session }) => setOwnership(session.user.id, await readJson(request, groupOwnershipSchema)));
