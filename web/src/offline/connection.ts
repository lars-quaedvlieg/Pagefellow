import { useSyncExternalStore } from "react";

/**
 * online: Pagefellow answers; offline: nothing reaches it (no network, or its computer is off);
 * signed-out: Pagefellow's sign-in wants the person to sign in again.
 */
export type Reach = "online" | "offline" | "signed-out";

export interface ConnectionState {
  reach: Reach;
  syncing: boolean; // sending what waits, fetching what changed
  waiting: number; // edits and comments made offline, not yet on Pagefellow
  synced: string | null; // when this device last caught up with Pagefellow (ISO 8601)
  kept: { pages: number; files: number } | null; // what it keeps, as of then
}

let state: ConnectionState = { reach: "online", syncing: false, waiting: 0, synced: null, kept: null };
const listeners = new Set<() => void>();
const backListeners = new Set<() => void>();

function set(part: Partial<ConnectionState>) {
  const next = { ...state, ...part };
  if (Object.entries(part).every(([key, value]) => state[key as keyof ConnectionState] === value)) return;
  const cameBack = state.reach !== "online" && next.reach === "online";
  state = next;
  listeners.forEach((listener) => listener());
  if (cameBack) backListeners.forEach((listener) => listener());
}

/** Whether Pagefellow can be reached, as the last request found; what waits to be sent. */
export const connection = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** A request got through. */
  reached: () => set({ reach: "online" }),
  /** A request didn't. */
  lost: (reach: Exclude<Reach, "online">) => set({ reach }),
  /** Called each time Pagefellow can be reached again. */
  onBack(listener: () => void) {
    backListeners.add(listener);
    return () => void backListeners.delete(listener);
  },
  set,
};

export function useConnection(): ConnectionState {
  return useSyncExternalStore(connection.subscribe, connection.get);
}
