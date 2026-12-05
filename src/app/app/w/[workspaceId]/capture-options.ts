import "server-only";
import type { CaptureOptionsView } from "@/components/capture/CaptureUI";
import { CURRENCY_CODES } from "@/lib/money";
import type { WorkspaceContext } from "@/server/authz/workspace-access";
import { captureOptions } from "@/server/services/capture";

export async function captureOptionsView(ctx: WorkspaceContext, locale: "ar" | "en"): Promise<CaptureOptionsView> {
  const o = await captureOptions(ctx);
  const name = (c: { nameAr: string; nameEn: string }) => (locale === "ar" ? c.nameAr : c.nameEn);
  const parents = o.categories.filter((c) => !c.parentId);
  const categories = parents.flatMap((p) => [
    { id: p.id, kind: p.kind, label: name(p) },
    ...o.categories.filter((c) => c.parentId === p.id).map((c) => ({ id: c.id, kind: c.kind, label: `— ${name(c)}` })),
  ]);
  return {
    categories,
    accounts: o.accounts.map((a) => ({ id: a.id, label: `${a.name} · ${a.currency}`, currency: a.currency })),
    baseCurrency: o.baseCurrency,
    currencies: [o.baseCurrency, ...CURRENCY_CODES.filter((c) => c !== o.baseCurrency)],
  };
}
