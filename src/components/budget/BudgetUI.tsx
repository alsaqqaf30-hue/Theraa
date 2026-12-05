"use client";

import { Pencil, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError } from "@/components/forms/AuthForms";
import { SelectField } from "@/components/forms/fields";
import { fmt, type Dictionary } from "@/lib/i18n";
import { ApiClientError, api } from "@/lib/api-client";

type T = Dictionary["budgets"];
type Option = { value: string; label: string };

export interface BudgetCardData {
  id: string;
  categoryId: string;
  categoryName: string;
  month: string;
  version: number;
  state: "within" | "exact" | "over";
  percentUsed: number;
  amountInput: string;
  budget: string;
  spent: string;
  remaining: string;
  overBy: string;
}

function errorText(t: T, err: unknown): string {
  if (err instanceof ApiClientError) {
    if (err.code === "CONFLICT") return err.message.includes("already exists") ? t.duplicate : t.conflict;
    if (err.code === "VALIDATION_FAILED") return t.invalidAmount;
  }
  return t.saveFailed;
}

function BudgetFields({ t, categoryOptions, month, categoryId, amount, amountHint, idPrefix }: {
  t: T; categoryOptions: Option[]; month: string; categoryId?: string; amount?: string; amountHint?: string; idPrefix: string;
}) {
  return (
    <div className="space-y-4">
      <SelectField id={`${idPrefix}-category`} name="categoryId" label={t.category} options={categoryOptions} defaultValue={categoryId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${idPrefix}-month`} className="field-label">{t.month}</label>
          <input id={`${idPrefix}-month`} name="month" type="month" defaultValue={month} required dir="ltr" className="field-input text-start" />
        </div>
        <div>
          <label htmlFor={`${idPrefix}-amount`} className="field-label">{t.amount}</label>
          <input
            id={`${idPrefix}-amount`}
            name="amount"
            defaultValue={amount}
            required
            inputMode="decimal"
            autoComplete="off"
            dir="ltr"
            className="field-input tabular text-start"
            aria-describedby={amountHint ? `${idPrefix}-amount-hint` : undefined}
          />
          {amountHint && <p id={`${idPrefix}-amount-hint`} className="field-hint">{amountHint}</p>}
        </div>
      </div>
    </div>
  );
}

const read = (f: FormData) => ({
  categoryId: String(f.get("categoryId") ?? ""),
  month: String(f.get("month") ?? ""),
  amount: String(f.get("amount") ?? "").trim(),
});

export function NewBudgetPanel({ t, workspaceId, month, categoryOptions, amountHint }: {
  t: T; workspaceId: string; month: string; categoryOptions: Option[]; amountHint: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const body = read(new FormData(e.currentTarget));
    try {
      const created = await api<{ month: string }>(`/workspaces/${workspaceId}/budgets`, { method: "POST", body });
      setOpen(false);
      router.push(`/app/w/${workspaceId}/budgets?month=${created.month}`);
      router.refresh();
    } catch (err) {
      setError(errorText(t, err));
    } finally {
      setPending(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="btn-primary w-full sm:w-auto" onClick={() => setOpen(true)} data-testid="budget-add">
        <Plus className="size-4" aria-hidden /> {t.add}
      </button>
    );
  }
  return (
    <form onSubmit={onSubmit} className="card space-y-4 p-5 sm:p-6" data-testid="budget-create-form">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{t.add}</h2>
        <button type="button" className="btn-ghost min-h-10 px-2" onClick={() => setOpen(false)} aria-label="×"><X className="size-4" aria-hidden /></button>
      </div>
      <FormError message={error} />
      <fieldset disabled={pending}>
        <BudgetFields t={t} categoryOptions={categoryOptions} month={month} amountHint={amountHint} idPrefix="new" />
      </fieldset>
      <button type="submit" className="btn-primary w-full sm:w-auto" disabled={pending}>{t.create}</button>
    </form>
  );
}

export function BudgetCard({ t, data, workspaceId, categoryOptions, canEdit }: {
  t: T; data: BudgetCardData; workspaceId: string; categoryOptions: Option[]; canEdit: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const over = data.state === "over";
  const width = Math.min(data.percentUsed, 100);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const v = read(new FormData(e.currentTarget));
    try {
      const updated = await api<{ month: string }>(`/workspaces/${workspaceId}/budgets/${data.id}`, {
        method: "PATCH",
        body: { version: data.version, ...v },
      });
      setEditing(false);
      if (updated.month !== data.month) router.push(`/app/w/${workspaceId}/budgets?month=${updated.month}`);
      router.refresh();
    } catch (err) {
      setError(errorText(t, err));
    } finally {
      setPending(false);
    }
  }

  return (
    <article className="card space-y-4 p-5" data-testid="budget-card" data-budget-state={data.state} data-category={data.categoryName}>
      <header className="flex items-start justify-between gap-3">
        <h3 className="text-base font-semibold">{data.categoryName}</h3>
        {canEdit && !editing && (
          <button type="button" className="btn-ghost -me-2 min-h-10 px-2 text-sm" onClick={() => setEditing(true)} data-testid="budget-edit">
            <Pencil className="size-4" aria-hidden /> {t.edit}
          </button>
        )}
      </header>

      {editing ? (
        <form onSubmit={onSubmit} className="space-y-4" data-testid="budget-edit-form">
          <FormError message={error} />
          <fieldset disabled={pending}>
            <BudgetFields t={t} categoryOptions={categoryOptions} month={data.month} categoryId={data.categoryId} amount={data.amountInput} idPrefix={`edit-${data.id}`} />
          </fieldset>
          <div className="flex gap-2">
            <button type="submit" className="btn-primary flex-1 sm:flex-none" disabled={pending}>{t.update}</button>
            <button type="button" className="btn-secondary" onClick={() => { setEditing(false); setError(null); }}>×</button>
          </div>
        </form>
      ) : (
        <>
          <dl className="grid grid-cols-1 gap-3 text-sm min-[380px]:grid-cols-3">
            <div>
              <dt className="text-xs text-muted">{t.budget}</dt>
              <dd className="tabular mt-0.5 font-semibold" data-testid="budget-amount">{data.budget}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">{t.spent}</dt>
              <dd className="tabular mt-0.5 font-semibold" data-testid="budget-spent">{data.spent}</dd>
            </div>
            <div>
              <dt className={`text-xs ${over ? "text-danger" : "text-muted"}`}>{over ? t.overBy : t.remaining}</dt>
              <dd className={`tabular mt-0.5 font-semibold ${over ? "text-danger" : "text-success"}`} data-testid={over ? "budget-over" : "budget-remaining"}>
                {over ? data.overBy : data.remaining}
              </dd>
            </div>
          </dl>
          <div>
            <div className="h-2.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={width} aria-label={fmt(t.used, { percent: data.percentUsed })}>
              <div className={`h-full rounded-full ${over ? "bg-danger" : "bg-accent"}`} style={{ width: `${width}%` }} />
            </div>
            <p className={`mt-1.5 text-xs ${over ? "text-danger" : "text-muted"}`}>
              {fmt(t.used, { percent: data.percentUsed })}
              {data.state === "exact" && ` · ${t.exact}`}
            </p>
          </div>
        </>
      )}
    </article>
  );
}
