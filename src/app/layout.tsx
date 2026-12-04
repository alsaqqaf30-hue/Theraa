import "@fontsource/ibm-plex-sans-arabic/400.css";
import "@fontsource/ibm-plex-sans-arabic/500.css";
import "@fontsource/ibm-plex-sans-arabic/600.css";
import "@fontsource/ibm-plex-sans-arabic/700.css";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import type { CSSProperties } from "react";
import { brand } from "@/config/brand";
import { dirOf } from "@/lib/i18n";
import { getI18n, getTheme } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return {
    title: { default: t.meta.title, template: `%s · ${t.common.appName}` },
    description: t.meta.description,
    applicationName: "THARAA | ثراء",
    robots: { index: false, follow: false },
    appleWebApp: { capable: true, title: "ثراء", statusBarStyle: "default" },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f4ee" },
    { media: "(prefers-color-scheme: dark)", color: "#06130e" },
  ],
};

// Applies the OS theme before first paint when the preference is "system".
const themeScript = `(function(){try{var d=document.documentElement;if(d.dataset.themePref==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches){d.classList.add("dark")}}catch(e){}})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { locale } = await getI18n();
  const theme = await getTheme();
  const style = { "--brand-primary": brand.colors.primary, "--brand-accent": brand.colors.accent } as CSSProperties;
  return (
    <html
      lang={locale}
      dir={dirOf(locale)}
      className={theme === "dark" ? "dark" : undefined}
      data-theme-pref={theme}
      style={style}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
