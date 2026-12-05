"use client";

import { useCallback, useRef, useState } from "react";

/**
 * Browser speech-to-text (Web Speech API). THARAA never receives or stores
 * audio: only the final transcript text is handed to the capture parser.
 * Every failure maps to a code the UI turns into a "type it instead" message.
 */
export type SpeechError = "denied" | "network" | "unsupported" | "no_speech" | "error";

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

function ctor(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function useSpeech(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<SpeechError | null>(null);
  const rec = useRef<Recognition | null>(null);
  const finalText = useRef("");
  const cancelled = useRef(false);

  const start = useCallback(
    (lang: "ar" | "en") => {
      setError(null);
      setInterim("");
      finalText.current = "";
      cancelled.current = false;
      const C = ctor();
      if (!C) return setError("unsupported");
      if (typeof navigator !== "undefined" && navigator.onLine === false) return setError("network");
      const r = new C();
      r.lang = lang === "ar" ? "ar-AE" : "en-US";
      r.continuous = true;
      r.interimResults = true;
      r.onresult = (e) => {
        let live = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (res.isFinal) finalText.current += `${res[0].transcript} `;
          else live += res[0].transcript;
        }
        setInterim(`${finalText.current}${live}`.trim());
      };
      r.onerror = (e) => {
        const code = e.error;
        setError(code === "not-allowed" || code === "service-not-allowed" ? "denied" : code === "network" ? "network" : code === "no-speech" ? "no_speech" : code === "aborted" ? null : "error");
      };
      r.onend = () => {
        setListening(false);
        rec.current = null;
        const text = finalText.current.trim();
        if (!cancelled.current && text) onFinal(text);
      };
      rec.current = r;
      try {
        r.start();
        setListening(true);
      } catch {
        setError("error");
      }
    },
    [onFinal],
  );

  const stop = useCallback(() => rec.current?.stop(), []);
  const cancel = useCallback(() => {
    cancelled.current = true;
    setInterim("");
    rec.current?.abort();
  }, []);

  return { listening, interim, error, start, stop, cancel, clearError: () => setError(null) };
}
