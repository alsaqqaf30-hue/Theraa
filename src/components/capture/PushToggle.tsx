"use client";

import { Bell, BellOff } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { BASE_PATH } from "@/lib/base-path";
import type { P5 } from "./CaptureUI";

function keyBytes(base64url: string) {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Enables Web Push on this device (Android/desktop; iPhone after "Add to Home Screen", iOS 16.4+). */
export function PushToggle({ t }: { t: P5 }) {
  const [state, setState] = useState<"checking" | "unsupported" | "unconfigured" | "off" | "on" | "denied" | "busy">("checking");
  const [note, setNote] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return setState("unsupported");
      const r = await api<{ publicKey: string | null }>("/me/push").catch(() => ({ publicKey: null }));
      if (!r.publicKey) return setState("unconfigured");
      setKey(r.publicKey);
      if (Notification.permission === "denied") return setState("denied");
      const reg = await navigator.serviceWorker.getRegistration(`${BASE_PATH}/`);
      const sub = await reg?.pushManager.getSubscription();
      setState(sub ? "on" : "off");
    })();
  }, []);

  const enable = async () => {
    if (!key) return;
    setState("busy");
    setNote(null);
    try {
      const reg = await navigator.serviceWorker.register(`${BASE_PATH}/sw.js`, { scope: `${BASE_PATH}/` });
      await navigator.serviceWorker.ready;
      const perm = await Notification.requestPermission();
      if (perm !== "granted") return setState("denied");
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
      await api("/me/push", { method: "POST", body: { action: "subscribe", subscription: { endpoint: json.endpoint, keys: json.keys } } });
      await api("/me/push", { method: "POST", body: { action: "test" } });
      setState("on");
      setNote(t.push.testSent);
    } catch {
      setState("off");
      setNote(t.push.failed);
    }
  };
  const disable = async () => {
    setState("busy");
    const reg = await navigator.serviceWorker.getRegistration(`${BASE_PATH}/`);
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await api("/me/push", { method: "POST", body: { action: "unsubscribe", subscription: { endpoint: sub.endpoint, keys: { p256dh: "x".repeat(10), auth: "x".repeat(8) } } } }).catch(() => undefined);
      await sub.unsubscribe().catch(() => undefined);
    }
    setState("off");
  };

  return (
    <section className="card space-y-3 p-5 sm:p-6" data-testid="push-toggle" data-state={state}>
      <h2 className="text-base font-semibold">{t.push.title}</h2>
      <p className="text-sm text-muted">{t.push.subtitle}</p>
      {state === "unsupported" && <p className="text-sm text-muted">{t.push.unsupported}</p>}
      {state === "unconfigured" && <p className="text-sm text-muted">{t.push.unconfigured}</p>}
      {state === "denied" && <p className="text-sm text-danger">{t.push.denied}</p>}
      {(state === "off" || state === "busy") && (
        <button type="button" className="btn-primary" onClick={enable} disabled={state === "busy"} data-testid="push-enable">
          <Bell className="size-4" aria-hidden /> {t.push.enable}
        </button>
      )}
      {state === "on" && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-success">{t.push.on}</span>
          <button type="button" className="btn-ghost" onClick={disable} data-testid="push-disable">
            <BellOff className="size-4" aria-hidden /> {t.push.disable}
          </button>
        </div>
      )}
      {note && <p className="text-xs text-muted">{note}</p>}
    </section>
  );
}
