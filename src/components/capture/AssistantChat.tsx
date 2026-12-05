"use client";

import { Mic, Send, Square, Volume2 } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { FormError } from "@/components/forms/AuthForms";
import { api } from "@/lib/api-client";
import { PreviewList, speechMessage, type CaptureItem, type CaptureOptionsView, type P5 } from "./CaptureUI";
import { useSpeech } from "./useSpeech";

interface Msg {
  role: "user" | "bot";
  text: string;
  items?: CaptureItem[];
  intent?: string;
}

/** Text and voice use the same endpoint; the spoken reply reads the exact text reply. */
export function AssistantChat({ t, workspaceId, options, locale }: { t: P5; workspaceId: string; options: CaptureOptionsView; locale: "ar" | "en" }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [speak, setSpeak] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const send = useCallback(
    async (value: string) => {
      const v = value.trim();
      if (!v) return;
      setError(null);
      setPending(true);
      setText("");
      setMsgs((m) => [...m, { role: "user", text: v }]);
      try {
        const r = await api<{ reply: string; items?: CaptureItem[]; intent: string }>(`/workspaces/${workspaceId}/assistant`, { method: "POST", body: { text: v, locale } });
        setMsgs((m) => [...m, { role: "bot", text: r.reply, items: r.items, intent: r.intent }]);
        if (speak && typeof window !== "undefined" && "speechSynthesis" in window) {
          const u = new SpeechSynthesisUtterance(r.reply);
          u.lang = locale === "ar" ? "ar-AE" : "en-US";
          window.speechSynthesis.speak(u);
        }
      } catch {
        setError(t.assistant.failed);
      } finally {
        setPending(false);
        setTimeout(() => bottom.current?.scrollIntoView({ block: "end" }), 50);
      }
    },
    [workspaceId, locale, speak, t],
  );
  const speech = useSpeech(useCallback((heard: string) => void send(heard), [send]));

  return (
    <section className="card flex flex-col gap-4 p-4 sm:p-6" data-testid="assistant-chat">
      <ul className="flex flex-wrap gap-2">
        {t.assistant.examples.map((e) => (
          <li key={e}>
            <button type="button" className="chip bg-surface-2 text-ink" onClick={() => send(e)} disabled={pending}>{e}</button>
          </li>
        ))}
      </ul>
      <ol className="space-y-3" aria-live="polite" data-testid="chat-log">
        {msgs.map((m, i) => (
          <li key={i} className={`max-w-[95%] rounded-2xl p-3 text-sm ${m.role === "user" ? "ms-auto bg-brand text-white" : "bg-surface-2"}`} data-testid={m.role === "user" ? "chat-user" : "chat-bot"} data-intent={m.intent}>
            <p className="mb-1 text-[11px] opacity-70">{m.role === "user" ? t.assistant.you : t.assistant.bot}</p>
            <p className="whitespace-pre-line">{m.text}</p>
            {m.items && m.items.length > 0 && (
              <div className="mt-3 rounded-xl bg-surface p-3 text-ink">
                <ChatPreview t={t} workspaceId={workspaceId} initial={m.items} options={options} />
              </div>
            )}
          </li>
        ))}
      </ol>
      <div ref={bottom} />
      {speech.error && <FormError message={speechMessage(t, speech.error)} />}
      <FormError message={error} />
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <input className="field-input min-w-0 flex-1" maxLength={500} placeholder={t.assistant.placeholder} value={speech.listening ? speech.interim : text} readOnly={speech.listening} onChange={(e) => setText(e.target.value)} data-testid="chat-input" />
        <button type="submit" className="btn-primary" disabled={pending || !text.trim()} data-testid="chat-send">
          <Send className="size-4" aria-hidden /> {t.assistant.send}
        </button>
        {speech.listening ? (
          <button type="button" className="btn-secondary" onClick={speech.stop} data-testid="chat-voice-stop"><Square className="size-4" aria-hidden /> {t.capture.stop}</button>
        ) : (
          <button type="button" className="btn-secondary" onClick={() => speech.start(locale)} data-testid="chat-voice"><Mic className="size-4" aria-hidden /> {t.assistant.speak}</button>
        )}
        <label className="flex items-center gap-1.5 text-xs text-muted">
          <input type="checkbox" checked={speak} onChange={(e) => setSpeak(e.target.checked)} /> <Volume2 className="size-3.5" aria-hidden /> {t.assistant.readAloud}
        </label>
      </form>
    </section>
  );
}

function ChatPreview({ t, workspaceId, initial, options }: { t: P5; workspaceId: string; initial: CaptureItem[]; options: CaptureOptionsView }) {
  const [items, setItems] = useState(initial);
  const [done, setDone] = useState(false);
  if (done) return <p className="text-sm text-success" data-testid="chat-drafts-saved">{t.capture.saved}</p>;
  return <PreviewList t={t} workspaceId={workspaceId} items={items} setItems={setItems} options={options} channel="chat" onSaved={() => setDone(true)} />;
}
