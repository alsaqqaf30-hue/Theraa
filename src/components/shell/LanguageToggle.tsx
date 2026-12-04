"use client";

import { Languages } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { setLocaleAction } from "@/app/actions";

export function LanguageToggle({ locale, label, short }: { locale: "ar" | "en"; label: string; short: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="btn-ghost min-h-10 px-3"
      aria-label={label}
      title={label}
      disabled={pending}
      data-testid="language-toggle"
      onClick={() =>
        start(async () => {
          await setLocaleAction(locale === "ar" ? "en" : "ar");
          router.refresh();
        })
      }
    >
      <Languages className="size-4" aria-hidden />
      <span className="text-xs font-bold">{short}</span>
    </button>
  );
}
