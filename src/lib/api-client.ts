"use client";

import { BASE_PATH } from "./base-path";

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
  requestId?: string;
}

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Support reference (the server request id); shown with unexpected errors (M25-F24). */
    readonly requestId: string | null = null,
  ) {
    super(requestId && status >= 500 ? `${message} · ref ${requestId.slice(0, 8)}` : message);
  }
}

/** Same-origin JSON call to the versioned API (/api/v1). */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${BASE_PATH}/api/v1${path}`, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = (json as ApiErrorBody | null)?.error;
    throw new ApiClientError(res.status, err?.code ?? "INTERNAL", err?.message ?? res.statusText, (json as ApiErrorBody | null)?.requestId ?? res.headers.get("x-request-id"));
  }
  return (json as { data: T }).data;
}
