// Notifications on this device (`pagefellow.notifications`): turned on here (Settings), Pagefellow tells this device's
// browser when something comes into the inbox, and the service worker shows it while the app isn't on screen
// (`offline/notifications.js`). Each device is turned on by itself; the person's only.
import { useEffect } from "react";
import { toast } from "sonner";
import { addNotificationDevice, forgetNotificationDevice, NotFound, problemOf, Refused, testNotification, type Schemas } from "@/api";
import { SHORT_NAME } from "@/brand";
import { connection } from "@/offline/connection";
import { pathOfUrl } from "@/router";

/** How it is on this device: the browser can't, the person blocked them for this site, off, or on. */
export type NotificationState = "unsupported" | "blocked" | "off" | "on";

const READY_WITHIN = 10_000; // ms for the service worker (`offline/service-worker.ts`) to be there

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** A base64url key as bytes, as `PushManager.subscribe` takes it in every browser. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const base64 = key
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(key.length / 4) * 4, "=");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** Whether a subscription was made with this hub's key: one made with another (the key was replaced) is refused. */
function madeWith(subscription: PushSubscription, key: string): boolean {
  const used = subscription.options?.applicationServerKey;
  if (!used) return true; // the browser doesn't say
  const [have, want] = [new Uint8Array(used), keyBytes(key)];
  return have.length === want.length && have.every((byte, i) => byte === want[i]);
}

async function subscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

const asSent = (subscription: PushSubscription) => subscription.toJSON() as Schemas["PushSubscription"];

export async function notificationState(): Promise<NotificationState> {
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && (await subscription()) ? "on" : "off";
}

async function ready(): Promise<ServiceWorkerRegistration> {
  const late = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Refused("The app isn't set up on this device yet: reload, and try again.")), READY_WITHIN),
  );
  return Promise.race([navigator.serviceWorker.ready, late]);
}

/** Turns them on here: the browser asks the person (once), subscribes, and Pagefellow is told. Needs a connection. */
export async function turnOn(key: string): Promise<void> {
  if ((await Notification.requestPermission()) !== "granted") throw new Refused("Notifications are blocked for this site in the browser.");
  const { pushManager } = await ready();
  let made = await pushManager.getSubscription();
  if (made && !madeWith(made, key)) {
    await made.unsubscribe();
    made = null;
  }
  made ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  try {
    await addNotificationDevice(asSent(made));
  } catch (error) {
    await made.unsubscribe(); // on here only if Pagefellow knows: else it would say "on" and nothing would come
    throw error;
  }
}

/** Turns them off here. Needs a connection: Pagefellow would go on sending otherwise. */
export async function turnOff(): Promise<void> {
  const made = await subscription();
  if (!made) return;
  await forgetNotificationDevice(made.endpoint);
  await made.unsubscribe();
}

/** A notification to this device, shown even while the app is open. */
export async function sendTest(): Promise<void> {
  const made = await subscription();
  if (!made) throw new Refused("Notifications are off on this device.");
  try {
    await testNotification(made.endpoint);
  } catch (error) {
    if (!(error instanceof NotFound)) throw error;
    await addNotificationDevice(asSent(made)); // Pagefellow had forgotten it (its push service once said it was gone)
    await testNotification(made.endpoint);
  }
}

/** At the start, on a device with them on: Pagefellow gets its subscription again (the browser may have renewed it). */
export async function keepNotifying(key: string): Promise<void> {
  if (!supported() || Notification.permission !== "granted") return;
  const made = await subscription();
  if (made && madeWith(made, key)) await addNotificationDevice(asSent(made)).catch(() => {});
}

const OFFERED = `${SHORT_NAME}-notifications-offered`; // localStorage: when this device was asked
const OFFER_AFTER_MS = 3_000; // once the app is on screen

/** Opened from its icon, as an installed app: not a tab in the browser. */
const installedApp = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

/**
 * In the installed app, once per device: notifications are off until the person turns them on, which installing
 * doesn't, and the switch is in Settings. So the app asks, a few seconds in and with a connection (turning them on
 * needs Pagefellow). Answered either way, it doesn't ask again; Settings still has the switch.
 */
export function offerNotifications(key: string): void {
  if (!supported() || !installedApp() || localStorage.getItem(OFFERED)) return;
  setTimeout(async () => {
    const answered = () => localStorage.setItem(OFFERED, new Date().toISOString());
    const state = await notificationState();
    if (state === "on") answered(); // nothing to offer, now or later
    if (state !== "off" || connection.get().reach !== "online") return;
    toast("Get a notification when an agent answers?", {
      description: "Also when a guest writes or an ask fails. Settings has the switch.",
      duration: Infinity,
      action: {
        label: "Turn on",
        onClick: () => {
          answered();
          turnOn(key).then(
            () => toast.success("Notifications are on for this device."),
            (error) => toast.error(problemOf(error), { duration: 10_000 }),
          );
        },
      },
      cancel: { label: "Not now", onClick: answered },
      onDismiss: answered,
    });
  }, OFFER_AFTER_MS);
}

/** What a tap on a notification opens, in the app that's open already (`open` in `offline/notifications.js`); and,
 *  as the app comes on screen, the notifications go: what they said is in the inbox. Where Pagefellow notifies (`on`). */
export function useNotifications(navigate: (path: string) => void, on: boolean) {
  useEffect(() => {
    if (!on || !supported()) return;
    const onMessage = (event: MessageEvent) => {
      const { type, url } = event.data ?? {};
      if (type === `${SHORT_NAME}-open` && typeof url === "string") navigate(pathOfUrl(new URL(url, window.location.origin).pathname));
    };
    const clear = () => {
      if (document.visibilityState !== "visible") return;
      void navigator.serviceWorker.getRegistration().then(async (registration) => {
        for (const shown of (await registration?.getNotifications()) ?? []) shown.close();
      });
    };
    clear();
    navigator.serviceWorker.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", clear);
    return () => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [navigate, on]);
}
