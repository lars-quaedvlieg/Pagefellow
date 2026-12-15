import type { Version } from "@/api";

/** The page as it is, while its latest changes wait to be recorded (the history's own name for it). */
export const NOW = "now";

/** What a version's change did, in words. */
export function changeLabel(version: Version): string {
  if (version.restored) return "Restored an earlier version";
  if (version.change === "created") return "Created";
  if (version.change === "moved")
    return version.moved_from?.startsWith(".trash/") ? "Restored from the trash" : `Moved from ${version.moved_from}`;
  return "Edited";
}

const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const formatTime = (at: string) => time.format(new Date(at));
export const formatWhen = (at: string) => `${date.format(new Date(at))}, ${formatTime(at)}`;

/** "Today", "Yesterday", or the date. */
export function dayOf(at: string, now: Date = new Date()): string {
  const day = new Date(at).toDateString();
  if (day === now.toDateString()) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return day === yesterday.toDateString() ? "Yesterday" : date.format(new Date(at));
}

/** Who wrote a page, by its history: only agents ("generated"), agents and a person ("assisted"), or no agent at all (null). */
export function aiRole(versions: Version[]): "generated" | "assisted" | null {
  const agents = versions.some((v) => v.author.agent);
  if (!agents) return null;
  return versions.every((v) => v.author.agent) ? "generated" : "assisted";
}

/** A version's change as a verb, for a byline: "edited", "created", "moved", "restored a version". */
export function changeVerb(version: Version): string {
  if (version.restored) return "restored a version";
  return version.change;
}
