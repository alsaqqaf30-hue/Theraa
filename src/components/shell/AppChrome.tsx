"use client";

import { BarChart3, CalendarClock, CalendarDays, Target, HandCoins, ShoppingBag, CreditCard, MessageCircle, MessageSquareText, Users, PiggyBank, Briefcase, FileText, FileUp, Gem, HeartHandshake, Landmark, TrendingUp, FolderTree, Home, Layers, Lightbulb, Menu, Receipt, ReceiptText, Settings2, Store, User, Wallet, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Logo } from "@/components/brand/Logo";
import { LanguageToggle } from "./LanguageToggle";
import { ThemeToggle } from "./ThemeToggle";
import { resolveActive, type ActiveScope, type ShellT, type ShellWorkspace } from "./types";
import { UserMenu } from "./UserMenu";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  soon?: string;
  exact?: boolean;
}

function navFor(active: ActiveScope, t: ShellT): NavItem[] {
  if (active.type === "workspace") {
    const base = `/app/w/${active.workspace.id}`;
    return [
      { href: base, label: t.nav.overview, icon: Home, exact: true },
      { href: `${base}/transactions`, label: t.nav.transactions, icon: ReceiptText },
      { href: `${base}/assistant`, label: t.nav.assistant, icon: MessageCircle },
      { href: `${base}/budgets`, label: t.nav.budgets, icon: PiggyBank },
      { href: `${base}/commitments`, label: t.nav.commitments, icon: CalendarClock },
      { href: `${base}/calendar`, label: t.nav.calendar, icon: CalendarDays },
      { href: `${base}/goals`, label: t.nav.goals, icon: Target },
      { href: `${base}/loans`, label: t.nav.loans, icon: HandCoins },
      { href: `${base}/cards`, label: t.nav.cards, icon: CreditCard },
      { href: `${base}/installments`, label: t.nav.installments, icon: ShoppingBag },
      { href: `${base}/assets`, label: t.nav.assets, icon: Gem },
      { href: `${base}/accounts`, label: t.nav.accounts, icon: Wallet },
      { href: `${base}/import`, label: t.nav.importStatement, icon: FileUp },
      { href: `${base}/sms`, label: t.nav.bankMessages, icon: MessageSquareText },
      { href: `${base}/receipts`, label: t.nav.receipts, icon: Receipt },
      { href: `${base}/reports`, label: t.nav.reports, icon: BarChart3 },
      { href: `${base}/forecast`, label: t.nav.forecast, icon: TrendingUp },
      { href: `${base}/categories`, label: t.nav.categories, icon: FolderTree },
      { href: `${base}/merchants`, label: t.nav.merchants, icon: Store },
      { href: `${base}/advice`, label: t.nav.advice, icon: Lightbulb },
      ...(active.workspace.kind === "personal" ? [{ href: `${base}/personal`, label: t.nav.personalFinance, icon: HeartHandshake }] : []),
      ...(active.workspace.kind === "business" ? [{ href: `${base}/business`, label: t.nav.business, icon: FileText }] : []),
      ...(active.workspace.kind === "business" ? [{ href: `${base}/finance`, label: t.nav.bizFinance, icon: Landmark }] : []),
      ...(active.workspace.kind === "household" ? [{ href: `${base}/household`, label: t.nav.household, icon: HeartHandshake }] : []),
      ...(active.workspace.kind !== "personal" ? [{ href: `${base}/members`, label: t.nav.members, icon: Users }] : []),
      { href: `${base}/settings`, label: t.nav.workspaceSettings, icon: Settings2 },
    ];
  }
  if (active.type === "combined") {
    return [{ href: `/app/combined?scope=${active.scope}`, label: t.nav.overview, icon: Layers }];
  }
  return [];
}

function isActive(pathname: string, item: NavItem) {
  const path = item.href.split("?")[0];
  return item.exact ? pathname === path : pathname === path || pathname.startsWith(`${path}/`);
}

