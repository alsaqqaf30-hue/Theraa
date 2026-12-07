/** Prints a new VAPID key pair for Web Push. Paste into the hosting env settings, never into chat. */
import { generateVAPIDKeys } from "web-push";

const k = generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}`);
