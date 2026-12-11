import { useSyncExternalStore } from "react";
import type { Thread } from "@/api";
import { SHORT_NAME } from "@/brand";

// Threads folded to a line in the comments beside a page, per device (the browser's storage, like
// `settings.ts`). Each fold keeps when the thread's latest comment was then: a newer comment unfolds
// it, so a reply is never hidden in a folded thread.

const KEY = `${SHORT_NAME}.folded`;
const KEEP = 500; // folds kept; beyond, the oldest are forgotten (those threads unfold)

export type Folds = Readonly<Record<string, number>>; // `page#thread` → its latest comment then (ms)

const keyOf = (page: string, thread: string) => `${page}#${thread}`;

/** When the thread's latest comment was written (ms). */
export const latestOf = (thread: Thread) => Math.max(...thread.comments.map((c) => Date.parse(c.created)));

/** Whether a thread shows folded: folded, and nothing written in it since. */
export const isFolded = (folds: Folds, page: string, thread: Thread) => {
  const at = folds[keyOf(page, thread.id)];
  return at !== undefined && latestOf(thread) <= at;
};

/** Folds from what was stored: anything not understood is left out. */
export function readFolds(stored: string | null): Folds {
  try {
    const parsed: unknown = JSON.parse(stored ?? "{}");
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, at]) => typeof at === "number"));
  } catch {
    return {};
  }
}

function load(): Folds {
  try {
    return readFolds(localStorage.getItem(KEY));
  } catch {
    return {}; // no storage (a private window): folds last until the tab closes
  }
}

let folds = load();
const listeners = new Set<() => void>();

function save(next: Record<string, number>) {
  folds = Object.fromEntries(Object.entries(next).slice(-KEEP)); // kept in the order folded
  try {
    localStorage.setItem(KEY, JSON.stringify(folds));
  } catch {
    // not stored; still folded until the tab closes
  }
  listeners.forEach((listener) => listener());
}

/** Folds threads, or unfolds them (`folded` false). */
export function setFolded(page: string, threads: Thread[], folded: boolean) {
  const next = { ...folds };
  for (const thread of threads) {
    delete next[keyOf(page, thread.id)]; // a fold made again moves to the end: the latest kept
    if (folded) next[keyOf(page, thread.id)] = latestOf(thread);
  }
  save(next);
}

// Another tab on this device folded or unfolded something.
const onStorage = (event: StorageEvent) => {
  if (event.key !== KEY) return;
  folds = load();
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

export const getFolds = (): Folds => folds;
export const useFolds = (): Folds => useSyncExternalStore(subscribe, getFolds);
