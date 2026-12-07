import { randomUUID } from "node:crypto";
import { apiRoute, readJson } from "@/server/api/handler";
import { forbidden, validationFailed } from "@/server/errors";
import { getIdentity, phoneLinkedToOtherUser, simulateInbound } from "@/server/services/whatsapp";
import { simulateSchema } from "@/server/validation/capture";

/** «محاكاة فقط»: builds and signs a Meta-shaped event and runs the real webhook handler. Disabled in live mode. */
export const POST = apiRoute(async ({ request, session }) => {
  const input = await readJson(request, simulateSchema);
  const from = input.from || (await getIdentity(session.user.id))?.phoneE164;
  if (!from) throw validationFailed([{ path: ["from"], message: "Enter the sender number", code: "required" }]);
  // A user may only impersonate their own number or an unlinked one, never another user's.
  if (await phoneLinkedToOtherUser(from, session.user.id)) throw forbidden("This number belongs to another account");
  const messageId = input.messageId ?? `sim.${randomUUID()}`;
  const result = await simulateInbound({ from, id: messageId, type: input.type, body: input.body, transcript: input.transcript, imageText: input.imageText }, { forge: input.forge });
  return { messageId, ...result, simulation: true };
});
