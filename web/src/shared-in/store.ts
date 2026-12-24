import { SHORT_NAME } from "@/brand";
import type { Shared } from "./markdown";

// What was shared to Pagefellow from another app and isn't on a page yet. The service worker keeps it on the device
// (`src/offline/share-target.js`), so it's still there after signing in again, or when the app was closed halfway.

const CACHE = `${SHORT_NAME}-shared-in`; // as in share-target.js

export interface Waiting extends Shared {
  id: string;
}

/** What waits, the latest first: that's what the person just shared. */
export async function waiting(): Promise<Waiting[]> {
  if (!("caches" in window)) return [];
  const cache = await caches.open(CACHE);
  const found = await Promise.all(
    (await cache.keys()).map(async (request) => {
      const kept = await cache.match(request);
      if (!kept) return []; // another tab just let it go
      const at = Number(kept.headers.get("X-At"));
      const id = new URL(request.url).pathname.split("/").pop()!;
      const form = await kept.formData();
      const words = (name: string) => String(form.get(name) ?? "");
      const files = form.getAll("file").filter((file) => file instanceof File);
      return [{ at, share: { id, title: words("title"), text: words("text"), url: words("url"), files } }];
    }),
  );
  return found
    .flat()
    .sort((a, b) => b.at - a.at)
    .map(({ share }) => share);
}

/** It's on a page, or the person doesn't want it after all. */
export const letGo = async (id: string) => void (await (await caches.open(CACHE)).delete(`/.share/${id}`));
