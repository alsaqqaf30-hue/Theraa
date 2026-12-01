"use client";

import { LogOut, Settings, UserRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { useDisclosure } from "./useDisclosure";

export function UserMenu({ name, email, labels }: { name: string; email: string; labels: { menu: string; profile: string; settings: string; signOut: string } }) {
  const { open, setOpen, ref, triggerRef } = useDisclosure();
  const router = useRouter();
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  return (
    <div className="relative" ref={ref}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={labels.menu}
        data-testid="user-menu"
        onClick={() => setOpen((o) => !o)}
        className="flex size-10 items-center justify-center rounded-full bg-brand text-sm font-bold text-gold ring-offset-2 ring-offset-bg hover:ring-2 hover:ring-gold/60"
      >
        {initial}
      </button>
      {open && (
        <div role="menu" className="card absolute end-0 z-40 mt-2 w-64 p-2">
          <div className="border-b border-border px-3 pb-3 pt-2">
            <p className="truncate text-sm font-semibold">{name}</p>
            <p className="truncate text-xs text-muted" dir="ltr">{email}</p>
          </div>
          <Link role="menuitem" href="/app/profile" onClick={() => setOpen(false)} className="mt-1 flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm hover:bg-surface-2">
            <UserRound className="size-4 text-muted" aria-hidden /> {labels.profile}
          </Link>
          <Link role="menuitem" href="/app/settings" onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm hover:bg-surface-2">
            <Settings className="size-4 text-muted" aria-hidden /> {labels.settings}
          </Link>
          <button
            role="menuitem"
            type="button"
            data-testid="sign-out"
            onClick={async () => {
              await authClient.signOut();
              router.replace("/login");
              router.refresh();
            }}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-danger hover:bg-danger-soft"
          >
            <LogOut className="size-4" aria-hidden /> {labels.signOut}
          </button>
        </div>
      )}
    </div>
  );
}
