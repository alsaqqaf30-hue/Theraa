"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

export function SavedViews({ t, workspaceId, base, current, views }: { t: P5; workspaceId: string; base: string; current: Record<string, string>; views: { id: string; name: string; params: Record<string, string> }[] }) {
  const router = useRouter();
  const A = t.analytics;
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="card space-y-2 p-4 text-sm" data-testid="report-views">
      <h2 className="font-semibold">{A.views}</h2>
      <ul className="flex flex-wrap gap-2">
        {views.map((v) => (
          <li key={v.id} className="chip flex items-center gap-2 bg-surface-2">
            <Link href={`${base}?${new URLSearchParams(v.params).toString()}`} data-testid="report-view-link">{v.name}</Link>
            <button type="button" className="text-xs text-danger" onClick={async () => { await api(`/workspaces/${workspaceId}/report-views/${v.id}`, { method: "DELETE" }); router.refresh(); }}>{A.deleteView}</button>
          </li>
        ))}
      </ul>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setMsg(null);
          try {
            await api(`/workspaces/${workspaceId}/report-views`, { method: "POST", body: { name, params: current } });
            setName("");
            router.refresh();
          } catch {
            setMsg(t.drafts.failed);
          }
        }}
      >
        <input className="input" required maxLength={60} placeholder={A.viewName} value={name} onChange={(e) => setName(e.target.value)} data-testid="report-view-name" />
        <button className="btn-secondary" type="submit" data-testid="report-view-save">{A.saveView}</button>
      </form>
      {msg && <p className="text-danger" role="alert">{msg}</p>}
    </section>
  );
}
