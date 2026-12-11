import { useSyncExternalStore } from "react";

/** Whether the app is in sight: its tab is the one shown, and the device's screen is on. */
export function useVisible(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      document.addEventListener("visibilitychange", onChange);
      return () => document.removeEventListener("visibilitychange", onChange);
    },
    () => document.visibilityState === "visible",
  );
}
