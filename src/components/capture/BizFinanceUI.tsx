"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

export interface Field {
  name: string;
  label: string;
  type?: "text" | "amount" | "date" | "month" | "int" | "select" | "bool";
  options?: { value: string; label: string }[];
  required?: boolean;
  initial?: string;
  /** Sent as null when empty. */
  nullable?: boolean;
  /** Select whose values are sent as numbers. */
  numeric?: boolean;
}

/** "a.b" field names build nested objects ({ a: { b } }). */
function put(body: Record<string, unknown>, name: string, value: unknown) {
  const parts = name.split(".");
  let o = body;
  for (const k of parts.slice(0, -1)) o = (o[k] ??= {}) as Record<string, unknown>;
  o[parts[parts.length - 1]] = value;
}

const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

/** One small form that sends its fields as JSON and refreshes the page (M03 forms). */
export function JsonForm({ t, path, method = "POST", fields, fixed, submit, testId }: { t: P5; path: string; method?: "POST" | "PUT" | "PATCH" | "DELETE"; fields: Field[]; fixed?: Record<string, unknown>; submit: string; testId: string }) {
  const router = useRouter();
  const init = Object.fromEntries(fields.map((f) => [f.name, f.initial ?? (f.type === "select" ? (f.options?.[0]?.value ?? "") : "")]));
  const [v, setV] = useState<Record<string, string>>(init);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      data-testid={testId}
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        setBusy(true);
        try {
          const body: Record<string, unknown> = { ...fixed };
          for (const f of fields) {
            const x = v[f.name];
            if (x === "" && f.nullable) put(body, f.name, null);
            else if (f.type === "bool") put(body, f.name, x === "1");
            else if (x === "") continue;
            else put(body, f.name, f.type === "int" || f.numeric ? Number(x) : x);
          }
          await api(path, { method, body });
          setV(init);
          setMsg(t.bizfin.done);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1">
          <span className="text-xs text-muted">{f.label}</span>
          {f.type === "bool" ? (
            <input type="checkbox" className="h-5 w-5" checked={v[f.name] === "1"} onChange={(e) => setV({ ...v, [f.name]: e.target.checked ? "1" : "" })} data-testid={`${testId}-${f.name}`} />
          ) : f.type === "select" ? (
            <select className="field-input appearance-auto" value={v[f.name]} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} data-testid={`${testId}-${f.name}`}>
              {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : (
            <input
              className="field-input"
              dir={f.type === "text" ? "auto" : "ltr"}
              type={f.type === "date" ? "date" : f.type === "month" ? "month" : "text"}
              inputMode={f.type === "amount" ? "decimal" : f.type === "int" ? "numeric" : undefined}
              required={f.required}
              value={v[f.name]}
              onChange={(e) => setV({ ...v, [f.name]: e.target.value })}
              data-testid={`${testId}-${f.name}`}
            />
          )}
        </label>
      ))}
      <button className="btn-primary" disabled={busy} type="submit" data-testid={`${testId}-submit`}>{submit}</button>
      {msg && <span role="status" className="text-xs text-muted" data-testid={`${testId}-msg`}>{msg}</span>}
    </form>
  );
}

/** Direct / overhead switch per expense category (M03-F07). */
export function CostClassSelect({ t, workspaceId, categoryId, value }: { t: P5; workspaceId: string; categoryId: string; value: string | null }) {
  const router = useRouter();
  const B = t.bizfin;
  return (
    <select
      className="field-input appearance-auto"
      defaultValue={value ?? "overhead"}
      data-testid="bf-cost-class"
      aria-label={B.costClass}
      onChange={async (e) => {
        await api(`/workspaces/${workspaceId}/business/cost-classes`, { method: "PUT", body: { categoryId, costClass: e.target.value } });
        router.refresh();
      }}
    >
      <option value="overhead">{B.overheadCost}</option>
      <option value="direct">{B.directCost}</option>
    </select>
  );
}

/** Rename a category or change its spending class (M02-F02/F05). Links stay by id. */
export function CategoryEditForm({ t, workspaceId, categories, labels }: {
  t: P5;
  workspaceId: string;
  categories: { id: string; label: string; nameAr: string; nameEn: string; kind: string; spendingClass: string | null }[];
  labels: { category: string; nameAr: string; nameEn: string; cls: string; none: string; essential: string; discretionary: string; save: string };
}) {
  const router = useRouter();
  const [id, setId] = useState(categories[0]?.id ?? "");
  const cur = categories.find((c) => c.id === id);
  const [nameAr, setAr] = useState(cur?.nameAr ?? "");
  const [nameEn, setEn] = useState(cur?.nameEn ?? "");
  const [cls, setCls] = useState(cur?.spendingClass ?? "");
  const [msg, setMsg] = useState<string | null>(null);
  const pick = (v: string) => {
    const c = categories.find((x) => x.id === v);
    setId(v);
    setAr(c?.nameAr ?? "");
    setEn(c?.nameEn ?? "");
    setCls(c?.spendingClass ?? "");
  };
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      data-testid="cat-edit-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setMsg(null);
        try {
          const body: Record<string, unknown> = { nameAr, nameEn };
          if (cur?.kind === "expense") body.spendingClass = cls || null;
          await api(`/workspaces/${workspaceId}/categories/${id}`, { method: "PATCH", body });
          setMsg(t.bizfin.done);
          router.refresh();
        } catch (err) {
          setMsg(errText(t, err));
        }
      }}
    >
      <label className="flex flex-col gap-1"><span className="text-xs text-muted">{labels.category}</span>
        <select className="field-input appearance-auto" value={id} onChange={(e) => pick(e.target.value)} data-testid="cat-edit-id">
          {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1"><span className="text-xs text-muted">{labels.nameAr}</span><input className="field-input" dir="rtl" value={nameAr} onChange={(e) => setAr(e.target.value)} required data-testid="cat-edit-ar" /></label>
      <label className="flex flex-col gap-1"><span className="text-xs text-muted">{labels.nameEn}</span><input className="field-input" dir="ltr" value={nameEn} onChange={(e) => setEn(e.target.value)} required data-testid="cat-edit-en" /></label>
      {cur?.kind === "expense" && (
        <label className="flex flex-col gap-1"><span className="text-xs text-muted">{labels.cls}</span>
          <select className="field-input appearance-auto" value={cls} onChange={(e) => setCls(e.target.value)} data-testid="cat-edit-class">
            <option value="">{labels.none}</option><option value="essential">{labels.essential}</option><option value="discretionary">{labels.discretionary}</option>
          </select>
        </label>
      )}
      <button className="btn-primary" type="submit" data-testid="cat-edit-submit">{labels.save}</button>
      {msg && <span role="status" className="text-xs text-muted" data-testid="cat-edit-msg">{msg}</span>}
    </form>
  );
}

/** One button that sends a fixed JSON body and refreshes (move, archive, pending…). */
export function ActionButton({ t, path, method = "POST", body, label, testId, className = "btn-secondary text-xs" }: { t: P5; path: string; method?: "POST" | "PUT" | "PATCH" | "DELETE"; body?: Record<string, unknown>; label: string; testId: string; className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        className={className}
        disabled={busy}
        data-testid={testId}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await api(path, { method, body });
            router.refresh();
          } catch (e) {
            setErr(errText(t, e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {label}
      </button>
      {err && <span role="status" className="text-xs text-danger">{err}</span>}
    </span>
  );
}
