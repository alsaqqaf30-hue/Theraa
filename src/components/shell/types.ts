import type { Dictionary } from "@/lib/i18n";

export interface ShellWorkspace {
  id: string;
  kind: "personal" | "business" | "household";
  displayName: string;
  baseCurrency: string;
  role: string;
}

export type ShellT = Pick<Dictionary, "nav" | "modes" | "switcher" | "a11y" | "workspace" | "common"> & {
  signOut: string;
  themes: Dictionary["profile"]["themes"];
};

export type ActiveScope =
  | { type: "workspace"; workspace: ShellWorkspace }
  | { type: "combined"; scope: "all" | "businesses" }
  | { type: "none" };

const WS_RE = /^\/app\/w\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

export function resolveActive(pathname: string, scopeParam: string | null, workspaces: ShellWorkspace[]): ActiveScope {
  if (pathname.startsWith("/app/combined")) return { type: "combined", scope: scopeParam === "businesses" ? "businesses" : "all" };
  const m = WS_RE.exec(pathname);
  const ws = m && workspaces.find((w) => w.id === m[1].toLowerCase());
  return ws ? { type: "workspace", workspace: ws } : { type: "none" };
}
