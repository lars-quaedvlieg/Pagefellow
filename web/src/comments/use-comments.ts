import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  type AgentChoice,
  changeRun,
  decideSuggestion,
  deleteComment,
  getComments,
  problemOf,
  replyTo,
  setResolved,
  startThread,
  type RunAction,
  type Thread,
  type ThreadOrigin,
} from "@/api";
import { movedOn } from "@/agents/thread-runs";
import { STATE } from "@/brand";
import { changed } from "@/changes";
import type { Anchor } from "@/editor/anchors";
import { useContentEvents } from "@/hooks/use-content-events";

export interface Comments {
  threads: Thread[];
  // agent: what an @agent in it runs with; origin: the agent's answer in another thread it goes on from
  start: (body: string, anchor: Anchor | null, agent?: AgentChoice | null, origin?: ThreadOrigin | null) => Promise<Thread | null>;
  // After `parent` (a branch from there; else the thread's latest): the new comment's id, or null (not sent).
  reply: (thread: string, body: string, agent?: AgentChoice | null, parent?: string | null) => Promise<string | null>;
  resolve: (thread: string, resolved: boolean) => void;
  decide: (thread: string, accept: boolean) => void; // a suggestion: accept (into the page) or reject
  remove: (thread: string, comment?: string) => void;
  run: (run: string, action: RunAction) => void; // an @agent ask: approve, decline, stop, try again
}

/**
 * The comment threads on a page, kept as Pagefellow has them while they're shown, and what can be
 * done with them. Every change reloads the threads from Pagefellow (it's the one place they're kept);
 * a failure says why in a notice.
 */
export function useComments(page: string | null): Comments {
  const [loaded, setLoaded] = useState<{ for: string; threads: Thread[] } | null>(null);

  // They can come back in another order than they were asked for: an older one never replaces a newer one.
  const asked = useRef(0);
  const shown = useRef(0);
  const reload = useCallback(() => {
    if (page === null) return;
    const turn = ++asked.current;
    getComments(page).then(
      (threads) => {
        if (turn < shown.current) return;
        shown.current = turn;
        setLoaded({ for: page, threads });
      },
      () => {}, // keep what's shown; the next change tries again
    );
  }, [page]);
  useEffect(reload, [reload]);

  const threads = loaded?.for === page ? loaded.threads : [];
  const working = threads.some((t) =>
    t.runs?.some((r) => r.status === "waiting" || r.status === "cold" || r.status === "queued" || r.status === "running"),
  );
  useContentEvents((changes) => {
    if (page === null) return;
    // An @agent ask on it that moved on comes with the change: nothing to load, unless something is on
    // its way that may be from before.
    const asks = changes?.asks.filter((ask) => ask.page === page) ?? [];
    if (asks.length > 0) setLoaded((was) => was && { ...was, threads: was.threads.map((thread) => movedOn(was.for, thread, asks)) });
    const older = asks.length > 0 && asked.current > shown.current;
    // Its comments changing is told as the page changing; an ask that runs on the other hub, as a change
    // in Pagefellow's database.
    if (older || changed(changes, page) || (working && changed(changes, STATE))) reload();
  });

  // Runs `change`; on success reloads and returns its result, on failure says why and returns null.
  const run = useCallback(
    async <T>(change: () => Promise<T>): Promise<T | null> => {
      try {
        const result = await change();
        reload();
        return result;
      } catch (error) {
        toast.error(problemOf(error));
        return null;
      }
    },
    [reload],
  );

  return {
    threads,
    start: (body, anchor, agent, origin) => run(() => startThread(page!, body, anchor, agent ?? null, origin ?? null)),
    reply: async (thread, body, agent, parent) =>
      (await run(() => replyTo(page!, thread, body, agent ?? null, parent ?? null)))?.comments.at(-1)?.id ?? null,
    resolve: (thread, resolved) => void run(() => setResolved(page!, thread, resolved)),
    // Decided, it's resolved (and hidden with the resolved ones): a notice says what happened.
    decide: (thread, accept) => {
      const by = threads.find((t) => t.id === thread)?.comments[0].author.name ?? "the";
      void run(() => decideSuggestion(page!, thread, accept)).then(
        (done) => done && toast.success(`${accept ? "Accepted" : "Rejected"} ${by}'s suggestion`),
      );
    },
    remove: (thread, comment) => void run(() => deleteComment(page!, thread, comment)),
    run: (id, action) => void run(() => changeRun(id, action)),
  };
}
