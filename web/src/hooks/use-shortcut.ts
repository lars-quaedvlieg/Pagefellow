import { useEffect, useEffectEvent } from "react";

/** Runs `action` on Ctrl/⌘ + `key` (with Shift when `shift`), instead of the browser's own use of it. */
export function useShortcut(key: string, action: () => void, { shift = false } = {}) {
  const run = useEffectEvent(action); // the latest `action`, without listening again each render
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === key && (event.ctrlKey || event.metaKey) && event.shiftKey === shift && !event.altKey) {
        event.preventDefault();
        run();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [key, shift]);
}
