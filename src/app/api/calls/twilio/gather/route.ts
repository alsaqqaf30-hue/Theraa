import { gatherTwiml } from "@/server/services/calls";
import { rejected, twilioRequest, twiml } from "../_shared";

export async function POST(request: Request) {
  const { ok, sessionId, params } = await twilioRequest(request, "gather");
  if (!ok) return rejected();
  return twiml(await gatherTwiml(sessionId, params.SpeechResult));
}
