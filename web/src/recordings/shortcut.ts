// The app's "Record" shortcut (`shortcuts` in vite.config.ts): a long press on its icon, or on a phone an icon of its own
// on the home screen, which a gesture (a double tap on the back, a button) can open. It opens the app at `/.record`,
// and recording starts at once: the browser asks for the microphone the first time only.

export const RECORD_ADDRESS = "/.record";

let opened = false;

/** At the start, before anything reads the address: whether the app was opened to record. It shows Home then. */
export function noteOpenedToRecord(): void {
  if (window.location.pathname !== RECORD_ADDRESS) return;
  window.history.replaceState(null, "", "/");
  opened = true;
}

/** Whether it was, once: the first to ask starts recording. */
export function takeOpenedToRecord(): boolean {
  const was = opened;
  opened = false;
  return was;
}
