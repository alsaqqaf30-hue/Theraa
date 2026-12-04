import { CheckCircle2 } from "lucide-react";
import { Logo } from "@/components/brand/Logo";
import { LanguageToggle } from "@/components/shell/LanguageToggle";
import { ThemeToggle } from "@/components/shell/ThemeToggle";
import { getI18n, getTheme } from "@/lib/i18n/server";

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const { locale, t } = await getI18n();
  const theme = await getTheme();
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <aside className="relative hidden overflow-hidden bg-brand p-12 text-[#f7f3ea] lg:flex lg:flex-col lg:justify-between">
        <div aria-hidden className="pointer-events-none absolute -bottom-40 -end-40 size-[520px] rounded-full border border-gold/15" />
        <div aria-hidden className="pointer-events-none absolute -bottom-24 -end-24 size-[360px] rounded-full border border-gold/20" />
        <Logo locale={locale} size={44} tone="inverse" />
        <div className="relative max-w-md">
          <p className="text-sm font-semibold text-gold">{locale === "ar" ? t.brand.sloganAr : t.brand.sloganEn}</p>
          <h2 className="mt-4 text-3xl font-bold leading-snug">{t.brand.pitchTitle}</h2>
          <ul className="mt-8 space-y-4">
            {t.brand.pitchPoints.map((p) => (
              <li key={p} className="flex items-start gap-3 text-[15px] text-[#e5e0d3]">
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-gold" aria-hidden />
                {p}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-[#b9c4bd]">
          {t.common.syntheticOnly} · {t.brand.provisional}
        </p>
      </aside>
      <main className="flex flex-col px-4 py-6 sm:px-8">
        <div className="flex items-center justify-between">
          <span className="lg:invisible">
            <Logo locale={locale} />
          </span>
          <div className="flex items-center gap-1">
            <LanguageToggle locale={locale} label={t.a11y.switchLanguage} short={t.a11y.languageShort} />
            <ThemeToggle initial={theme} label={t.a11y.toggleTheme} names={t.profile.themes} />
          </div>
        </div>
        <div className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center py-10">{children}</div>
        <p className="text-center text-xs text-muted lg:hidden">{t.common.syntheticOnly}</p>
      </main>
    </div>
  );
}
