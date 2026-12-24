import { useSyncExternalStore } from "react";
import type { Comment, Thread, ThreadOrigin } from "@/api";
import { choiceAt } from "@/agents/thread-runs";

// An agent's answer being taken to a new thread of its own ("Continue in a new thread"): until that
// thread is posted or the person drops it, the comments beside any page they open offer to start it
// there (on text they select, or the whole page). Kept for this tab only.

let current: ThreadOrigin | null = null;
const listeners = new Set<() => void>();

/** Start (or, null, drop) going on from an answer in a new thread. */
export function continueFrom(origin: ThreadOrigin | null) {
  current = origin;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useContinuing = (): ThreadOrigin | null => useSyncExternalStore(subscribe, () => current);

/** An answer as the origin of a new thread: where it is, how it starts, what it ran with. */
export const originOf = (page: string, title: string, thread: Thread, answer: Comment): ThreadOrigin => ({
  page,
  thread: thread.id,
  comment: answer.id,
  run: answer.run ?? "",
  title,
  said: answer.body.slice(0, 300),
  read_only: false,
  ...choiceAt(thread, answer.id),
});
