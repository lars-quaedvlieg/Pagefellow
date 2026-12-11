import { useEffect, useSyncExternalStore } from "react";
import { type AgentAsk, getInbox, type InboxThread, markRead, type Thread } from "@/api";
import { movedOn } from "@/agents/thread-runs";
import { STATE } from "@/brand";
import { type Changes, changed, hubChanges, pagesChanged } from "@/changes";
import { useVisible } from "@/hooks/use-visible";
import { useMe } from "@/me";
import { lastActivity, samePage } from "./inbox";

// The person's inbox, loaded once and shared: the inbox itself, the count in the sidebar, and the
// pages that mark threads read. While any of it shows, it follows Pagefellow.

const SOON_MS = 500; // after a change: they come in bursts

let items: InboxThread[] | null = null;
let loading: Promise<void> | null = null;
let again = false; // a change came while it was loading: load once more after
let soon: ReturnType<typeof setTimeout> | undefined;
let unfollow = () => {};
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

/** Loads the inbox again: the threads that changed (one load at a time; changes meanwhile load it once more after). */
export function reloadInbox() {
  if (loading) {
    again = true;
    return;
  }
  loading = getInbox(items).then(
    (loaded) => {
      items = loaded;
      tell();
    },
    () => {}, // keep what's shown; the next change tries again
  );
  void loading.finally(() => {
    loading = null;
    if (again) {
      again = false;
      reloadInbox();
    }
  });
}

/** With its asks that moved on as they are now. That's no version Pagefellow knows, so the thread comes whole the next time. */
function withAsks(item: InboxThread, asks: AgentAsk[]): InboxThread {
  const thread = movedOn(item.page, item.thread, asks);
  return thread === item.thread ? item : { ...item, thread, version: "" };
}

function onChange(changes: Changes) {
  // How far an agent is comes with the change: nothing to load, unless what's on its way may be from before.
  if (changes?.asks.length && items) {
    items = items.map((item) => withAsks(item, changes.asks));
    tell();
  }
  if (changes?.asks.length && loading) again = true;
  // A thread somewhere may have changed (that's told as its page changing), or what was read (`.pagefellow`).
  if (pagesChanged(changes) || changed(changes, STATE)) {
    clearTimeout(soon);
    soon = setTimeout(reloadInbox, SOON_MS);
  }
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    unfollow = hubChanges.subscribe(onChange);
    reloadInbox();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    unfollow();
    clearTimeout(soon);
  };
}

/** The person's inbox (null until it has loaded), for as long as something listens. Not for guests: they have none. */
export const inbox = { subscribe, get: () => items };
export const useInbox = () => useSyncExternalStore(inbox.subscribe, inbox.get);

/** Marks a thread read up to `upTo` (null: unread again): here at once, and at Pagefellow. */
export function setRead(page: string, thread: string, upTo: string | null) {
  if (items) {
    items = items.map((item) => (item.thread.id === thread && samePage(item.page, page) ? { ...item, read: upTo } : item));
    tell();
  }
  markRead(page, thread, upTo).catch(() => {}); // offline: it shows as new again later, nothing lost
}

/**
 * While the person looks at a thread (open in the inbox, or selected on its page), it's read: up
 * to its latest comment or run, and again whenever something new arrives in it while it's shown.
 * In a tab that's out of sight nobody looks: there it waits until they're back.
 */
export function useReading(page: string | null, thread: Thread | null | undefined) {
  const { guest } = useMe();
  const visible = useVisible();
  const upTo = thread ? lastActivity(thread) : "";
  const id = thread?.id;
  useEffect(() => {
    if (guest || !visible || !page || !id || !upTo) return;
    const known = items?.find((item) => item.thread.id === id && samePage(item.page, page));
    if (known && known.read && Date.parse(known.read) >= Date.parse(upTo)) return; // read that far already
    setRead(page, id, upTo);
  }, [guest, visible, page, id, upTo]);
}
