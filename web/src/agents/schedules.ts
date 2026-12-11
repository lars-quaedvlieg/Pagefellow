import { useSyncExternalStore } from "react";
import { listSchedules, type ScheduledTask } from "@/api";
import { type Changes, changed, hubChanges } from "@/changes";

/**
 * Scheduled tasks: asks of @agent that come by themselves, once or again and again
 * (`pagefellow.agents.schedules`). Each time, a new thread on the task's page, whose first comment is
 * the task's prompt (`Comment.schedule`), answered by an agent.
 *
 * The person's list of them is loaded once and shared (the "Scheduled" view, and comments that say
 * which task they're the ask of); while any of it shows, it follows Pagefellow. Guests have none.
 */

/** The view's address in the app (as the inbox's). */
export const SCHEDULED = ".scheduled";

export const isScheduled = (path: string) => path === SCHEDULED;

const CHANGED = ".schedules"; // announced when a task changes, comes due or goes
const SOON_MS = 300;

let tasks: ScheduledTask[] | null = null;
let loading = false;
let again = false;
let soon: ReturnType<typeof setTimeout> | undefined;
let unfollow = () => {};
const listeners = new Set<() => void>();

/** Loads the list again (one load at a time; a change meanwhile loads it once more after). */
export function reloadSchedules() {
  if (loading) {
    again = true;
    return;
  }
  loading = true;
  listSchedules()
    .then(
      (loaded) => {
        tasks = loaded;
        listeners.forEach((listener) => listener());
      },
      () => {}, // keep what's shown; the next change tries again
    )
    .finally(() => {
      loading = false;
      if (again) {
        again = false;
        reloadSchedules();
      }
    });
}

/** A task changed, came due or went; or one of their runs moved on (its last run's status). */
function onChange(changes: Changes) {
  const runs = new Set(tasks?.map((task) => task.last_run));
  if (changed(changes, CHANGED) || changes?.asks.some((ask) => runs.has(ask.run.id))) {
    clearTimeout(soon);
    soon = setTimeout(reloadSchedules, SOON_MS);
  }
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    unfollow = hubChanges.subscribe(onChange);
    reloadSchedules();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    unfollow();
    clearTimeout(soon);
  };
}

const NOT_FOLLOWED = () => () => {};
const NONE = () => null;

/** The person's scheduled tasks (null until loaded; `off`: none, for guests or a hub without agents). */
export const useSchedules = (off = false) => useSyncExternalStore(off ? NOT_FOLLOWED : subscribe, off ? NONE : () => tasks);

/** "Mon 14 Dec, 09:00" in the reader's own time; with the year if it isn't this one. */
export function dayAndTime(iso: string, now = new Date()): string {
  const at = new Date(iso);
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: at.getFullYear() === now.getFullYear() ? undefined : "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}

/** The reader's own time zone, to say a task's when it's another. */
export const readersZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
