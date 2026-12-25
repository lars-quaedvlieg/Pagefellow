// Notifications (`src/notifications.ts`; `pagefellow.notifications` sends them): part of the service worker. When
// something comes into the inbox (an agent's answer, a guest's comment, an ask that failed), %NAME% sends this
// device a message through its browser's push service, and this shows it, unless the app is on screen here: then
// its inbox shows it already. A tap opens the thread. The build fills in the names between percent signs, from
// `src/brand.ts` (`names` in vite.config.ts).
self.addEventListener("push", (event) => {
  event.waitUntil(notify(event.data ? event.data.json() : null));
});

/** Shows a message (`Message` in `pagefellow/notifications/messages.py`), unless the app is on screen here; a test always. */
async function notify(message) {
  if (!message) return;
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (!message.always && windows.some((app) => app.visibilityState === "visible")) return;
  await self.registration.showNotification(message.title, {
    body: message.body,
    tag: message.tag, // one per thread: a newer one takes the older one's place …
    renotify: true, // … and still buzzes
    icon: "/icon.png",
    badge: "/badge.png", // the small one, on Android: only its shape counts, not its colours. Without it, Chrome shows a bell
    data: { url: message.url },
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data?.url ?? "/"));
});

/** The app at `url`: one that's open goes there (`useOpenedFromNotifications`), else a new one opens. */
async function open(url) {
  const [app] = await self.clients.matchAll({ type: "window" });
  if (!app) return self.clients.openWindow(url);
  app.postMessage({ type: "%SHORT_NAME%-open", url });
  try {
    await app.focus();
  } catch {
    // Only a tap on the notification lets it come to the front.
  }
}

// The browser renews a subscription now and then: %NAME% gets the new one (the old one's messages would be refused).
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(renew(event));
});

async function renew(event) {
  const options = event.oldSubscription?.options;
  const renewed = event.newSubscription ?? (options ? await self.registration.pushManager.subscribe(options) : null);
  if (!renewed) return;
  const headers = { "Content-Type": "application/json" };
  await fetch("/api/notifications/devices", { method: "PUT", headers, body: JSON.stringify(renewed.toJSON()) });
}
