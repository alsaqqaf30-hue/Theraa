import { apiRoute } from "@/server/api/handler";
import { deleteRate } from "@/server/services/group";

export const DELETE = apiRoute<{ rateId: string }>(async ({ session, params }) => deleteRate(session.user.id, params.rateId));
