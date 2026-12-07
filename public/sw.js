/* THARAA service worker: Web Push only (no offline caching of financial data). */
const SCOPE = self.registration.scope.replace(/\/$/, "");

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = { title: "ثراء", body: "", url: "/app", tag: "tharaa" };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    /* not JSON: keep defaults */
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      dir: "auto",
      icon: `${SCOPE}/icons/icon-192.png`,
      badge: `${SCOPE}/icons/icon-192.png`,
      data: { url: `${SCOPE}${data.url.startsWith("/") ? data.url : `/${data.url}`}` },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || `${SCOPE}/app`;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if (c.url.startsWith(SCOPE) && "focus" in c) return c.navigate(url).then((w) => (w || c).focus());
      return self.clients.openWindow(url);
    }),
  );
});
