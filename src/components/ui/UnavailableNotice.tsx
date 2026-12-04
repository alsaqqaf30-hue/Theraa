import { Construction } from "lucide-react";
import { fmt, type Dictionary } from "@/lib/i18n";

/** Honest placeholder for sections that are not built in checkpoint A. */
export function UnavailableNotice({ t, checkpoint, title }: { t: Dictionary; checkpoint: "B" | "C" | "D"; title?: string }) {
  return (
    <section className="card flex flex-col items-start gap-3 p-6 sm:p-8" data-testid="unavailable-notice" data-checkpoint={checkpoint}>
      <span className="chip bg-accent-soft text-accent-ink">
        <Construction className="size-3.5" aria-hidden />
        {t.common.notAvailableYet} · {t.common.checkpoint} {checkpoint}
      </span>
      <h2 className="text-lg font-semibold">{title ?? t.unavailable.title}</h2>
      <p className="max-w-prose text-sm text-muted">{fmt(t.unavailable.body, { checkpoint })}</p>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">{title}</h1>
        {subtitle && <p className="mt-1.5 max-w-2xl text-sm text-muted">{subtitle}</p>}
      </div>
      {actions}
    </header>
  );
}
