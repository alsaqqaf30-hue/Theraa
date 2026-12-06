"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormError } from "@/components/forms/AuthForms";
import { ApiClientError, api } from "@/lib/api-client";
import type { CaptureOptionsView, Ops, P5 } from "./CaptureUI";

const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

export function CommitmentForm({ t, ops, workspaceId, options, today }: { t: P5; ops: Ops; workspaceId: string; options: CaptureOptionsView; today: string }) {
  const router = useRouter();
  const c = ops.commitments;
  const blank = { kind: "expense" as "expense" | "income", name: "", amount: "", currency: options.baseCurrency, categoryId: "", financialAccountId: "", frequency: "monthly" as "once" | "weekly" | "monthly" | "yearly", interval: "1", startDate: today, endDate: "", monthEndRule: "last_day" as "last_day" | "skip", trialEndsOn: "", cancelBy: "" };
  const [v, setV] = useState(blank);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  return (
    <form
      className="card space-y-3 p-4"
      data-testid="commitment-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError(null);
        try {
          await api(`/workspaces/${workspaceId}/commitments`, {
            method: "POST",
            body: {
              kind: v.kind,
              name: v.name,
              amount: v.amount,
              currency: v.currency,
              categoryId: v.categoryId || null,
              financialAccountId: v.financialAccountId || null,
              frequency: v.frequency,
              interval: Number(v.interval) || 1,
              startDate: v.startDate,
              endDate: v.endDate || null,
              monthEndRule: v.monthEndRule,
              trialEndsOn: v.kind === "expense" ? v.trialEndsOn || null : null,
              cancelBy: v.kind === "expense" ? v.cancelBy || null : null,
            },
          });
          setV(blank);
          router.refresh();
        } catch (err) {
          setError(errText(t, err));
        } finally {
          setPending(false);
        }
      }}
    >
      <h2 className="font-semibold">{c.add}</h2>
      <FormError message={error} />
      <div className="grid gap-3 sm:grid-cols-4">
        <div>
          <label className="field-label" htmlFor="c-kind">{t.fields.kind}</label>
          <select id="c-kind" className="field-input appearance-auto" value={v.kind} onChange={(e) => set({ kind: e.target.value as "expense" | "income", categoryId: "" })}>
            <option value="expense">{t.kinds.expense}</option>
            <option value="income">{t.kinds.income}</option>
          </select>
        </div>
        <div className="sm:col-span-3">
          <label className="field-label" htmlFor="c-name">{c.name}</label>
          <input id="c-name" required maxLength={120} className="field-input" value={v.name} onChange={(e) => set({ name: e.target.value })} data-testid="commitment-name" />
        </div>
        <div>
          <label className="field-label" htmlFor="c-amount">{t.fields.amount}</label>
          <input id="c-amount" required className="field-input tabular text-start" dir="ltr" inputMode="decimal" value={v.amount} onChange={(e) => set({ amount: e.target.value })} data-testid="commitment-amount" />
        </div>
        <div>
          <label className="field-label" htmlFor="c-cur">{t.fields.currency}</label>
          <select id="c-cur" className="field-input appearance-auto" value={v.currency} onChange={(e) => set({ currency: e.target.value })}>
            {options.currencies.map((x) => (
              <option key={x} value={x}>{x}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="c-freq">{c.frequency}</label>
          <select id="c-freq" className="field-input appearance-auto" value={v.frequency} onChange={(e) => set({ frequency: e.target.value as typeof v.frequency })} data-testid="commitment-frequency">
            {(["once", "weekly", "monthly", "yearly"] as const).map((f) => (
              <option key={f} value={f}>{c.frequencies[f]}</option>
            ))}
          </select>
        </div>
        {v.frequency !== "once" && (
          <div>
            <label className="field-label" htmlFor="c-int">{c.interval}</label>
            <input id="c-int" type="number" min={1} max={24} className="field-input tabular text-start" dir="ltr" value={v.interval} onChange={(e) => set({ interval: e.target.value })} />
          </div>
        )}
        <div>
          <label className="field-label" htmlFor="c-start">{c.start}</label>
          <input id="c-start" type="date" required className="field-input text-start" dir="ltr" value={v.startDate} onChange={(e) => set({ startDate: e.target.value })} data-testid="commitment-start" />
        </div>
        {v.frequency !== "once" && (
          <div>
            <label className="field-label" htmlFor="c-end">{c.end}</label>
            <input id="c-end" type="date" className="field-input text-start" dir="ltr" value={v.endDate} onChange={(e) => set({ endDate: e.target.value })} />
          </div>
        )}
        {v.kind === "expense" && v.frequency !== "once" && (
          <>
            <div>
              <label className="field-label" htmlFor="c-trial">{t.deadlines.trial}</label>
              <input id="c-trial" type="date" className="field-input text-start" dir="ltr" value={v.trialEndsOn} onChange={(e) => set({ trialEndsOn: e.target.value })} data-testid="commitment-trial" />
            </div>
            <div>
              <label className="field-label" htmlFor="c-cancelby">{t.deadlines.cancelBy}</label>
              <input id="c-cancelby" type="date" className="field-input text-start" dir="ltr" value={v.cancelBy} onChange={(e) => set({ cancelBy: e.target.value })} data-testid="commitment-cancel-by" />
            </div>
          </>
        )}
        {(v.frequency === "monthly" || v.frequency === "yearly") && (
          <div className="sm:col-span-2">
            <label className="field-label" htmlFor="c-me">{c.monthEnd}</label>
            <select id="c-me" className="field-input appearance-auto" value={v.monthEndRule} onChange={(e) => set({ monthEndRule: e.target.value as "last_day" | "skip" })}>
              <option value="last_day">{c.monthEndRules.last_day}</option>
              <option value="skip">{c.monthEndRules.skip}</option>
            </select>
          </div>
        )}
        <div>
          <label className="field-label" htmlFor="c-cat">{t.fields.category}</label>
          <select id="c-cat" className="field-input appearance-auto" value={v.categoryId} onChange={(e) => set({ categoryId: e.target.value })} data-testid="commitment-category">
            <option value="">{t.fields.choose}</option>
            {options.categories.filter((x) => x.kind === v.kind).map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor="c-acc">{t.fields.account}</label>
          <select id="c-acc" className="field-input appearance-auto" value={v.financialAccountId} onChange={(e) => set({ financialAccountId: e.target.value })} data-testid="commitment-account">
            <option value="">{t.fields.choose}</option>
            {options.accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
        </div>
      </div>
      <button type="submit" className="btn-primary" disabled={pending} data-testid="commitment-save">{c.save}</button>
    </form>
  );
}

export function OccurrenceActions({
  t,
  ops,
  workspaceId,
  commitmentId,
  dueDate,
  state,
  canPrepare,
  canManage,
  candidates,
}: {
  t: P5;
  ops: Ops;
  workspaceId: string;
  commitmentId: string;
  dueDate: string;
  state: string;
  canPrepare: boolean;
  canManage: boolean;
  candidates: { id: string; label: string }[];
}) {
  const router = useRouter();
  const c = ops.commitments;
  const [pending, setPending] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [matching, setMatching] = useState(false);
  const [txn, setTxn] = useState("");
  const [moving, setMoving] = useState(false);
  const [newDate, setNewDate] = useState(dueDate);
  const act = async (body: Record<string, unknown>, note?: string) => {
    setPending(true);
    setError(null);
    try {
      await api(`/workspaces/${workspaceId}/commitments/${commitmentId}/occurrences`, { method: "POST", body: { dueDate, ...body } });
      setMsg(note ?? null);
      setMatching(false);
      router.refresh();
    } catch (err) {
      setError(errText(t, err));
    } finally {
      setPending(false);
    }
  };
  if (state === "paid" || state === "skipped") return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {canPrepare && state !== "drafted" && (
        <button type="button" className="btn-primary min-h-9 px-3 text-xs" disabled={pending} onClick={() => act({ action: "prepare" }, c.prepared)} data-testid="occ-prepare">
          {c.prepare}
        </button>
      )}
      {canManage && (
        <button type="button" className="btn-ghost min-h-9 px-2 text-xs" disabled={pending} onClick={() => act({ action: "skip" })} data-testid="occ-skip">
          {c.skip}
        </button>
      )}
      {canManage && !moving && (
        <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setMoving(true)} data-testid="occ-move">
          {t.deadlines.move}
        </button>
      )}
      {moving && (
        <form
          className="flex flex-wrap items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            setMoving(false);
            void act({ action: "reschedule", newDate });
          }}
        >
          <input type="date" aria-label={t.deadlines.moveTo} required className="field-input min-h-9 py-1 text-xs" dir="ltr" value={newDate} onChange={(e) => setNewDate(e.target.value)} data-testid="occ-move-date" />
          <button type="submit" className="btn-secondary min-h-9 px-2 text-xs" disabled={pending} data-testid="occ-move-confirm">✓</button>
        </form>
      )}
      {canManage && candidates.length > 0 && !matching && (
        <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setMatching(true)} data-testid="occ-match">
          {c.match}
        </button>
      )}
      {matching && (
        <form
          className="flex flex-wrap items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void act({ action: "match", transactionId: txn });
          }}
        >
          <select aria-label={c.matchPick} required className="field-input min-h-9 max-w-60 appearance-auto py-1 text-xs" value={txn} onChange={(e) => setTxn(e.target.value)} data-testid="occ-match-pick">
            <option value="">{c.matchPick}</option>
            {candidates.map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
          <button type="submit" className="btn-secondary min-h-9 px-2 text-xs" disabled={pending} data-testid="occ-match-confirm">✓</button>
        </form>
      )}
      {msg && <span className="text-xs text-success" role="status">{msg}</span>}
      {error && <span className="text-xs text-danger">{error}</span>}
    </div>
  );
}

