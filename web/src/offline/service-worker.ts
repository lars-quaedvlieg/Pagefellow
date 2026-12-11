import { toast } from "sonner";
import { registerSW } from "virtual:pwa-register";
import { refresh } from "./sync";

/**
 * The service worker that keeps the app on this device (`vite.config.ts`, OFFLINE): the person's
 * only — a guest's browser keeps nothing. A new version waits for the person: reloading mid-edit
 * would be rude (what's unsaved is saved on the way out anyway).
 */
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  const update = registerSW({
    onNeedRefresh() {
      toast("A new version of Pagefellow is ready.", {
        duration: Infinity,
        action: { label: "Reload", onClick: () => void update(true) },
      });
    },
    onRegisteredSW() {
      void refresh(); // now there's a worker to serve them: the files in pages are kept too
    },
    onOfflineReady() {
      toast.success("Pagefellow now works offline on this device.");
    },
  });
}
