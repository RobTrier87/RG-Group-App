self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const payload = typeof data === "object" && data ? data : {};
  const options = {
    body: typeof payload.body === "string" ? payload.body : "Neue Nachricht",
    icon: "/rg-group-icon.png",
    badge: "/rg-group-icon.png",
    tag: typeof payload.tag === "string" ? payload.tag : "firmenchat",
    renotify: true,
    data: { url: typeof payload.url === "string" ? payload.url : "/" },
  };
  if (payload.silent === true) options.silent = true;
  if (Array.isArray(payload.vibrate) && payload.vibrate.length && payload.silent !== true) options.vibrate = payload.vibrate;
  event.waitUntil(self.registration.showNotification(typeof payload.title === "string" ? payload.title : "Firmenchat", options));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destination = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    const existing = clients.find((client) => client.url === destination);
    return existing ? existing.focus() : self.clients.openWindow(destination);
  }));
});