export function CommitmentStatusButtons({ t, ops, workspaceId, id, status }: { t: P5; ops: Ops; workspaceId: string; id: string; status: "active" | "paused" | "cancelled" }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const c = ops.commitments;
  if (status === "cancelled") return null;
  const setStatus = async (s: string) => {
    try {
      await api(`/workspaces/${workspaceId}/commitments/${id}`, { method: "PATCH", body: { status: s } });
      router.refresh();
    } catch (err) {
      setError(errText(t, err));
    }
  };
  return (
    <span className="flex flex-wrap gap-1">
      {status === "active" ? (
        <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setStatus("paused")} data-testid="commitment-pause">{c.pause}</button>
      ) : (
        <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setStatus("active")} data-testid="commitment-resume">{c.resume}</button>
      )}
      <button type="button" className="btn-ghost min-h-9 px-2 text-xs text-danger" onClick={() => setStatus("cancelled")} data-testid="commitment-cancel">{c.cancel}</button>
      {error && <span className="text-xs text-danger">{error}</span>}
    </span>
  );
}

/** M14-F05: trial end / cancel-by dates on an existing commitment. */
export function CommitmentDeadlines({ t, workspaceId, id, trialEndsOn, cancelBy, canManage }: { t: P5; workspaceId: string; id: string; trialEndsOn: string | null; cancelBy: string | null; canManage: boolean }) {
  const router = useRouter();
  const d = t.deadlines;
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ trialEndsOn: trialEndsOn ?? "", cancelBy: cancelBy ?? "" });
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex w-full flex-wrap items-center gap-1.5 text-xs">
      {trialEndsOn && <span className="chip bg-accent-soft text-accent-ink" data-testid="trial-chip">{d.trialChip.replace("{date}", trialEndsOn)}</span>}
      {cancelBy && <span className="chip bg-danger-soft text-danger" data-testid="cancel-by-chip">{d.cancelByChip.replace("{date}", cancelBy)}</span>}
      {canManage && !open && (
        <button type="button" className="font-semibold text-accent-ink underline" onClick={() => setOpen(true)} data-testid="deadlines-edit">{d.edit}</button>
      )}
      {open && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              await api(`/workspaces/${workspaceId}/commitments/${id}`, { method: "PUT", body: { trialEndsOn: v.trialEndsOn || null, cancelBy: v.cancelBy || null } });
              setOpen(false);
              router.refresh();
            } catch (err) {
              setError(errText(t, err));
            }
          }}
        >
          <label>
            <span className="field-label">{d.trial}</span>
            <input type="date" className="field-input min-h-9 py-1" dir="ltr" value={v.trialEndsOn} onChange={(e) => setV({ ...v, trialEndsOn: e.target.value })} data-testid="deadline-trial" />
          </label>
          <label>
            <span className="field-label">{d.cancelBy}</span>
            <input type="date" className="field-input min-h-9 py-1" dir="ltr" value={v.cancelBy} onChange={(e) => setV({ ...v, cancelBy: e.target.value })} data-testid="deadline-cancel-by" />
          </label>
          <button type="submit" className="btn-secondary min-h-9 px-2" data-testid="deadlines-save">{d.save}</button>
        </form>
      )}
      {error && <span className="text-danger">{error}</span>}
    </span>
  );
}
