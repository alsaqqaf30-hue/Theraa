import { brand } from "@/config/brand";

/**
 * Provisional THARAA mark: the base stroke and three-dot cluster of the
 * letter ث in gold on a deep-green tile. Original artwork; colours come from brand config.
 */
export function LogoMark({ size = 36, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-hidden="true" className={className}>
      <rect width="48" height="48" rx="12" fill={brand.colors.primary} />
      <path
        d="M10 21v5a7 7 0 0 0 7 7h14a7 7 0 0 0 7-7v-5"
        fill="none"
        stroke={brand.colors.accent}
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="24" cy="10.5" r="2.4" fill={brand.colors.accent} />
      <circle cx="21" cy="16" r="2.4" fill={brand.colors.accent} />
      <circle cx="27" cy="16" r="2.4" fill={brand.colors.accent} />
    </svg>
  );
}

export function Logo({ locale, size = 36, tone = "default" }: { locale: "ar" | "en"; size?: number; tone?: "default" | "inverse" }) {
  const primary = locale === "ar" ? brand.nameAr : brand.nameEn;
  const secondary = locale === "ar" ? brand.nameEn : brand.nameAr;
  return (
    <span className="inline-flex items-center gap-2.5" aria-label={`${brand.nameAr} ${brand.nameEn}`}>
      <LogoMark size={size} />
      <span className="flex flex-col leading-none">
        <span className={`text-lg font-bold tracking-tight ${tone === "inverse" ? "text-[#f7f3ea]" : "text-ink"}`}>{primary}</span>
        <span className={`mt-1 text-[10px] font-semibold tracking-[0.18em] ${tone === "inverse" ? "text-gold" : "text-accent-ink"}`}>
          {secondary}
        </span>
      </span>
    </span>
  );
}
