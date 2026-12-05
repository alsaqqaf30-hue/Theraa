"use client";

import { AlertTriangle, Check, Mic, Pencil, Send, Square, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { FormError } from "@/components/forms/AuthForms";
import { ApiClientError, api } from "@/lib/api-client";
import { fmt, type Dictionary } from "@/lib/i18n";
import { useSpeech, type SpeechError } from "./useSpeech";

export type P5 = Dictionary["p5"];
export type Ops = Dictionary["ops"];
export interface SplitLine {
  categoryId: string;
  amount: string;
}

export interface CaptureItem {
  kind: "expense" | "income";
  amount: string | null;
  currency: string | null;
  date: string | null;
  categoryId: string | null;
  financialAccountId: string | null;
  description: string | null;
  fxRate?: string | null;
  splits?: SplitLine[] | null;
  warnings?: string[];
  missing?: string[];
}

export interface CaptureOptionsView {
  categories: { id: string; kind: "income" | "expense"; label: string }[];
  accounts: { id: string; label: string; currency: string }[];
  baseCurrency: string;
  currencies: string[];
}

function missingOf(i: CaptureItem) {
  const m: string[] = [];
  if (!i.amount) m.push("amount");
  if (!i.currency) m.push("currency");
  if (!i.date) m.push("date");
  if (!i.categoryId && !(i.splits && i.splits.length > 1 && i.splits.every((x) => x.categoryId && x.amount))) m.push("category");
  if (!i.financialAccountId) m.push("account");
  return m;
}

/** Decimal string → thousandths (exact; display hint only, the server re-validates). */
const milli = (s: string | null | undefined) => {
  const m = /^\s*(\d{1,13})(?:[.,](\d{1,3}))?\s*$/.exec(s ?? "");
  return m ? BigInt(m[1]) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0")) : null;
};
const fromMilli = (v: bigint) => {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const frac = (a % 1000n).toString().padStart(3, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${a / 1000n}${frac ? `.${frac}` : ""}`;
};

const cleanSplits = (i: CaptureItem) => (i.splits && i.splits.length > 1 ? i.splits.filter((x) => x.categoryId || x.amount) : null);

const clean = (i: CaptureItem) => ({
  kind: i.kind,
  amount: i.amount || null,
  currency: i.currency || null,
  date: i.date || null,
  categoryId: i.categoryId || null,
  financialAccountId: i.financialAccountId || null,
  description: i.description || null,
  fxRate: i.currency && i.currency !== undefined && i.fxRate ? i.fxRate : null,
  splits: cleanSplits(i),
});

/** Split editor (M06-F05): lines must add up to the total; the server checks it again. */
function SplitEditor({ ops, item, cats, set, idPrefix }: { ops: Ops; item: CaptureItem; cats: CaptureOptionsView["categories"]; set: (p: Partial<CaptureItem>) => void; idPrefix: string }) {
  const lines = item.splits ?? [];
  const on = lines.length > 1;
  const total = milli(item.amount);
  const used = lines.reduce((a, l) => a + (milli(l.amount) ?? 0n), 0n);
  const update = (i: number, patch: Partial<SplitLine>) => set({ splits: lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  return (
    <div className="space-y-2" data-testid="split-editor">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) =>
            set(
              e.target.checked
                ? { splits: [{ categoryId: item.categoryId ?? "", amount: item.amount ?? "" }, { categoryId: "", amount: "" }] }
                : { splits: null, categoryId: lines[0]?.categoryId || item.categoryId },
            )
          }
          data-testid="split-toggle"
        />
        {ops.split.toggle}
      </label>
      {on && (
        <>
          {lines.map((l, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2" data-testid="split-line">
              <div className="min-w-40 flex-1">
                <label className="field-label" htmlFor={`${idPrefix}-sc-${i}`}>{fmt(ops.split.line, { n: String(i + 1) })}</label>
                <select id={`${idPrefix}-sc-${i}`} className="field-input appearance-auto" value={l.categoryId} onChange={(e) => update(i, { categoryId: e.target.value })} data-testid="split-category">
                  <option value="">—</option>
                  {cats.map((c) => (
                    <option key={c.id} value={c.id}>{c.label}</option>
                  ))}
                </select>
              </div>
              <input aria-label={`${fmt(ops.split.line, { n: String(i + 1) })} amount`} className="field-input tabular w-28 text-start" dir="ltr" inputMode="decimal" value={l.amount} onChange={(e) => update(i, { amount: e.target.value })} data-testid="split-amount" />
              {lines.length > 2 && (
                <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => set({ splits: lines.filter((_, j) => j !== i) })} aria-label={ops.split.remove}>
                  <X className="size-3.5" aria-hidden />
                </button>
              )}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-3 text-xs">
            {lines.length < 20 && (
              <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => set({ splits: [...lines, { categoryId: "", amount: "" }] })} data-testid="split-add">
                + {ops.split.add}
              </button>
            )}
            {total !== null && (
              <span className={total - used === 0n ? "text-success" : "text-danger"} data-testid="split-remaining">
                {fmt(ops.split.remaining, { amount: fromMilli(total - used) })}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function speechMessage(t: P5, e: SpeechError) {
  return { denied: t.capture.micDenied, network: t.capture.micNetwork, unsupported: t.capture.micUnsupported, no_speech: t.capture.micNoSpeech, error: t.capture.micError }[e];
}

/** One editable item. Every field the parser filled can be changed; missing ones are flagged. */
export function ItemEditor({ t, ops, item, options, onChange, idPrefix, lockKindCurrency = false }: { t: P5; ops?: Ops; item: CaptureItem; options: CaptureOptionsView; onChange: (i: CaptureItem) => void; idPrefix: string; lockKindCurrency?: boolean }) {
  const splitting = !!item.splits && item.splits.length > 1;
  const set = (patch: Partial<CaptureItem>) => onChange({ ...item, ...patch });
  const cats = options.categories.filter((c) => c.kind === item.kind);
  const missing = missingOf(item);
  const foreign = item.currency && item.currency !== options.baseCurrency;
  const id = (k: string) => `${idPrefix}-${k}`;
  return (
    <div className="space-y-3" data-testid="item-editor" data-missing={missing.join(",")}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <label className="field-label" htmlFor={id("kind")}>{t.fields.kind}</label>
          <select id={id("kind")} className="field-input appearance-auto" disabled={lockKindCurrency} value={item.kind} onChange={(e) => set({ kind: e.target.value as CaptureItem["kind"], categoryId: null })} data-testid="field-kind">
            <option value="expense">{t.kinds.expense}</option>
            <option value="income">{t.kinds.income}</option>
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor={id("amount")}>{t.fields.amount}</label>
          <input id={id("amount")} className="field-input tabular text-start" dir="ltr" inputMode="decimal" value={item.amount ?? ""} onChange={(e) => set({ amount: e.target.value })} data-testid="field-amount" />
        </div>
        <div>
          <label className="field-label" htmlFor={id("currency")}>{t.fields.currency}</label>
          <select id={id("currency")} className="field-input appearance-auto" disabled={lockKindCurrency} value={item.currency ?? ""} onChange={(e) => set({ currency: e.target.value || null })} data-testid="field-currency">
            <option value="">{t.fields.choose}</option>
            {options.currencies.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor={id("date")}>{t.fields.date}</label>
          <input id={id("date")} type="date" className="field-input text-start" dir="ltr" value={item.date ?? ""} onChange={(e) => set({ date: e.target.value || null })} data-testid="field-date" />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="field-label" htmlFor={id("category")}>{t.fields.category}</label>
          <select id={id("category")} className="field-input appearance-auto" disabled={splitting} value={item.categoryId ?? ""} onChange={(e) => set({ categoryId: e.target.value || null })} data-testid="field-category">
            <option value="">{t.fields.choose}</option>
            {cats.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor={id("account")}>{t.fields.account}</label>
          <select id={id("account")} className="field-input appearance-auto" value={item.financialAccountId ?? ""} onChange={(e) => set({ financialAccountId: e.target.value || null })} data-testid="field-account">
            <option value="">{t.fields.choose}</option>
            {options.accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="field-label" htmlFor={id("desc")}>{t.fields.description}</label>
          <input id={id("desc")} className="field-input" maxLength={200} value={item.description ?? ""} onChange={(e) => set({ description: e.target.value })} data-testid="field-description" />
        </div>
      </div>
      {ops && <SplitEditor ops={ops} item={item} cats={cats} set={set} idPrefix={idPrefix} />}
      {foreign && (
        <div className="max-w-xs">
          <label className="field-label" htmlFor={id("fx")}>{fmt(t.fields.fxRate, { currency: item.currency! })}</label>
          <input id={id("fx")} className="field-input tabular text-start" dir="ltr" inputMode="decimal" value={item.fxRate ?? ""} onChange={(e) => set({ fxRate: e.target.value })} data-testid="field-fx" />
        </div>
      )}
      {(missing.length > 0 || (item.warnings?.length ?? 0) > 0) && (
        <ul className="flex flex-wrap gap-1.5 text-xs">
          {missing.map((m) => (
            <li key={m} className="chip bg-danger-soft text-danger" data-testid="missing-chip">{t.missing[m as keyof P5["missing"]]}</li>
          ))}
          {item.warnings?.filter((w) => w in t.warnings).map((w) => (
            <li key={w} className="chip bg-accent-soft text-accent-ink" data-testid="warning-chip" data-warning={w}>
              <AlertTriangle className="size-3" aria-hidden /> {t.warnings[w as keyof P5["warnings"]]}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Editable preview list + "confirm and save as draft". Nothing is saved before the button. */
export function PreviewList({ t, ops, workspaceId, items, setItems, options, channel, onSaved }: {
  t: P5; ops?: Ops; workspaceId: string; items: CaptureItem[]; setItems: (i: CaptureItem[]) => void; options: CaptureOptionsView; channel: "manual" | "voice" | "chat"; onSaved?: () => void;
}) {
  const router = useRouter();
  const [eventKey] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setPending(true);
    setError(null);
    try {
      await api(`/workspaces/${workspaceId}/drafts`, { method: "POST", body: { channel, eventKey, items: items.map(clean) } });
      setItems([]);
      onSaved?.();
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError && err.code === "VALIDATION_FAILED" ? t.drafts.failed : t.drafts.failed);
    } finally {
      setPending(false);
    }
  }
  if (items.length === 0) return null;
  return (
    <section className="space-y-3" data-testid="capture-preview" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{t.capture.previewTitle}</h3>
        <span className="text-xs text-muted" data-testid="nothing-saved">{t.capture.nothingSaved}</span>
      </div>
      <FormError message={error} />
      <ol className="space-y-3">
        {items.map((it, idx) => (
          <li key={idx} className="rounded-xl border border-border p-3 sm:p-4" data-testid="preview-item">
            <div className="mb-2 flex items-center justify-between">
              <span className="chip bg-surface-2 text-muted">#{idx + 1}</span>
              <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setItems(items.filter((_, i) => i !== idx))} aria-label={t.capture.remove}>
                <X className="size-4" aria-hidden />
              </button>
            </div>
            <ItemEditor t={t} ops={ops} item={it} options={options} idPrefix={`pv-${idx}`} onChange={(n) => setItems(items.map((x, i) => (i === idx ? n : x)))} />
          </li>
        ))}
      </ol>
      <button type="button" className="btn-primary w-full sm:w-auto" disabled={pending} onClick={save} data-testid="confirm-save">
        <Check className="size-4" aria-hidden /> {t.capture.confirmSave}
      </button>
    </section>
  );
}

/** Typed text and the microphone feed the SAME preview endpoint. */
export function CaptureComposer({ t, ops, workspaceId, options, initialText }: { t: P5; ops?: Ops; workspaceId: string; options: CaptureOptionsView; initialText?: string }) {
  const [text, setText] = useState(initialText ?? "");
  const [items, setItems] = useState<CaptureItem[]>([]);
  const [channel, setChannel] = useState<"manual" | "voice">("manual");
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState(false);
  const [pending, setPending] = useState(false);

  const preview = useCallback(
    async (value: string, ch: "manual" | "voice") => {
      setError(null);
      setSavedNote(false);
      if (!value.trim()) return;
      setPending(true);
      try {
        const r = await api<{ items: CaptureItem[] }>(`/workspaces/${workspaceId}/capture/preview`, { method: "POST", body: { text: value } });
        setChannel(ch);
        setItems(r.items);
        if (r.items.length === 0) setError(t.capture.noItems);
      } catch {
        setError(t.capture.micError);
      } finally {
        setPending(false);
      }
    },
    [workspaceId, t],
  );
  const speech = useSpeech(
    useCallback(
      (heard: string) => {
        setText(heard);
        void preview(heard, "voice");
      },
      [preview],
    ),
  );

  return (
    <section className="card space-y-4 p-5 sm:p-6" data-testid="capture-composer">
      <h2 className="text-base font-semibold">{t.capture.title}</h2>
      <div>
        <label htmlFor="capture-text" className="field-label">{t.capture.textLabel}</label>
        <textarea
          id="capture-text"
          className="field-input min-h-20"
          maxLength={500}
          placeholder={t.capture.placeholder}
          value={speech.listening ? speech.interim : text}
          readOnly={speech.listening}
          onChange={(e) => setText(e.target.value)}
          data-testid="capture-text"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary" disabled={pending || speech.listening || !text.trim()} onClick={() => preview(text, "manual")} data-testid="capture-preview-btn">
          <Send className="size-4" aria-hidden /> {t.capture.preview}
        </button>
        {!speech.listening ? (
          <button type="button" className="btn-primary" onClick={() => speech.start(lang)} data-testid="voice-start">
            <Mic className="size-4" aria-hidden /> {t.capture.voice}
          </button>
        ) : (
          <>
            <button type="button" className="btn-primary" onClick={speech.stop} data-testid="voice-stop">
              <Square className="size-4" aria-hidden /> {t.capture.stop}
            </button>
            <button type="button" className="btn-secondary" onClick={speech.cancel} data-testid="voice-cancel">
              <X className="size-4" aria-hidden /> {t.capture.cancel}
            </button>
          </>
        )}
        <label className="ms-auto flex items-center gap-2 text-xs text-muted">
          {t.capture.voiceLang}
          <select className="field-input min-h-9 w-auto appearance-auto py-1 text-xs" value={lang} onChange={(e) => setLang(e.target.value as "ar" | "en")} data-testid="voice-lang">
            <option value="ar">{t.capture.langAr}</option>
            <option value="en">{t.capture.langEn}</option>
          </select>
        </label>
      </div>
      {speech.listening && <p className="text-sm text-accent-ink" role="status" data-testid="voice-listening">{t.capture.listening}</p>}
      {speech.error && <FormError message={speechMessage(t, speech.error)} />}
      <FormError message={error} />
      {savedNote && <p className="text-sm text-success" role="status" data-testid="drafts-saved">{t.capture.saved}</p>}
      <PreviewList t={t} ops={ops} workspaceId={workspaceId} items={items} setItems={setItems} options={options} channel={channel} onSaved={() => { setText(""); setSavedNote(true); }} />
      <p className="text-xs text-muted">{t.capture.voicePrivacy}</p>
    </section>
  );
}

export interface DraftCardData extends CaptureItem {
  id: string;
  channel: string;
  version: number;
}

export function DraftCard({ t, ops, workspaceId, draft, options, label, canPost = true }: { t: P5; ops?: Ops; workspaceId: string; draft: DraftCardData; options: CaptureOptionsView; label: string; canPost?: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [item, setItem] = useState<CaptureItem>(draft);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = missingOf(draft);
  const run = async (fn: () => Promise<unknown>) => {
    setPending(true);
    setError(null);
    try {
      await fn();
      setEditing(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError && err.code === "CONFLICT" ? t.drafts.conflict : err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);
    } finally {
      setPending(false);
    }
  };
  return (
    <article className="card space-y-3 p-4" data-testid="draft-card" data-missing={missing.join(",")}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold" data-testid="draft-label">{label}</p>
          <p className="text-xs text-muted">{t.fields.source}: {t.channels[draft.channel as keyof P5["channels"]] ?? draft.channel}</p>
        </div>
        <div className="flex gap-1.5">
          {!editing && (
            <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setEditing(true)} data-testid="draft-edit">
              <Pencil className="size-3.5" aria-hidden /> {t.drafts.edit}
            </button>
          )}
          <button type="button" className="btn-ghost min-h-9 px-2 text-xs text-danger" disabled={pending} onClick={() => run(() => api(`/workspaces/${workspaceId}/drafts/${draft.id}`, { method: "DELETE" }))} data-testid="draft-discard">
            <Trash2 className="size-3.5" aria-hidden /> {t.drafts.discard}
          </button>
          {canPost ? (
            <button type="button" className="btn-primary min-h-9 px-3 text-xs" disabled={pending || missing.length > 0 || editing} onClick={() => run(() => api(`/workspaces/${workspaceId}/drafts/${draft.id}/post`, { method: "POST" }))} data-testid="draft-post">
              <Check className="size-3.5" aria-hidden /> {t.drafts.post}
            </button>
          ) : (
            <span className="chip bg-accent-soft text-accent-ink" data-testid="draft-awaiting">{ops?.approval.awaiting}</span>
          )}
        </div>
      </header>
      <FormError message={error} />
      {editing ? (
        <div className="space-y-3">
          <ItemEditor t={t} ops={ops} item={item} options={options} idPrefix={`d-${draft.id}`} onChange={setItem} />
          <div className="flex gap-2">
            <button type="button" className="btn-primary" disabled={pending} onClick={() => run(() => api(`/workspaces/${workspaceId}/drafts/${draft.id}`, { method: "PATCH", body: { version: draft.version, ...clean(item) } }))} data-testid="draft-save">
              {t.drafts.save}
            </button>
            <button type="button" className="btn-secondary" onClick={() => { setEditing(false); setItem(draft); }}>×</button>
          </div>
        </div>
      ) : (
        missing.length > 0 && (
          <ul className="flex flex-wrap gap-1.5 text-xs">
            {missing.map((m) => (
              <li key={m} className="chip bg-danger-soft text-danger">{t.missing[m as keyof P5["missing"]]}</li>
            ))}
          </ul>
        )
      )}
    </article>
  );
}

export function VoidButton({ t, workspaceId, transactionId }: { t: P5; workspaceId: string; transactionId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <button type="button" className="btn-ghost min-h-9 px-2 text-xs" onClick={() => setOpen(true)} data-testid="txn-void">
        {t.transactions.void}
      </button>
    );
  }
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api(`/workspaces/${workspaceId}/transactions/${transactionId}/void`, { method: "POST", body: { reason } });
          router.refresh();
        } catch {
          setError(t.drafts.failed);
        }
      }}
    >
      <input className="field-input min-h-9 w-40 py-1 text-xs" placeholder={t.transactions.voidReason} value={reason} minLength={3} required onChange={(e) => setReason(e.target.value)} data-testid="void-reason" />
      <button type="submit" className="btn-secondary min-h-9 px-2 text-xs text-danger" data-testid="void-confirm">{t.transactions.voidConfirm}</button>
      {error && <span className="text-xs text-danger">{error}</span>}
    </form>
  );
}

export function ReminderBanner({ t, runId, workspaceId }: { t: P5; runId: string; workspaceId: string }) {
  const router = useRouter();
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const respond = async (action: "answered" | "snooze", noSpend = false) => {
    if (noSpend) await api(`/workspaces/${workspaceId}/assistant`, { method: "POST", body: { text: "ما صرفت اليوم", locale: "ar" } }).catch(() => null);
    await api(`/me/reminders/${runId}`, { method: "POST", body: { action } }).catch(() => null);
    setHidden(true);
    router.refresh();
  };
  return (
    <div className="card flex flex-wrap items-center gap-3 border-accent p-4" role="status" data-testid="reminder-banner">
      <p className="flex-1 text-sm font-semibold">{t.reminders.banner}</p>
      <a href="#capture-text" className="btn-primary min-h-9 px-3 text-xs" onClick={() => respond("answered")}>{t.reminders.bannerAdd}</a>
      <button type="button" className="btn-secondary min-h-9 px-3 text-xs" onClick={() => respond("answered", true)} data-testid="reminder-none">{t.reminders.bannerNone}</button>
      <button type="button" className="btn-ghost min-h-9 px-3 text-xs" onClick={() => respond("snooze")} data-testid="reminder-snooze">{t.reminders.bannerSnooze}</button>
    </div>
  );
}
