"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useState, useTransition } from "react";
import { setThemeAction } from "@/app/actions";

type Theme = "system" | "light" | "dark";
const NEXT: Record<Theme, Theme> = { system: "light", light: "dark", dark: "system" };

function apply(theme: Theme) {
  const root = document.documentElement;
  root.dataset.themePref = theme;
  const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  root.classList.toggle("dark", dark);
}

export function ThemeToggle({ initial, label, names }: { initial: Theme; label: string; names: Record<Theme, string> }) {
  const [theme, setTheme] = useState<Theme>(initial);
  const [, start] = useTransition();
  const Icon = theme === "dark" ? Moon : theme === "light" ? Sun : Monitor;
  return (
    <button
      type="button"
      className="btn-ghost min-h-10 px-3"
      aria-label={`${label}: ${names[theme]}`}
      title={`${label}: ${names[theme]}`}
      data-testid="theme-toggle"
      data-theme={theme}
      onClick={() => {
        const next = NEXT[theme];
        setTheme(next);
        apply(next);
        start(async () => {
          await setThemeAction(next);
        });
      }}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
}
