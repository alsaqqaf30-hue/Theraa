"use client";

import { ArrowLeftRight, Pencil, Undo2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError } from "@/components/forms/AuthForms";
import { ApiClientError, api } from "@/lib/api-client";
import { fmt } from "@/lib/i18n";
import { ItemEditor, type CaptureItem, type CaptureOptionsView, type Ops, type P5 } from "./CaptureUI";

const errText = (t: P5, err: unknown) =>
  err instanceof ApiClientError ? (err.code === "CONFLICT" ? `${t.drafts.conflict} (${err.message})` : `${t.drafts.failed} (${err.message})`) : t.drafts.failed;

/** Transfer between own accounts (M06-F04); cross-currency asks for the amount received. */
export function TransferForm({ t, ops, workspaceId, options, today }: { t: P5; ops: Ops; workspaceId: string; options: CaptureOptionsView; today: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [eventKey, setEventKey] = useState(() => crypto.randomUUID());
  const [v, setV] = useState({ fromAccountId: "", toAccountId: "", amount: "", toAmount: "", fxRate: "", fee: "", feeCategoryId: "", date: today, description: "" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const from = options.accounts.find((a) => a.id === v.fromAccountId);
  const to = options.accounts.find((a) => a.id === v.toAccountId);
  const cross = !!from && !!to && from.currency !== to.currency;
  const foreign = (from && from.currency !== options.baseCurrency) || (to && to.currency !== options.baseCurrency);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  if (!open) {
    return (
      <button type="button" className="btn-secondary" onClick={() => { setOpen(true); setDone(false); }} data-testid="transfer-open">
        <ArrowLeftRight className="size-4" aria-hidden /> {ops.transfer.open}
      </button>
    );
  }
  return (
    <form
      className="card space-y-3 p-4"
      data-testid="transfer-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError(null);
        try {
          await api(`/workspaces/${workspaceId}/transactions/transfer`, {
            method: "POST",
            body: {
              fromAccountId: v.fromAccountId,
              toAccountId: v.toAccountId,
              amount: v.amount,
              toAmount: cross ? v.toAmount : null,
              fxRate: foreign ? v.fxRate : null,
              fee: v.fee || null,
              feeCategoryId: v.fee ? v.feeCategoryId || null : null,
              date: v.date,
              description: v.description || null,
              eventKey,
            },
          });
          setDone(true);
          setOpen(false);
          setEventKey(crypto.randomUUID());
          setV({ ...v, amount: "", toAmount: "", fee: "", description: "" });
          router.refresh();
        } catch (err) {
          setError(errText(t, err));
        } finally {
          setPending(false);
        }
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">{ops.transfer.title}</h3>
          <p className="text-xs text-muted">{ops.transfer.hint}</p>
        </div>
        <button type="button" className="btn-ghost min-h-9 px-2" onClick={() => setOpen(false)} aria-label="close">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <FormError message={error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="field-label" htmlFor="tr-from">{ops.transfer.from}</label>
          <select id="tr-from" required className="field-input appearance-auto" value={v.fromAccountId} onChange={(e) => set({ fromAccountId: e.target.value })} data-testid="transfer-from">
            <option value="">{t.fields.choose}</option>
            {options.accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="tr-to">{ops.transfer.to}</label>
          <select id="tr-to" required className="field-input appearance-auto" value={v.toAccountId} onChange={(e) => set({ toAccountId: e.target.value })} data-testid="transfer-to">
            <option value="">{t.fields.choose}</option>
            {options.accounts.filter((a) => a.id !== v.fromAccountId).map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="tr-amount">{ops.transfer.amount}{from ? ` (${from.currency})` : ""}</label>
          <input id="tr-amount" required className="field-input tabular text-start" dir="ltr" inputMode="decimal" value={v.amount} onChange={(e) => set({ amount: e.target.value })} data-testid="transfer-amount" />
        </div>
        <div>
          <label className="field-label" htmlFor="tr-date">{t.fields.date}</label>
          <input id="tr-date" type="date" required className="field-input text-start" dir="ltr" value={v.date} onChange={(e) => set({ date: e.target.value })} />
        </div>
        {cross && (
          <div>
            <label className="field-label" htmlFor="tr-to-amount">{fmt(ops.transfer.toAmount, { currency: to!.currency })}</label>
            <input id="tr-to-amount" required className="field-input tabular text-start" dir="ltr" inputMode="decimal" value={v.toAmount} onChange={(e) => set({ toAmount: e.target.value })} data-testid="transfer-to-amount" />
          </div>
        )}
        {foreign && (
          <div>
            <label className="field-label" htmlFor="tr-fx">{fmt(t.fields.fxRate, { currency: from!.currency !== options.baseCurrency ? from!.currency : to!.currency })}</label>
            <input id="tr-fx" required className="field-input tabular text-start" dir="ltr" inputMode="decimal" value={v.fxRate} onChange={(e) => set({ fxRate: e.target.value })} data-testid="transfer-fx" />
          </div>
        )}
        <div>
          <label className="field-label" htmlFor="tr-fee">{ops.transfer.fee}</label>
          <input id="tr-fee" className="field-input tabular text-start" dir="ltr" inputMode="decimal" value={v.fee} onChange={(e) => set({ fee: e.target.value })} data-testid="transfer-fee" />
        </div>
        {v.fee && (
          <div>
            <label className="field-label" htmlFor="tr-fee-cat">{ops.transfer.feeCategory}</label>
            <select id="tr-fee-cat" required className="field-input appearance-auto" value={v.feeCategoryId} onChange={(e) => set({ feeCategoryId: e.target.value })}>
              <option value="">{t.fields.choose}</option>
              {options.categories.filter((c) => c.kind === "expense").map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          </div>
        )}
        <div className="sm:col-span-2">
          <label className="field-label" htmlFor="tr-desc">{t.fields.description}</label>
          <input id="tr-desc" className="field-input" maxLength={200} value={v.description} onChange={(e) => set({ description: e.target.value })} />
        </div>
      </div>
      <button type="submit" className="btn-primary" disabled={pending} data-testid="transfer-submit">{ops.transfer.submit}</button>
      {done && <p className="text-sm text-success" role="status">{ops.transfer.done}</p>}
    </form>
  );
}

interface Detail {
  id: string;
  kind: "expense" | "income";
  version: number;
  date: string;
  description: string | null;
  amount: string;
  currency: string;
  categoryId: string | null;
  splits: { categoryId: string; amount: string }[] | null;
  financialAccountId: string | null;
  fxRate: string | null;
}

/** Edit (reverse + re-post) and refund actions for one posted row. */
export function TxnActions({
  t,
  ops,
  workspaceId,
  options,
  txn,
  canEdit,
  canRefund,
  today,
}: {
  t: P5;
  ops: Ops;
  workspaceId: string;
  options: CaptureOptionsView;
  txn: { id: string; kind: string; refundable: string | null; currency: string };
  canEdit: boolean;
  canRefund: boolean;
  today: string;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"none" | "edit" | "refund">("none");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [item, setItem] = useState<CaptureItem | null>(null);
  const [reason, setReason] = useState("");
  const [refund, setRefund] = useState({ amount: "", date: today, eventKey: "" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openEdit = async () => {
    setMode("edit");
    setError(null);
    try {
      const d = await api<Detail>(`/workspaces/${workspaceId}/transactions/${txn.id}`);
      setDetail(d);
      setItem({ kind: d.kind, amount: d.amount, currency: d.currency, date: d.date, categoryId: d.categoryId, financialAccountId: d.financialAccountId, description: d.description, fxRate: d.fxRate, splits: d.splits });
    } catch (err) {
      setError(errText(t, err));
    }
  };
  const run = async (fn: () => Promise<unknown>) => {
    setPending(true);
    setError(null);
    try {
      await fn();
      setMode("none");
      router.refresh();
    } catch (err) {
      setError(errText(t, err));
    } finally {
      setPending(false);
    }
  };

  if (mode === "none") {
    return (
      <span className="flex gap-1">
        {canEdit && (txn.kind === "expense" || txn.kind === "income") && (
          <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={openEdit} data-testid="txn-edit">
            <Pencil className="size-3.5" aria-hidden /> {ops.edit.open}
          </button>
        )}
        {canRefund && txn.kind === "expense" && txn.refundable && (
          <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => { setMode("refund"); setRefund({ amount: "", date: today, eventKey: crypto.randomUUID() }); }} data-testid="txn-refund">
            <Undo2 className="size-3.5" aria-hidden /> {ops.refund.open}
          </button>
        )}
      </span>
    );
  }

  return (
    <div className="mt-2 w-full space-y-3 rounded-xl border border-border p-3" data-testid={mode === "edit" ? "txn-edit-form" : "txn-refund-form"}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-semibold">{mode === "edit" ? ops.edit.title : ops.refund.open}</p>
        <button type="button" className="btn-ghost min-h-9 px-2" onClick={() => setMode("none")} aria-label="close">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <FormError message={error} />
      {mode === "edit" &&
        (item && detail ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const splits = item.splits && item.splits.length > 1 ? item.splits : null;
              void run(() =>
                api(`/workspaces/${workspaceId}/transactions/${txn.id}`, {
                  method: "PATCH",
                  body: {
                    version: detail.version,
                    amount: item.amount ?? "",
                    date: item.date ?? "",
                    categoryId: splits ? null : item.categoryId,
                    splits,
                    financialAccountId: item.financialAccountId ?? "",
                    description: item.description || null,
                    fxRate: item.currency !== options.baseCurrency ? item.fxRate || null : null,
                    reason,
                  },
                }),
              );
            }}
          >
            <p className="text-xs text-muted">{ops.edit.hint}</p>
            <ItemEditor t={t} ops={ops} item={item} options={options} idPrefix={`e-${txn.id}`} onChange={setItem} lockKindCurrency />
            <div>
              <label className="field-label" htmlFor={`e-${txn.id}-reason`}>{ops.edit.reason}</label>
              <input id={`e-${txn.id}-reason`} className="field-input" required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="edit-reason" />
            </div>
            <button type="submit" className="btn-primary" disabled={pending} data-testid="edit-save">{ops.edit.save}</button>
          </form>
        ) : (
          !error && <p className="text-sm text-muted">{ops.edit.loading}</p>
        ))}
      {mode === "refund" && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => api(`/workspaces/${workspaceId}/transactions/${txn.id}/refund`, { method: "POST", body: { amount: refund.amount, date: refund.date, eventKey: refund.eventKey } }));
          }}
        >
          <div>
            <label className="field-label" htmlFor={`r-${txn.id}-amount`}>{ops.refund.amount} ({txn.currency})</label>
            <input id={`r-${txn.id}-amount`} required className="field-input tabular w-32 text-start" dir="ltr" inputMode="decimal" value={refund.amount} onChange={(e) => setRefund({ ...refund, amount: e.target.value })} data-testid="refund-amount" />
          </div>
          <div>
            <label className="field-label" htmlFor={`r-${txn.id}-date`}>{t.fields.date}</label>
            <input id={`r-${txn.id}-date`} type="date" required className="field-input text-start" dir="ltr" value={refund.date} onChange={(e) => setRefund({ ...refund, date: e.target.value })} />
          </div>
          <button type="submit" className="btn-primary" disabled={pending} data-testid="refund-submit">{ops.refund.submit}</button>
          {txn.refundable && <p className="w-full text-xs text-muted">{fmt(ops.refund.max, { amount: txn.refundable })}</p>}
        </form>
      )}
    </div>
  );
}
