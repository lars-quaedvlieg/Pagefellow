import { useSyncExternalStore } from "react";
import { SHORT_NAME } from "@/brand";

// The branch the person chose to see in a thread (picked at a fork, or replied on), per device (the
// browser's storage, like `folded.ts`): a thread opened again, or after a reload, shows that branch
// as it has grown, not whichever branch has the latest comment. A convenience, fine to lose.

const KEY = `${SHORT_NAME}.branch-shown`;
const KEEP = 500; // threads remembered; beyond, the longest unvisited are forgotten (they show their latest branch)

export type Shown = Readonly<Record<string, string>>; // thread → a comment on the branch chosen

/** What was stored: anything not understood is left out. */
export function readShown(stored: string | null): Shown {
  try {
    const parsed: unknown = JSON.parse(stored ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, comment]) => typeof comment === "string"));
  } catch {
    return {};
  }
}

function load(): Shown {
  try {
    return readShown(localStorage.getItem(KEY));
  } catch {
    return {}; // no storage (a private window): kept until the tab closes
  }
}

let shown = load();
const listeners = new Set<() => void>();

/** Shows `thread`'s branch through `comment` from now on, on this device. */
export function showBranch(thread: string, comment: string) {
  const next: Record<string, string> = { ...shown };
  delete next[thread]; // to the end: the latest kept
  next[thread] = comment;
  shown = Object.fromEntries(Object.entries(next).slice(-KEEP));
  try {
    localStorage.setItem(KEY, JSON.stringify(shown));
  } catch {
    // not stored; still shown until the tab closes
  }
  listeners.forEach((listener) => listener());
}

// Another tab on this device chose a branch.
const onStorage = (event: StorageEvent) => {
  if (event.key !== KEY) return;
  shown = load();
  listeners.forEach((listener) => listener());
};

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

/** The comment whose branch the person chose to see in `thread` (null: none chosen on this device). */
export const useShownBranch = (thread: string): string | null => useSyncExternalStore(subscribe, () => shown[thread] ?? null);
