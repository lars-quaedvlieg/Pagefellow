import { useSyncExternalStore } from "react";
import { SHORT_NAME } from "@/brand";

/**
 * The person's settings for this device (each phone and computer keeps its own, in the
 * browser's storage). Display preferences only: what the page shows, never what it contains.
 */
export interface Settings {
  theme: Theme;
  bionicReading: boolean; // the start of each word in bold (editor/bionic.ts)
  commentsWidth: number; // px: the comments beside a page, as dragged wider or narrower
  space: string | null; // the space last chosen in the sidebar (a folder's path; null: all pages)
}

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number]; // "system": the device's light/dark setting

export const COMMENTS_WIDTH = { default: 320, min: 280, max: 900 };

const DEFAULTS: Settings = { theme: "system", bionicReading: false, commentsWidth: COMMENTS_WIDTH.default, space: null };

const KEY = `${SHORT_NAME}.settings`;

/** Settings from what was stored: anything missing or not understood is its default. */
export function readSettings(stored: string | null): Settings {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(stored ?? "{}");
    if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
  } catch {
    // unreadable: the defaults
  }
  return {
    theme: THEMES.includes(raw.theme as Theme) ? (raw.theme as Theme) : DEFAULTS.theme,
    bionicReading: typeof raw.bionicReading === "boolean" ? raw.bionicReading : DEFAULTS.bionicReading,
    commentsWidth:
      typeof raw.commentsWidth === "number" && raw.commentsWidth >= COMMENTS_WIDTH.min && raw.commentsWidth <= COMMENTS_WIDTH.max
        ? Math.round(raw.commentsWidth)
        : DEFAULTS.commentsWidth,
    space: typeof raw.space === "string" ? raw.space : DEFAULTS.space,
  };
}

// Storage can be missing or refuse (private windows, blocked site data): settings then last until the tab closes.
function load(): Settings {
  try {
    return readSettings(localStorage.getItem(KEY));
  } catch {
    return DEFAULTS;
  }
}

let current = load();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

// Another tab on this device changed them.
const onStorage = (event: StorageEvent) => {
  if (event.key !== KEY) return;
  current = load();
  notify();
};

export const getSettings = (): Settings => current;

export function updateSettings(change: Partial<Settings>) {
  current = { ...current, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // not stored; still applies until the tab closes
  }
  notify();
}

export function subscribeSettings(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

export const useSettings = (): Settings => useSyncExternalStore(subscribeSettings, getSettings);
