import { goesOn } from "@/agents/thread-runs";
import type { AgentRun, Comment, InboxThread, Thread } from "@/api";
import { unescaped } from "@/lib/unescaped";
import { HOME } from "@/router";

/**
 * The inbox: every comment thread on every page in one place, sorted by what it needs.
 *
 * - **Needs you**: an agent or a guest wrote since the person last read it, an agent's ask failed,
 *   a guest's ask waits for their OK, a follow-up waits because its conversation went cold, or a
 *   suggestion waits to be accepted or rejected.
 * - **Working**: an agent is on it: queued, running, waiting for the plan's usage limit to reset, or going on
 *   after an answer the person has read.
 * - **Open**: nothing new, not resolved yet.
 * - **Resolved**: done (Pagefellow sends the latest few).
 */
export type Group = "needs-you" | "working" | "open" | "resolved";
const GROUPS: Group[] = ["needs-you", "working", "open", "resolved"];

/** Why a thread is where it is, in a few words (with an icon where it's shown). */
export type Reason =
  | { kind: "asks"; asker: string; guest: boolean } // an ask waits for the person's OK: a guest's, or one heard in a recording
  | { kind: "cold" } // a follow-up waits: its conversation went cold
  | { kind: "suggestion" }
  | { kind: "failed" }
  | { kind: "answered"; by: string; goesOn: boolean } // an agent wrote (and is still at it)
  | { kind: "wrote"; by: string } // a guest wrote
  | { kind: "queued" }
  | { kind: "running"; doing: string }
  | { kind: "limited"; resumes: string | null } // the plan's usage limit stopped it, until it resets
  | { kind: "open" }
  | { kind: "resolved" };

export interface Sorted {
  item: InboxThread;
  key: string; // the thread among all pages' (ids are only unique on their page)
  group: Group;
  reason: Reason;
  unread: boolean; // something came since the person last read it
  at: number; // its latest activity (ms)
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : -Infinity);

/** The person's own comment (not an agent's, not a guest's). */
export const isMine = (comment: Comment) => !comment.author.agent && !comment.author.guest;

const runTimes = (run: AgentRun) => [run.created, run.started, run.finished];

/** The newest time in a thread, as Pagefellow wrote it: its latest comment's, or a run's that moved later. */
export function lastActivity(thread: Thread): string {
  let latest = "";
  for (const at of [...thread.comments.map((c) => c.created), ...(thread.runs ?? []).flatMap(runTimes)]) {
    if (at && time(at) > time(latest)) latest = at;
  }
  return latest;
}

/** Up to when the person has seen the thread: their read mark, or their own latest comment (they saw what was before it). */
export function seenUpTo(item: InboxThread): number {
  const mine = item.thread.comments.filter(isMine).map((c) => time(c.created));
  return Math.max(time(item.read), ...mine);
}

/** What came since the person last saw the thread: others' comments, and failed asks. */
export function unseen(item: InboxThread): { comments: Comment[]; failed: AgentRun[] } {
  const seen = seenUpTo(item);
  return {
    comments: item.thread.comments.filter((c) => !isMine(c) && time(c.created) > seen),
    failed: (item.thread.runs ?? []).filter((r) => r.status === "failed" && time(r.finished) > seen),
  };
}

/** Whether marking it unread would show something as new: others wrote after the person's own last comment. */
export function canMarkUnread(thread: Thread): boolean {
  const mine = Math.max(...thread.comments.filter(isMine).map((c) => time(c.created)));
  return thread.comments.some((c) => !isMine(c) && time(c.created) > mine);
}

export const keyOf = (page: string, thread: string) => `${page}#${thread}`;

/** Where a thread belongs in the inbox, and why. */
export function sort(item: InboxThread): Sorted {
  const { thread } = item;
  const runs = thread.runs ?? [];
  const news = unseen(item);
  const unread = news.comments.length > 0 || news.failed.length > 0;
  const base = { item, key: keyOf(item.page, thread.id), unread, at: time(lastActivity(thread)) };
  const placed = (group: Group, reason: Reason): Sorted => ({ ...base, group, reason });
  if (thread.resolved) return placed("resolved", { kind: "resolved" });

  const waiting = runs.find((r) => r.status === "waiting");
  if (waiting) return placed("needs-you", { kind: "asks", asker: waiting.asker, guest: waiting.guest });
  if (runs.some((r) => r.status === "cold")) return placed("needs-you", { kind: "cold" });
  if (thread.suggestion && !thread.suggestion.outcome) return placed("needs-you", { kind: "suggestion" });
  const running = runs.find((r) => r.status === "running");
  if (running) return placed("working", { kind: "running", doing: running.activity });
  if (runs.some((r) => r.status === "queued")) return placed("working", { kind: "queued" });
  const limited = runs.find((r) => r.status === "limited");
  if (limited) return placed("working", { kind: "limited", resumes: limited.resumes ?? null });
  if (news.failed.length > 0) return placed("needs-you", { kind: "failed" });
  const last = news.comments.at(-1);
  const going = runs.find(goesOn);
  if (last?.author.agent) return placed("needs-you", { kind: "answered", by: last.author.name, goesOn: !!going });
  if (last) return placed("needs-you", { kind: "wrote", by: last.author.name });
  if (going) return placed("working", { kind: "running", doing: going.activity });
  return placed("open", { kind: "open" });
}

/** The inbox's threads in their groups, the latest activity first in each. */
export function grouped(items: InboxThread[]): Record<Group, Sorted[]> {
  const groups: Record<Group, Sorted[]> = { "needs-you": [], working: [], open: [], resolved: [] };
  for (const item of items) {
    const sorted = sort(item);
    groups[sorted.group].push(sorted);
  }
  for (const group of GROUPS) groups[group].sort((a, b) => b.at - a.at);
  return groups;
}

/** A comment's Markdown as one short line of plain text. */
export function excerpt(markdown: string, limit = 160): string {
  const plain = markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!?\[((?:\\.|[^\]\\])*)\]\([^)]*\)/g, (_, words: string) => unescaped(words))
    .replace(/(^#+\s+|^>\s?|^[-*]\s+|^\d+\.\s+)/gm, "")
    .replace(/\*|__|`/g, "") // emphasis and code marks (math stays as written)
    .replace(/\s+/g, " ")
    .trim();
  return plain.length <= limit ? plain : `${plain.slice(0, limit - 1).trimEnd()}…`;
}

// ---- Its addresses: `/.inbox`, and `/.inbox/<thread>/<page>` with a thread open ------------------

export const INBOX = ".inbox";

export type Opened = { page: string; thread: string } | null;

/** The inbox an app path shows (with the thread open, if any), or null: not the inbox. */
export function inboxOf(path: string): { open: Opened } | null {
  if (path !== INBOX && !path.startsWith(`${INBOX}/`)) return null;
  const [thread, ...page] = path.slice(INBOX.length + 1).split("/");
  return { open: thread ? { thread, page: page.join("/") || HOME } : null };
}

export const inboxPath = (open: Opened) => (open ? `${INBOX}/${open.thread}/${open.page}` : INBOX);

/** Whether two paths are the same page (a folder's address names its index page). */
export const samePage = (a: string, b: string) =>
  a === b || a === `${b}/index` || b === `${a}/index` || (a === HOME && b === "") || (b === HOME && a === "");
