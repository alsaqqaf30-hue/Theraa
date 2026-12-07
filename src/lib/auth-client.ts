"use client";

import { passkeyClient } from "@better-auth/passkey/client";
import { twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { BASE_PATH } from "./base-path";

/** Browser client for Better Auth endpoints under /api/auth (same origin). */
export const authClient = createAuthClient({ basePath: `${BASE_PATH}/api/auth`, plugins: [passkeyClient(), twoFactorClient()] });
