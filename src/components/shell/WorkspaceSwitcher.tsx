"use client";

import { Briefcase, Check, ChevronDown, Home, Layers, Plus, User } from "lucide-react";
import Link from "next/link";
import type { ActiveScope, ShellT, ShellWorkspace } from "./types";
import { useDisclosure } from "./useDisclosure";

function Item({ href, active, icon, label, sub, onClick, testId }: { href: string; active?: boolean; icon: React.ReactNode; label: string; sub?: string; onClick: () => void; testId?: string }) {
  return (
    <Link
      href={href}
      onClick={onClick}
      role="menuitem"
      data-testid={testId}
      aria-current={active ? "true" : undefined}
      className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm hover:bg-surface-2 ${active ? "bg-surface-2 font-semibold" : ""}`}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {sub && <span className="block truncate text-xs text-muted">{sub}</span>}
      </span>
      {active && <Check className="size-4 text-accent-ink" aria-hidden />}
    </Link>
  );
}

export function WorkspaceSwitcher({ t, workspaces, active }: { t: ShellT; workspaces: ShellWorkspace[]; active: ActiveScope }) {
  const { open, setOpen, ref, triggerRef } = useDisclosure();
  const personal = workspaces.find((w) => w.kind === "personal");
  const businesses = workspaces.filter((w) => w.kind === "business");
  const households = workspaces.filter((w) => w.kind === "household");
  const close = () => setOpen(false);

  const label =
    active.type === "workspace"
      ? active.workspace.displayName
      : active.type === "combined"
        ? active.scope === "businesses"
          ? t.switcher.allBusinesses
          : t.switcher.allWorkspaces
        : t.switcher.label;
  const kindLabel =
    active.type === "workspace"
      ? active.workspace.kind === "personal"
        ? t.workspace.personalBadge
        : active.workspace.kind === "household"
          ? t.workspace.householdBadge
          : t.workspace.businessBadge
      : active.type === "combined"
        ? t.modes.combined
        : "";

  return (
    <div className="relative min-w-0" ref={ref}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t.switcher.label}: ${label}`}
        data-testid="workspace-switcher"
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-11 max-w-[15rem] items-center gap-2 rounded-xl border border-border bg-surface px-3 py-1.5 text-start hover:border-border-strong sm:max-w-xs"
      >
        <span className="min-w-0">
          {kindLabel && <span className="block text-[11px] font-medium leading-4 text-muted">{kindLabel}</span>}
          <span className="block truncate text-sm font-semibold leading-5">{label}</span>
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />
      </button>
      {open && (
        <div role="menu" className="card absolute start-0 z-40 mt-2 w-[min(20rem,calc(100vw-2rem))] p-2" data-testid="workspace-menu">
          <p className="px-3 pb-1 pt-2 text-xs font-semibold text-muted">{t.switcher.personal}</p>
          {personal ? (
            <Item href={`/app/w/${personal.id}`} onClick={close} active={active.type === "workspace" && active.workspace.id === personal.id} icon={<User className="size-4" />} label={personal.displayName} sub={personal.baseCurrency} testId="switch-personal" />
          ) : (
            <Item href="/app/onboarding" onClick={close} icon={<Plus className="size-4" />} label={t.switcher.createPersonal} />
          )}
          <p className="px-3 pb-1 pt-3 text-xs font-semibold text-muted">{t.switcher.businesses}</p>
          {businesses.length === 0 && <p className="px-3 py-2 text-sm text-muted">{t.switcher.noBusinesses}</p>}
          {businesses.map((b) => (
            <Item key={b.id} href={`/app/w/${b.id}`} onClick={close} active={active.type === "workspace" && active.workspace.id === b.id} icon={<Briefcase className="size-4" />} label={b.displayName} sub={b.baseCurrency} testId="switch-business" />
          ))}
          <Item href="/app/businesses/new" onClick={close} icon={<Plus className="size-4" />} label={t.switcher.addBusiness} testId="switch-add-business" />
          <p className="px-3 pb-1 pt-3 text-xs font-semibold text-muted">{t.switcher.households}</p>
          {households.map((h) => (
            <Item key={h.id} href={`/app/w/${h.id}`} onClick={close} active={active.type === "workspace" && active.workspace.id === h.id} icon={<Home className="size-4" />} label={h.displayName} sub={h.baseCurrency} testId="switch-household" />
          ))}
          <Item href="/app/households/new" onClick={close} icon={<Plus className="size-4" />} label={t.switcher.addHousehold} testId="switch-add-household" />
          <div className="my-2 border-t border-border" />
          <p className="px-3 pb-1 pt-1 text-xs font-semibold text-muted">{t.switcher.combinedViews}</p>
          <Item href="/app/combined?scope=all" onClick={close} active={active.type === "combined" && active.scope === "all"} icon={<Layers className="size-4" />} label={t.switcher.allWorkspaces} testId="switch-combined" />
          <Item href="/app/combined?scope=businesses" onClick={close} active={active.type === "combined" && active.scope === "businesses"} icon={<Layers className="size-4" />} label={t.switcher.allBusinesses} testId="switch-all-businesses" />
        </div>
      )}
    </div>
  );
}
