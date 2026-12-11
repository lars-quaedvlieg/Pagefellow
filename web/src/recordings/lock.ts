/** Runs `work` while this tab is the only one with that lock (a browser without them: just runs it). */
export function whileHeld(name: string, options: LockOptions, work: () => Promise<void>): Promise<void> {
  if (!navigator.locks) return work();
  return navigator.locks.request(name, options, async (lock) => {
    if (lock) await work();
  });
}
