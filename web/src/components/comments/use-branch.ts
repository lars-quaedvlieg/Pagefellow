import { useMemo, useState } from "react";
import { besideAsk } from "@/agents/thread-runs";
import type { Comment, Thread } from "@/api";
import { childrenOf, type Fork, forksOn, latestUnder, pathTo, tipOf } from "./branches";
import { showBranch, useShownBranch } from "./shown-branch";

/** Where the branch shown splits: also when each alternative's branch was last written in, and whether another's is newer. */
export type ShownFork = Fork & { latest: number[]; newer: boolean };

export interface Branch {
  path: Comment[]; // the branch shown: from the first comment to a last one
  tip: string | null; // its last comment
  forks: Map<string, ShownFork>; // comments with alternatives
  show: (comment: string) => void; // show the branch through this comment (its newest continuation)
  from: Comment | null; // where a reply starts a new branch (null: it goes on at the tip)
  branchFrom: (comment: string | null) => void;
  // An ask above still waits for its answer (or goes on after it) and its agent takes messages: a reply asking
  // @agent at the end reaches it (`ask`). `apart`: ask beside it instead (null: nothing above it to branch from,
  // or it has answered: one agent per branch, so another ask starts from an answer, "Branch from here").
  steering: { ask: Comment; apart: (() => void) | null } | null;
  // An ask above still waits for its answer: another one starts a branch beside it, after this comment
  // (null: none waits, it takes the reply, or the reply's place was chosen). `atEnd`: at the end of this branch after all.
  beside: { after: Comment; atEnd: (() => void) | null } | null;
  parentOf: (asks: boolean) => string | null; // what a reply follows; asks: it asks @agent
  followed: (comment: string) => void; // a reply was posted: show its branch
}

/**
 * Which branch of a thread shows, and where a reply goes. Until the person picks a branch (or
 * replies), the one with the latest comment; once they have, that one, as it grows, also when the
 * thread is opened again or the app reloads (on this device: `shown-branch.ts`). A reply goes at
 * its end, unless they chose an answer to branch from, or it asks @agent while an ask there still
 * waits for its answer: then it reaches that ask's agent (`steers`: its program takes messages, and
 * the asker's asks run without waiting for an OK), unless they ask apart; else it goes beside.
 */
export function useBranch(thread: Thread, steers = false): Branch {
  const through = useShownBranch(thread.id);
  const setThrough = (comment: string) => showBranch(thread.id, comment);
  const [fromId, setFromId] = useState<string | null>(null);
  const [below, setBelow] = useState<string | null>(null); // the waiting ask the person wants the next one under
  const [apart, setApart] = useState<string | null>(null); // the ask at work the person wants the next one beside
  const children = useMemo(() => childrenOf(thread), [thread]);
  const has = (id: string | null) => !!id && thread.comments.some((c) => c.id === id);
  const tip = has(through) ? tipOf(thread, through!, children) : (thread.comments.at(-1)?.id ?? null);
  const path = useMemo(() => (tip ? pathTo(thread, tip) : []), [thread, tip]);
  const forks = useMemo(() => {
    const found = new Map<string, ShownFork>();
    for (const fork of forksOn(thread, path, children)) {
      const latest = fork.siblings.map((s) => latestUnder(thread, s.id, children));
      const newer = latest.some((at, i) => i !== fork.index && at > latest[fork.index]);
      found.set(path[fork.at].id, { ...fork, latest, newer });
    }
    return found;
  }, [thread, path, children]);
  const from = has(fromId) && fromId !== tip ? thread.comments.find((c) => c.id === fromId)! : null;
  const waiting = from ? null : besideAsk(thread, path, steers);
  // The thread's first: beside it is all there is. Answered, going on: none beside it on this branch.
  const alone = !!waiting && (waiting.after === waiting.ask || waiting.answered);
  const steered = waiting && steers && waiting.ask.id !== apart ? waiting : null;
  const beside = waiting && !steered && waiting.ask.id !== below ? waiting : null;
  return {
    path,
    tip,
    forks,
    show: (comment) => {
      setThrough(comment);
      setFromId(null);
    },
    from,
    branchFrom: setFromId,
    steering: steered && { ask: steered.ask, apart: alone ? null : () => setApart(steered.ask.id) },
    beside: beside && {
      after: beside.after,
      atEnd: steers ? () => setApart(null) : alone ? null : () => setBelow(beside.ask.id),
    },
    parentOf: (asks) => from?.id ?? (asks && beside ? beside.after.id : tip),
    followed: (comment) => {
      setThrough(comment);
      setFromId(null);
    },
  };
}
