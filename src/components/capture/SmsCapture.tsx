"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? `${t.drafts.failed} (${err.message})` : t.drafts.failed);

/** M08: paste bank alert text, or upload a screenshot. Both create drafts only. */
export function SmsCapture({ t, ws }: { t: P5; ws: string }) {
  const S = t.sms;
  const router = useRouter();
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      router.refresh();
    } catch (err) {
      setMsg(err instanceof ApiClientError && err.status === 503 ? S.shotUnavailable : errText(t, err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 text-sm">
      <form
        className="space-y-2"
        data-testid="sms-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          void run(async () => {
            await api(`/workspaces/${ws}/sms`, { method: "POST", body: { text } });
            setText("");
          });
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">{S.paste}</span>
          <textarea className="input min-h-28" value={text} maxLength={5000} onChange={(e) => setText(e.target.value)} data-testid="sms-text" />
        </label>
        <button className="btn-primary" disabled={busy || !text.trim()} data-testid="sms-read">{busy ? S.reading : S.read}</button>
      </form>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">{S.screenshot}</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" capture="environment" className="input" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="sms-shot" />
        </label>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy || !file}
          data-testid="sms-shot-read"
          onClick={() =>
            void run(async () => {
              const buf = new Uint8Array(await file!.arrayBuffer());
              let s = "";
              for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
              const r = await api<{ unreadable?: boolean }>(`/workspaces/${ws}/sms/screenshot`, { method: "POST", body: { imageBase64: btoa(s), mediaType: file!.type || "image/png" } });
              if (r.unreadable) setMsg(S.unreadable);
            })
          }
        >
          {S.readShot}
        </button>
      </div>
      {msg && <p className="text-xs text-danger" role="alert" data-testid="sms-msg">{msg}</p>}
    </div>
  );
}
