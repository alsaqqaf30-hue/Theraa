"use client";

import { Check, Mic, Send, Sparkles, Square, Volume2, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { FormError } from "@/components/forms/AuthForms";
import { ApiClientError, api } from "@/lib/api-client";
import { PreviewList, speechMessage, type CaptureItem, type CaptureOptionsView, type P5 } from "./CaptureUI";
import { useSpeech } from "./useSpeech";

type ActionType = "create_drafts" | "post_drafts" | "set_budget" | "create_commitment" | "void_transaction" | "create_transfer";
interface AgentAction {
  id: string;
  type: ActionType;
  summary: string[];
  expiresAt: string;
  status: string;
}
interface AgentReply {
  mode: "ai" | "basic";
  reply: string;
  actions: AgentAction[];
  sources: { tool: string; label: string }[];
  items?: CaptureItem[];
  intent?: string;
  degraded?: "unavailable" | "limit" | "error" | "refusal";
}
interface Msg {
  role: "user" | "bot";
  text: string;
  reply?: AgentReply;
}

/**
 * The AI agent chat. Text and voice share one endpoint; the spoken reply reads
 * the exact text. Proposed changes arrive as cards that do nothing until the
 * user presses Confirm (server-side confirmation, one time only).
 */
export function AssistantChat({ t, workspaceId, options, locale, canPost }: { t: P5; workspaceId: string; options: CaptureOptionsView; locale: "ar" | "en"; canPost: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [speak, setSpeak] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"ai" | "basic" | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const history = useRef<{ role: "user" | "assistant"; text: string }[]>([]);

  const send = useCallback(
    async (value: string) => {
      const v = value.trim();
      if (!v) return;
      setError(null);
      setPending(true);
      setText("");
      setMsgs((m) => [...m, { role: "user", text: v }]);
      history.current = [...history.current, { role: "user" as const, text: v }].slice(-20);
      try {
        const r = await api<AgentReply>(`/workspaces/${workspaceId}/agent`, { method: "POST", body: { messages: history.current, locale } });
        setMode(r.mode);
        history.current = [...history.current, { role: "assistant" as const, text: r.reply || "…" }].slice(-20);
        setMsgs((m) => [...m, { role: "bot", text: r.reply, reply: r }]);
        if (speak && typeof window !== "undefined" && "speechSynthesis" in window && r.reply) {
          const u = new SpeechSynthesisUtterance(r.reply);
          u.lang = locale === "ar" ? "ar-AE" : "en-US";
          window.speechSynthesis.speak(u);
        }
      } catch {
        history.current = history.current.slice(0, -1);
        setError(t.assistant.failed);
      } finally {
        setPending(false);
        setTimeout(() => bottom.current?.scrollIntoView({ block: "end" }), 50);
      }
    },
    [workspaceId, locale, speak, t],
  );
  const speech = useSpeech(useCallback((heard: string) => void send(heard), [send]));
  const examples = mode === "basic" ? t.assistant.examples : t.assistant.agentExamples;

  return (
    <section className="card flex flex-col gap-4 p-4 sm:p-6" data-testid="assistant-chat" data-mode={mode ?? ""}>
      {mode === "basic" && <p className="rounded-xl bg-surface-2 p-3 text-xs text-muted" data-testid="agent-basic-mode">{t.assistant.basicMode}</p>}
      <ul className="flex flex-wrap gap-2">
        {examples.map((e) => (
          <li key={e}>
            <button type="button" className="chip bg-surface-2 text-ink" onClick={() => send(e)} disabled={pending}>{e}</button>
          </li>
        ))}
      </ul>
      <ol className="space-y-3" aria-live="polite" data-testid="chat-log">
        {msgs.map((m, i) => (
          <li key={i} className={`max-w-[95%] rounded-2xl p-3 text-sm ${m.role === "user" ? "ms-auto bg-brand text-white" : "bg-surface-2"}`} data-testid={m.role === "user" ? "chat-user" : "chat-bot"} data-intent={m.reply?.intent} data-mode={m.reply?.mode}>
            <p className="mb-1 flex items-center gap-1 text-[11px] opacity-70">
              {m.role === "bot" && m.reply?.mode === "ai" && <Sparkles className="size-3" aria-hidden />}
              {m.role === "user" ? t.assistant.you : t.assistant.bot}
            </p>
            {m.reply?.degraded === "limit" && <p className="mb-2 text-xs text-accent-ink">{t.assistant.limitReached}</p>}
            {m.reply?.degraded === "error" && <p className="mb-2 text-xs text-accent-ink">{t.assistant.providerError}</p>}
            <p className="whitespace-pre-line">{m.text}</p>
            {m.reply?.actions.map((a) => <ActionCard key={a.id} t={t} workspaceId={workspaceId} action={a} canPost={canPost} />)}
            {m.reply?.items && m.reply.items.length > 0 && (
              <div className="mt-3 rounded-xl bg-surface p-3 text-ink">
                <ChatPreview t={t} workspaceId={workspaceId} initial={m.reply.items} options={options} />
              </div>
            )}
            {m.reply && m.reply.sources.length > 0 && (
              <p className="mt-2 text-[11px] text-muted" data-testid="agent-sources">
                {t.assistant.sources}: {[...new Set(m.reply.sources.map((s) => s.label))].join(" · ")}
              </p>
            )}
          </li>
        ))}
        {pending && <li className="max-w-[60%] animate-pulse rounded-2xl bg-surface-2 p-3 text-sm text-muted">…</li>}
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
        <input className="field-input min-w-0 flex-1" maxLength={1000} placeholder={t.assistant.placeholder} value={speech.listening ? speech.interim : text} readOnly={speech.listening} onChange={(e) => setText(e.target.value)} data-testid="chat-input" />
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

function ActionCard({ t, workspaceId, action, canPost }: { t: P5; workspaceId: string; action: AgentAction; canPost: boolean }) {
  const [state, setState] = useState<"pending" | "busy" | "confirmed" | "cancelled" | "failed">("pending");
  const [err, setErr] = useState<string | null>(null);
  const decide = async (decision: "confirm" | "cancel", post = false) => {
    setState("busy");
    setErr(null);
    try {
      const r = await api<{ status: string }>(`/workspaces/${workspaceId}/agent/actions/${action.id}`, { method: "POST", body: { decision, ...(post ? { post: true } : {}) } });
      setState(r.status === "cancelled" ? "cancelled" : "confirmed");
    } catch (e) {
      setState("failed");
      setErr(e instanceof ApiClientError ? e.message : null);
    }
  };
  return (
    <div className="mt-3 rounded-xl border border-border bg-surface p-3 text-ink" data-testid="agent-action" data-type={action.type} data-state={state}>
      <p className="mb-1 text-xs font-semibold">{t.assistant.actionTitles[action.type]}</p>
      <ul className="mb-2 space-y-1 text-sm">
        {action.summary.map((s, i) => (
          <li key={i} className="tabular">{s}</li>
        ))}
      </ul>
      {state === "pending" || state === "busy" ? (
        <div className="flex flex-wrap gap-2">
          <p className="w-full text-[11px] text-muted">{t.assistant.needsConfirm}</p>
          <button type="button" className="btn-primary" disabled={state === "busy"} onClick={() => decide("confirm")} data-testid="agent-confirm">
            <Check className="size-4" aria-hidden /> {t.assistant.confirm}
          </button>
          {action.type === "create_drafts" && canPost && (
            <button type="button" className="btn-secondary" disabled={state === "busy"} onClick={() => decide("confirm", true)} data-testid="agent-confirm-post">
              {t.assistant.confirmAndPost}
            </button>
          )}
          <button type="button" className="btn-ghost" disabled={state === "busy"} onClick={() => decide("cancel")} data-testid="agent-cancel">
            <X className="size-4" aria-hidden /> {t.assistant.cancel}
          </button>
        </div>
      ) : (
        <p className={`text-sm font-semibold ${state === "failed" ? "text-danger" : state === "cancelled" ? "text-muted" : "text-success"}`} data-testid="agent-action-result">
          {state === "confirmed" ? t.assistant.confirmed : state === "cancelled" ? t.assistant.cancelledLabel : `${t.assistant.actionFailed}${err ? ` (${err})` : ""}`}
        </p>
      )}
    </div>
  );
}

function ChatPreview({ t, workspaceId, initial, options }: { t: P5; workspaceId: string; initial: CaptureItem[]; options: CaptureOptionsView }) {
  const [items, setItems] = useState(initial);
  const [done, setDone] = useState(false);
  if (done) return <p className="text-sm text-success" data-testid="chat-drafts-saved">{t.capture.saved}</p>;
  return <PreviewList t={t} workspaceId={workspaceId} items={items} setItems={setItems} options={options} channel="chat" onSaved={() => setDone(true)} />;
}
