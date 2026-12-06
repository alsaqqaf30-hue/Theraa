"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

/** Tag chips (link to the tag filter) + inline editor for tags and notes (M06-F14). */
export function TxnTags({ t, workspaceId, id, tags, notes, canEdit }: { t: P5; workspaceId: string; id: string; tags: string[]; notes: string | null; canEdit: boolean }) {
  const router = useRouter();
  const g = t.tags;
  const [open, setOpen] = useState(false);
  const [tagText, setTagText] = useState(tags.join("، "));
  const [noteText, setNoteText] = useState(notes ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="block w-full" data-testid="txn-tags">
      {(tags.length > 0 || notes) && (
        <span className="mt-1 flex flex-wrap items-center gap-1 text-xs">
          {tags.map((x) => (
            <Link key={x} href={`/app/w/${workspaceId}/transactions?tag=${encodeURIComponent(x)}`} className="chip bg-accent-soft text-accent-ink" data-testid="tag-chip">#{x}</Link>
          ))}
          {notes && <span className="text-muted" data-testid="txn-notes">📝 {notes}</span>}
        </span>
      )}
      {canEdit && !open && (
        <button type="button" className="mt-1 text-xs font-semibold text-accent-ink underline" onClick={() => setOpen(true)} data-testid="tags-edit">{g.edit}</button>
      )}
      {open && (
        <form
          className="mt-2 grid gap-2 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setPending(true);
            setError(null);
            try {
              const list = tagText.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean);
              await api(`/workspaces/${workspaceId}/transactions/${id}/meta`, { method: "PATCH", body: { tags: list, notes: noteText || null } });
              setOpen(false);
              router.refresh();
            } catch (err) {
              setError(errText(t, err));
            } finally {
              setPending(false);
            }
          }}
        >
          <label className="block text-xs">
            <span className="field-label">{g.tags}</span>
            <input className="field-input" value={tagText} onChange={(e) => setTagText(e.target.value)} placeholder={g.placeholder} data-testid="tags-input" />
          </label>
          <label className="block text-xs">
            <span className="field-label">{g.notes}</span>
            <input className="field-input" value={noteText} maxLength={1000} onChange={(e) => setNoteText(e.target.value)} data-testid="notes-input" />
          </label>
          <span className="flex gap-2 sm:col-span-2">
            <button type="submit" className="btn-primary" disabled={pending} data-testid="tags-save">{g.save}</button>
            <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>{g.cancel}</button>
          </span>
          {error && <p className="text-xs text-danger sm:col-span-2" role="alert">{error}</p>}
        </form>
      )}
    </span>
  );
}

type DupItem = { id: string; date: string; description: string | null; amount: string; account: string; category: string; channel: string };

/** Probable duplicates (M06-F17): keep both, or void the extra one from the list below. */
export function DuplicateReview({ t, workspaceId, groups, canWrite }: { t: P5; workspaceId: string; groups: { key: string; items: DupItem[] }[]; canWrite: boolean }) {
  const router = useRouter();
  const d = t.duplicates;
  const [error, setError] = useState<string | null>(null);
  if (groups.length === 0) return null;
  return (
    <section className="card space-y-3 border-warning p-4" aria-labelledby="dup-h" data-testid="duplicates">
      <h2 id="dup-h" className="text-base font-semibold">{d.title}</h2>
      <p className="text-sm text-muted">{d.subtitle}</p>
      <ul className="space-y-3">
        {groups.map((g) => (
          <li key={g.key} className="rounded-lg border border-border p-3 text-sm" data-testid="duplicate-group">
            <ul className="space-y-1">
              {g.items.map((x) => (
                <li key={x.id} className="flex flex-wrap gap-x-3">
                  <span className="tabular text-muted" dir="ltr">{x.date}</span>
                  <span className="font-medium">{x.category}</span>
                  {x.description && <span className="text-muted">{x.description}</span>}
                  <span className="text-muted">{x.account} · {x.channel}</span>
                  <span className="tabular font-semibold">{x.amount}</span>
                </li>
              ))}
            </ul>
            {canWrite && (
              <button
                type="button"
                className="btn-secondary mt-2"
                data-testid="duplicate-keep"
                onClick={async () => {
                  setError(null);
                  try {
                    await api(`/workspaces/${workspaceId}/duplicates`, { method: "POST", body: { ids: g.items.map((x) => x.id) } });
                    router.refresh();
                  } catch (err) {
                    setError(errText(t, err));
                  }
                }}
              >
                {d.keep}
              </button>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted">{d.voidHint}</p>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
    </section>
  );
}
