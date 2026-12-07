import { apiRoute } from "@/server/api/handler";
import { deleteLink } from "@/server/services/group";

export const DELETE = apiRoute<{ linkId: string }>(async ({ session, params }) => {
  await deleteLink(session.user.id, params.linkId);
  return { deleted: true };
});
