import { useSyncExternalStore } from "react";

/**
 * Where the reader was when a citation took them to its reference, so the reference can offer the
 * way back (as footnotes' "↩" do). One at a time: the last jump.
 */
export interface Jump {
  key: string;
  y: number; // how far down the window was (if the citation can't be found again)
  citation: (() => number | null) | null; // where the citation is now, from the window's top (px)
  top: number; // where it was when clicked
}

let jump: Jump | null = null;
const listeners = new Set<() => void>();

const lastJump = () => jump;

export function setJump(value: Jump | null) {
  jump = value;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useJump = () => useSyncExternalStore(subscribe, lastJump);
