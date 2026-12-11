import { useEffect, useState } from "react";

/** The current time, updated every `interval` ms: keeps "3 minutes ago" texts true. */
export function useNow(interval: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return now;
}
