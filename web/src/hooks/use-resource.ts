import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Something loaded from the API, with a quiet `reload()` that swaps in the new value
 * without going back to "loading". `value` is null until it arrives, or if it fails (`failed`
 * says why). Only the latest load counts: a slower answer for what was shown before (another
 * page's) never replaces it.
 */
export function useResource<T>(load: () => Promise<T>): { value: T | null; failed: unknown; reload: () => void } {
  const [value, setValue] = useState<T | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const latest = useRef(0); // which `load` answers count for: the one shown
  const reload = useCallback(() => {
    const asked = latest.current;
    load().then(
      (loaded) => asked === latest.current && setValue(loaded),
      () => {}, // keep what we have if a reload fails
    );
  }, [load]);
  useEffect(() => {
    const asked = ++latest.current;
    load().then(
      (loaded) => {
        if (asked !== latest.current) return;
        setValue(loaded);
        setFailed(null);
      },
      (error: unknown) => {
        if (asked !== latest.current) return;
        setValue(null);
        setFailed(error);
      },
    );
  }, [load]);
  return { value, failed, reload };
}
