"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiClientError, api } from "@/lib/api-client";
import type { P5 } from "./CaptureUI";

const errText = (t: P5, err: unknown) => (err instanceof ApiClientError ? (err.status === 503 ? t.receipts.unavailable : `${t.drafts.failed} (${err.message})`) : t.drafts.failed);

async function fileToBase64(f: Blob) {
  const buf = new Uint8Array(await f.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Rotates an image by quarter turns on a canvas and returns a JPEG (also strips the photo's metadata). */
async function rotated(file: File, quarter: number): Promise<Blob> {
  const img = await createImageBitmap(file);
  const turn = ((quarter % 4) + 4) % 4;
  const side = turn % 2 === 1;
  const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  const c = document.createElement("canvas");
  c.width = side ? h : w;
  c.height = side ? w : h;
  const g = c.getContext("2d")!;
  g.translate(c.width / 2, c.height / 2);
  g.rotate((turn * Math.PI) / 2);
  g.drawImage(img, -w / 2, -h / 2, w, h);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("encode"))), "image/jpeg", 0.88));
}

/** M09-F01/F02: camera photo with preview, rotate and retake; or an image/PDF file; or typed text. */
export function ReceiptCapture({ t, ws }: { t: P5; ws: string }) {
  const R = t.receipts;
  const router = useRouter();
  const [photo, setPhoto] = useState<File | null>(null);
  const [turn, setTurn] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [inputKey, setInputKey] = useState(0);

  const choose = (f: File | null) => {
    if (preview) URL.revokeObjectURL(preview);
    setPhoto(f);
    setPreview(f ? URL.createObjectURL(f) : null);
    setTurn(0);
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      router.refresh();
    } catch (err) {
      setMsg(errText(t, err));
    } finally {
      setBusy(false);
    }
  };
  const retake = () => {
    choose(null);
    setInputKey((k) => k + 1);
  };

  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-2" data-testid="rcpt-camera">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">{R.camera}</span>
          <input key={inputKey} type="file" accept="image/*" capture="environment" className="input" onChange={(e) => choose(e.target.files?.[0] ?? null)} data-testid="rcpt-photo" />
        </label>
        {preview && (
          <div className="space-y-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={preview} alt="" className="max-h-72 rounded-lg border border-border object-contain" style={{ transform: `rotate(${turn * 90}deg)` }} data-testid="rcpt-preview" />
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-secondary" onClick={() => setTurn((x) => x + 1)} data-testid="rcpt-rotate">{R.rotate}</button>
              <button type="button" className="btn-secondary" onClick={retake} data-testid="rcpt-retake">{R.retake}</button>
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                data-testid="rcpt-photo-send"
                onClick={() =>
                  void run(async () => {
                    const blob = await rotated(photo!, turn);
                    await api(`/workspaces/${ws}/receipts/file`, { method: "POST", body: { fileBase64: await fileToBase64(blob), mediaType: "image/jpeg", fileName: photo!.name, camera: true } });
                    retake();
                  })
                }
              >
                {busy ? R.reading : R.send}
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">{R.file}</span>
          <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" className="input" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="rcpt-file" />
        </label>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy || !file}
          data-testid="rcpt-file-send"
          onClick={() => void run(async () => { await api(`/workspaces/${ws}/receipts/file`, { method: "POST", body: { fileBase64: await fileToBase64(file!), mediaType: file!.type, fileName: file!.name } }); })}
        >
          {R.send}
        </button>
      </div>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          void run(async () => {
            await api(`/workspaces/${ws}/receipts`, { method: "POST", body: { text } });
            setText("");
          });
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-xs text-muted">{R.text}</span>
          <textarea className="input min-h-28" dir="auto" maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} data-testid="rcpt-text" />
        </label>
        <button className="btn-primary" disabled={busy || !text.trim()} data-testid="rcpt-text-send">{busy ? R.reading : R.readText}</button>
      </form>
      {msg && <p className="text-xs text-danger" role="alert" data-testid="rcpt-msg">{msg}</p>}
    </div>
  );
}
