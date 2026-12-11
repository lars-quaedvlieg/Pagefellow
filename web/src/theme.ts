import { useSyncExternalStore } from "react";
import { getSettings, subscribeSettings } from "@/settings";

// Light or dark: the theme setting, or the device's own when it's "system". shadcn/ui switches
// with a `.dark` class on <html>, and code that draws its own colours (diagrams, toasts) asks
// useDarkMode().
const query = window.matchMedia("(prefers-color-scheme: dark)");

function isDark(): boolean {
  const { theme } = getSettings();
  return theme === "dark" || (theme === "system" && query.matches);
}

// The browser's own bars (phones): one colour per theme, as in index.html.
const BAR_COLOURS = { light: "#fbfbfa", dark: "#161615" };

function apply() {
  const dark = isDark();
  document.documentElement.classList.toggle("dark", dark);
  const { theme } = getSettings();
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const own = meta.media.includes("dark") ? "dark" : "light";
    meta.content = BAR_COLOURS[theme === "system" ? own : dark ? "dark" : "light"];
  }
}
apply();
query.addEventListener("change", apply);
subscribeSettings(apply);

function subscribe(onChange: () => void) {
  query.addEventListener("change", onChange);
  const unsubscribe = subscribeSettings(onChange);
  return () => {
    query.removeEventListener("change", onChange);
    unsubscribe();
  };
}

export const useDarkMode = (): boolean => useSyncExternalStore(subscribe, isDark);
