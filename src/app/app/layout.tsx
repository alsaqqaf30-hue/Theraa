import { Suspense } from "react";
import { AppChrome } from "@/components/shell/AppChrome";
import type { ShellT } from "@/components/shell/types";
import { getI18n, getTheme } from "@/lib/i18n/server";
import { requirePageSession } from "@/server/auth/session";
import { getProfile } from "@/server/services/profile";
import { listWorkspacesForUser } from "@/server/services/workspaces";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requirePageSession();
  const [{ locale, t }, theme, workspaces, profile] = await Promise.all([
    getI18n(),
    getTheme(),
    listWorkspacesForUser(session.user.id),
    getProfile(session.user.id),
  ]);
  const shellT: ShellT = {
    nav: t.nav,
    modes: t.modes,
    switcher: t.switcher,
    a11y: t.a11y,
    workspace: t.workspace,
    common: t.common,
    signOut: t.auth.signOut,
    themes: t.profile.themes,
  };
  return (
    <Suspense>
      <AppChrome
        t={shellT}
        locale={locale}
        theme={theme}
        user={{ name: profile?.displayName || session.user.name, email: session.user.email }}
        workspaces={workspaces}
      >
        {children}
      </AppChrome>
    </Suspense>
  );
}
