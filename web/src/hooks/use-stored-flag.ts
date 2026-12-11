import { useEffect, useState } from "react";

/** A yes/no remembered by this browser (a section open or closed): a convenience, fine to lose. */
export function useStoredFlag(key: string, initial: boolean) {
  const [value, setValue] = useState(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored === null ? initial : stored === "1";
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, value ? "1" : "0");
    } catch {
      // private mode or storage blocked
    }
  }, [key, value]);
  return [value, setValue] as const;
}
