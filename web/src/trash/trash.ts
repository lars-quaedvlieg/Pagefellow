/**
 * The trash (`pagefellow.trash`): deleted pages wait there a week, to be restored or deleted for good.
 * The person's alone; guests delete nothing.
 */

/** The view's address in the app (as the inbox's and the scheduled tasks'). */
export const TRASH = ".trash";

export const isTrash = (path: string) => path === TRASH;

/** What Pagefellow announces when something goes into the trash or out of it (`pagefellow.events`). */
export const TRASH_CHANGED = ".trash";

/** "6 days", "1 day", "5 hours", "less than an hour": how long until `until`, for "goes for good in …". */
export function timeLeft(until: string, now: number = Date.now()): string {
  const hours = Math.max(0, (new Date(until).getTime() - now) / 3_600_000);
  if (hours >= 24) {
    const days = Math.round(hours / 24);
    return days === 1 ? "1 day" : `${days} days`;
  }
  if (hours >= 1) {
    const whole = Math.floor(hours);
    return whole === 1 ? "1 hour" : `${whole} hours`;
  }
  return "less than an hour";
}

/** "1 scheduled task" or "2 scheduled tasks": the tasks on a deleted page's pages, which wait in the trash with it. */
export const scheduledTasks = (count: number) => (count === 1 ? "1 scheduled task" : `${count} scheduled tasks`);
