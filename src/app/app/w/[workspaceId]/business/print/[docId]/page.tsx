import { notFound } from "next/navigation";
import { getI18n } from "@/lib/i18n/server";
import { getDoc } from "@/server/services/business";
import { getPageWorkspace } from "../../../access";

/** M20-F03 (partial): a printable HTML invoice. Use the browser's Print / Save as PDF; no server PDF and nothing is emailed. */
export default async function InvoicePrint({ params }: { params: Promise<{ workspaceId: string; docId: string }> }) {
  const p = await params;
  const { ctx } = await getPageWorkspace(p.workspaceId);
  if (!ctx.permissions.has("transactions:read")) notFound();
  const { t } = await getI18n();
  const B = t.p5.business;
  const d = await getDoc(ctx, p.docId).catch(() => null);
  if (!d || d.kind !== "invoice") notFound();
  return (
    <article className="mx-auto max-w-2xl space-y-4 bg-white p-8 text-black print:p-0" data-testid="biz-print-page">
      <header className="flex justify-between">
        <h1 className="text-2xl font-bold">{B.invoices}</h1>
        <div className="text-sm">
          <p>{B.number}: <b>{d.number}</b></p>
          <p>{B.issueDate}: {d.issueDate}</p>
          <p>{B.dueDate}: {d.dueDate}</p>
        </div>
      </header>
      <p>{B.client}: <b>{d.partyName}</b></p>
      <table className="w-full border-collapse text-sm">
        <thead><tr className="border-b"><th className="text-start">{B.description}</th><th>{B.quantity}</th><th className="text-end">{B.unitPrice}</th><th className="text-end">{B.taxRate}</th><th className="text-end">{B.total}</th></tr></thead>
        <tbody>
          {d.lines.map((l, i) => (
            <tr key={i} className="border-b"><td>{l.description}</td><td className="text-center">{l.quantity}</td><td className="text-end">{l.unitPrice}</td><td className="text-end">{l.taxRate}</td><td className="text-end">{l.net}</td></tr>
          ))}
        </tbody>
      </table>
      <div className="ms-auto w-64 space-y-1 text-sm">
        <p className="flex justify-between"><span>{B.total} (-)</span><span>{d.subtotal}</span></p>
        <p className="flex justify-between"><span>{B.taxRate}</span><span>{d.tax}</span></p>
        <p className="flex justify-between font-bold"><span>{B.total}</span><span data-testid="biz-print-total">{d.total} {d.currency}</span></p>
        <p className="flex justify-between"><span>{B.outstanding}</span><span>{d.outstanding} {d.currency}</span></p>
      </div>
    </article>
  );
}
