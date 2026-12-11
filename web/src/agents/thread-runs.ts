import type { AgentAsk, AgentChoice, AgentRun, Comment, Thread } from "@/api";
import { pathTo } from "@/components/comments/branches";

// A thread's asks of @agent: how far they are as Pagefellow tells of it, and what they mean for its
// comments: what a follow-up runs with, and which answers can be gone on from.

/** A thread on `page` with the asks of its that moved on, as they are now (a new one added); none did: itself. */
export function movedOn(page: string, thread: Thread, asks: AgentAsk[]): Thread {
  const moved = asks.filter((ask) => ask.page === page && ask.thread === thread.id).map((ask) => ask.run);
  if (moved.length === 0) return thread;
  return { ...thread, runs: [...new Map([...(thread.runs ?? []), ...moved].map((run) => [run.id, run])).values()] };
}

/** Whether an ask's agent goes on after its answer: a job it left running, or the turn it takes once that's done. */
export const goesOn = (run: AgentRun) => run.status === "answered" && !!run.phase;

/** Whether an ask's agent is at work. */
export const isLive = (run: AgentRun) => run.status === "running" || goesOn(run);

/** Whether an ask still waits for its answer (queued, or running): a reply asking @agent on its branch reaches its agent, where it takes messages. */
export const atWork = (run: AgentRun) => run.status === "queued" || run.status === "running";

/** The run a reply reached while it worked (it asked @agent below an ask at work), and when its agent took it in. Null: not such a reply. */
export function steerOf(thread: Thread, comment: string): { run: AgentRun; taken: string | null } | null {
  for (const run of thread.runs ?? []) {
    const steer = (run.steers ?? []).find((s) => s.comment === comment);
    if (steer) return { run, taken: steer.taken ?? null };
  }
  return null;
}

/**
 * The ask on the branch shown (`path`) that still waits for its answer (`ask`), if any (the latest),
 * and where another ask goes that's apart from it: beside it, after the comment it follows (`after`), so
 * each has a branch of its own and goes on from what was answered before both. The thread's first
 * comment follows nothing: then it's after that one, whose answer Pagefellow puts beside the new ask
 * (`worker._answer`). Where its program takes messages, a reply at the end reaches it instead.
 */
export function besideAsk(thread: Thread, path: Comment[]): { ask: Comment; after: Comment } | null {
  const waits = new Set((thread.runs ?? []).filter(atWork).map((r) => r.comment));
  let at = path.length - 1;
  while (at >= 0 && !waits.has(path[at].id)) at--;
  return at === -1 ? null : { ask: path[at], after: path[Math.max(at - 1, 0)] };
}

/**
 * What an ask after `id` runs with unless chosen (as Pagefellow decides, `runs._choice_above`): what
 * the nearest ask or answer above it on its branch ran with. A model's cache is its own: a follow-up
 * keeps it.
 */
export function choiceAt(thread: Thread, id: string): AgentChoice | null {
  const runs = thread.runs ?? [];
  const path = pathTo(thread, id);
  for (let at = path.length - 1; at >= 0; at--) {
    const comment = path[at];
    const run = runs.find((r) => r.id === comment.run) ?? runs.filter((r) => r.comment === comment.id).at(-1);
    if (run?.model && run.effort) return { model: run.model, effort: run.effort };
  }
  // Nothing asked here yet: what the answer in another thread it goes on from ran with.
  const origin = thread.origin;
  return origin?.model && origin.effort ? { model: origin.model, effort: origin.effort } : null;
}

/**
 * The run whose answer `id` is (answered, with a conversation to go on from), as Pagefellow finds it
 * (`runs._latest_answer`): the one it names, or, from before answers named theirs, the latest
 * ask above it. Null: not an agent's answer that can be continued.
 */
export function runOfAnswer(thread: Thread, id: string): AgentRun | null {
  const path = pathTo(thread, id);
  const answer = path.at(-1);
  if (!answer?.author.agent) return null;
  const done = (thread.runs ?? []).filter((r) => r.status === "answered" && r.session);
  if (answer.run) return done.find((r) => r.id === answer.run) ?? null;
  const asks = new Set(path.slice(0, -1).map((c) => c.id));
  return done.filter((r) => asks.has(r.comment)).at(-1) ?? null;
}
