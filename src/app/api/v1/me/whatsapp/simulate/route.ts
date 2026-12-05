import { randomUUID } from "node:crypto";
import { apiRoute, readJson } from "@/server/api/handler";
import { validationFailed } from "@/server/errors";
import { getIdentity, simulateInbound } from "@/server/services/whatsapp";
import { simulateSchema } from "@/server/validation/capture";

/** «محاكاة فقط»: builds and signs a Meta-shaped event and runs the real webhook handler. Disabled in live mode. */
export const POST = apiRoute(async ({ request, session }) => {
  const input = await readJson(request, simulateSchema);
  const from = input.from || (await getIdentity(session.user.id))?.phoneE164;
  if (!from) throw validationFailed([{ path: ["from"], message: "Enter the sender number", code: "required" }]);
  const messageId = input.messageId ?? `sim.${randomUUID()}`;
  const result = await simulateInbound({ from, id: messageId, type: input.type, body: input.body, transcript: input.transcript }, { forge: input.forge });
  return { messageId, ...result, simulation: true };
});