function ModeTabs({ t, workspaces, active, className = "" }: { t: ShellT; workspaces: ShellWorkspace[]; active: ActiveScope; className?: string }) {
  const personal = workspaces.find((w) => w.kind === "personal");
  const business = active.type === "workspace" && active.workspace.kind === "business" ? active.workspace : workspaces.find((w) => w.kind === "business");
  const mode = active.type === "combined" ? "combined" : active.type === "workspace" ? active.workspace.kind : null;
  const tabs = [
    { key: "personal", label: t.modes.personal, href: personal ? `/app/w/${personal.id}` : "/app/onboarding", icon: User },
    { key: "business", label: t.modes.business, href: business ? `/app/w/${business.id}` : "/app/businesses/new", icon: Briefcase },
    { key: "combined", label: t.modes.combined, href: "/app/combined?scope=all", icon: Layers },
  ];
  return (
    <nav aria-label={t.modes.label} className={`flex rounded-xl border border-border bg-surface-2 p-1 ${className}`} data-testid="mode-tabs">
      {tabs.map((tab) => {
        const on = mode === tab.key;
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={on ? "page" : undefined}
            data-testid={`mode-${tab.key}`}
            className={`flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors ${on ? "bg-surface text-ink shadow-card" : "text-muted hover:text-ink"}`}
          >
            <tab.icon className="size-4" aria-hidden />
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

function NavList({ items, pathname, onNavigate, soonLabel }: { items: NavItem[]; pathname: string; onNavigate?: () => void; soonLabel: string }) {
  return (
    <ul className="space-y-1">
      {items.map((item) => {
        const on = isActive(pathname, item);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              onClick={onNavigate}
              aria-current={on ? "page" : undefined}
              className={`flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm transition-colors ${on ? "bg-brand text-[#f7f3ea] dark:bg-surface-2 dark:text-ink" : "text-ink hover:bg-surface-2"}`}
            >
              <item.icon className={`size-[18px] shrink-0 ${on ? "text-gold" : "text-muted"}`} />
              <span className="flex-1">{item.label}</span>
              {item.soon && (
                <span className={`chip ${on ? "bg-white/10 text-gold" : "bg-surface-2 text-muted"}`} title={soonLabel}>
                  {item.soon}
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function AppChrome({
  t,
  locale,
  theme,
  user,
  workspaces,
  children,
}: {
  t: ShellT;
  locale: "ar" | "en";
  theme: "system" | "light" | "dark";
  user: { name: string; email: string };
  workspaces: ShellWorkspace[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const active = resolveActive(pathname, params.get("scope"), workspaces);
  const items = navFor(active, t);
  // The drawer belongs to the page it was opened on, so navigating closes it.
  const [drawerPath, setDrawerPath] = useState<string | null>(null);
  const drawer = drawerPath === pathname;
  const setDrawer = (open: boolean) => setDrawerPath(open ? pathname : null);

  const bottom = items.filter((i) => !i.href.endsWith("/categories") && !i.href.endsWith("/settings")).slice(0, 4);

  return (
    <div className="min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2">
        {t.a11y.skipToContent}
      </a>
      <header className="sticky top-0 z-30 border-b border-border bg-bg/90 backdrop-blur supports-[backdrop-filter]:bg-bg/75">
        <div className="mx-auto flex h-16 max-w-[1400px] items-center gap-3 px-4 sm:px-6">
          <button type="button" className="btn-ghost -ms-2 min-h-10 px-2 lg:hidden" aria-label={t.nav.menu} aria-expanded={drawer} onClick={() => setDrawer(true)} data-testid="open-drawer">
            <Menu className="size-5" aria-hidden />
          </button>
          <Link href="/app" className="hidden shrink-0 sm:block" aria-label={t.common.appName}>
            <Logo locale={locale} size={34} />
          </Link>
          <div className="hidden h-8 w-px bg-border sm:block" />
          <WorkspaceSwitcher t={t} workspaces={workspaces} active={active} />
          <div className="flex-1" />
          <ModeTabs t={t} workspaces={workspaces} active={active} className="hidden md:flex md:w-[22rem]" />
          <div className="flex items-center gap-0.5">
            <span className="hidden sm:inline-flex">
              <LanguageToggle locale={locale} label={t.a11y.switchLanguage} short={t.a11y.languageShort} />
            </span>
            <span className="hidden sm:inline-flex">
              <ThemeToggle initial={theme} label={t.a11y.toggleTheme} names={t.themes} />
            </span>
            <UserMenu name={user.name} email={user.email} labels={{ menu: t.a11y.userMenu, profile: t.nav.profile, settings: t.nav.settings, signOut: t.signOut }} />
          </div>
        </div>
        <div className="px-4 pb-3 md:hidden">
          <ModeTabs t={t} workspaces={workspaces} active={active} />
        </div>
      </header>

      <div className="mx-auto flex max-w-[1400px]">
        {items.length > 0 && (
          <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] w-64 shrink-0 border-e border-border px-3 py-6 lg:block" aria-label={t.nav.mainNavigation}>
            <NavList items={items} pathname={pathname} soonLabel={t.common.notAvailableYet} />
          </aside>
        )}
        <main id="main" className="min-w-0 flex-1 px-4 pb-28 pt-6 sm:px-6 lg:px-10 lg:pb-12">
          {children}
        </main>
      </div>

      {bottom.length > 0 && (
        <nav aria-label={t.nav.mainNavigation} className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" data-testid="bottom-nav">
          <ul className="mx-auto flex max-w-lg">
            {bottom.map((item) => {
              const on = isActive(pathname, item);
              return (
                <li key={item.href} className="flex-1">
                  <Link href={item.href} aria-current={on ? "page" : undefined} className={`flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium ${on ? "text-ink" : "text-muted"}`}>
                    <item.icon className={`size-5 ${on ? "text-accent-ink" : ""}`} />
                    {item.label}
                  </Link>
                </li>
              );
            })}
            <li className="flex-1">
              <button type="button" onClick={() => setDrawer(true)} className="flex min-h-14 w-full flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted">
                <Menu className="size-5" aria-hidden />
                {t.nav.more}
              </button>
            </li>
          </ul>
        </nav>
      )}

      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label={t.nav.menu}>
          <button type="button" aria-label={t.common.cancel} className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 start-0 flex w-[min(20rem,85vw)] flex-col bg-surface p-4 shadow-card" data-testid="drawer">
            <div className="mb-6 flex items-center justify-between">
              <Logo locale={locale} size={32} />
              <button type="button" className="btn-ghost min-h-10 px-2" aria-label={t.common.cancel} onClick={() => setDrawer(false)}>
                <X className="size-5" aria-hidden />
              </button>
            </div>
            <NavList items={items} pathname={pathname} soonLabel={t.common.notAvailableYet} onNavigate={() => setDrawer(false)} />
            <div className="mt-auto flex items-center gap-1 border-t border-border pt-4">
              <LanguageToggle locale={locale} label={t.a11y.switchLanguage} short={t.a11y.languageShort} />
              <ThemeToggle initial={theme} label={t.a11y.toggleTheme} names={t.themes} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
