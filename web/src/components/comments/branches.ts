import type { Comment, Thread } from "@/api";

// A thread is a tree (`pagefellow.comments`): each reply follows a comment (`parent`), so replies can branch
// off an earlier step; a comment from before branching follows the one before it. A branch is a
// path from the first comment to a last one; Pagefellow shows one at a time.

/** The comment it follows (null: the thread's first). */
export function parentOf(thread: Thread, comment: Comment): string | null {
  if (comment.parent) return comment.parent;
  const at = thread.comments.findIndex((c) => c.id === comment.id);
  return at > 0 ? thread.comments[at - 1].id : null;
}

/** Each comment's replies, oldest first (the thread's first comment under null). */
export function childrenOf(thread: Thread): Map<string | null, Comment[]> {
  const children = new Map<string | null, Comment[]>();
  for (const comment of thread.comments) {
    const parent = parentOf(thread, comment);
    children.set(parent, [...(children.get(parent) ?? []), comment]);
  }
  return children;
}

/** The comments from the first to `id`. */
export function pathTo(thread: Thread, id: string): Comment[] {
  const byId = new Map(thread.comments.map((c) => [c.id, c]));
  const path: Comment[] = [];
  for (let at = byId.get(id); at && path.length <= thread.comments.length;) {
    path.push(at);
    const parent = parentOf(thread, at);
    at = parent ? byId.get(parent) : undefined;
  }
  return path.reverse();
}

/** Down from `id` to a last comment, taking the newest reply at each step. */
export function tipOf(thread: Thread, id: string, children = childrenOf(thread)): string {
  let at = id;
  for (let next = children.get(at)?.at(-1); next; next = children.get(at)?.at(-1)) at = next.id;
  return at;
}

/** How many branches the thread has (its last comments). */
export const branchCount = (thread: Thread) => {
  const children = childrenOf(thread);
  return thread.comments.filter((c) => !children.has(c.id)).length;
};

/** Where a branch splits on the way to a comment: that comment, its alternatives, and which one it is. */
export interface Fork {
  at: number; // its place on the path
  siblings: Comment[]; // the replies to the same comment, oldest first
  index: number;
}

export function forksOn(thread: Thread, path: Comment[], children = childrenOf(thread)): Fork[] {
  const forks: Fork[] = [];
  path.forEach((comment, at) => {
    const siblings = children.get(parentOf(thread, comment)) ?? [];
    if (siblings.length > 1) forks.push({ at, siblings, index: siblings.findIndex((s) => s.id === comment.id) });
  });
  return forks;
}

/** The latest comment under `id` (itself included): to tell where something newer is. */
export function latestUnder(thread: Thread, id: string, children = childrenOf(thread)): number {
  const byId = new Map(thread.comments.map((c) => [c.id, c]));
  let latest = Date.parse(byId.get(id)?.created ?? "");
  for (const child of children.get(id) ?? []) latest = Math.max(latest, latestUnder(thread, child.id, children));
  return latest;
}
