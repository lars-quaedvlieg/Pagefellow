import { expect, it } from "vitest";
import type { AgentRun, Comment, Thread } from "@/api";
import { atWork, besideAsk, choiceAt, goesOn, isLive, latestAsk, movedOn, reachable, runOfAnswer, steerOf } from "./thread-runs";

const ME = { name: "Sam", agent: false, guest: false };
const AGENT = { name: "Agent", agent: true, guest: false };
const at = (minute: number) => `2026-12-08T10:${String(minute).padStart(2, "0")}:00+00:00`;
const c = (id: string, minute: number, parent: string | null = null, extra: Partial<Comment> = {}): Comment => ({
  id,
  author: ME,
  created: at(minute),
  body: id,
  parent,
  ...extra,
});
const run = (id: string, comment: string, model: string): AgentRun => ({
  id,
  comment,
  asker: "Sam",
  guest: false,
  status: "answered",
  activity: "",
  fresh: false,
  read_only: false,
  model,
  effort: "high",
  session: `s-${id}`,
  created: at(0),
  started: null,
  finished: null,
  steers: [],
  helpers: 0,
  listens: false,
});

// ask1 → ans1 → ask2 → ans2, and from ans1 a second branch: ask3 → ans3 (made last).
const tree: Thread = {
  id: "t",
  anchor: null,
  resolved: false,
  comments: [
    c("ask1", 1),
    c("ans1", 2, "ask1", { author: AGENT, run: "r1" }),
    c("ask2", 3, "ans1"),
    c("ans2", 4, "ask2", { author: AGENT, run: "r2" }),
    c("ask3", 5, "ans1"),
    c("ans3", 6, "ask3", { author: AGENT, run: "r3" }),
  ],
  runs: [run("r1", "ask1", "claude-opus-5-6"), run("r2", "ask2", "claude-sonnet-5-5"), run("r3", "ask3", "claude-haiku-5-5")],
  continued: [],
};

it("another ask goes beside the one that still waits for its answer, not under it", () => {
  const ids = (path: string[], runs: AgentRun[]) => {
    const found = besideAsk(
      { ...tree, runs },
      path.map((id) => tree.comments.find((x) => x.id === id)!),
    );
    return found && [found.ask.id, found.after.id];
  };
  const [r1, r2] = tree.runs!;
  const running = { ...r2, status: "running" as const };
  expect(ids(["ask1", "ans1", "ask2"], [r1, running])).toEqual(["ask2", "ans1"]);
  expect(ids(["ask1", "ans1", "ask2"], [r1, { ...r2, status: "queued" }])).toEqual(["ask2", "ans1"]);
  expect(ids(["ask1", "ans1", "ask3"], [r1, running])).toBeNull(); // it waits on another branch
  expect(ids(["ask1"], [{ ...r1, status: "running" }])).toEqual(["ask1", "ask1"]); // nothing above a thread's first
  // Answered (also if its agent goes on with a job), held for the person, or stopped: a reply goes at the end.
  for (const status of ["answered", "cold", "waiting", "stopped", "failed"] as const)
    expect(ids(["ask1", "ans1", "ask2"], [r1, { ...r2, status, phase: "waiting" }])).toBeNull();
});

it("an ask that moved on is shown as it is now, in its own thread; a new one is added", () => {
  const asks = [
    {
      page: "p",
      thread: "t",
      run: { ...run("r2", "ask2", "claude-sonnet-5-5"), status: "running" as const, activity: "Reading the page" },
    },
    { page: "p", thread: "t", run: run("r4", "ask4", "claude-opus-5-6") },
  ];
  expect(movedOn("p", tree, asks).runs.map((r) => [r.id, r.status, r.activity])).toEqual([
    ["r1", "answered", ""],
    ["r2", "running", "Reading the page"], // where it was
    ["r3", "answered", ""],
    ["r4", "answered", ""],
  ]);
  expect(movedOn("q", tree, asks)).toBe(tree); // a thread's id is only its own on its page
  expect(movedOn("p", { ...tree, id: "t2" }, asks).runs).toEqual(tree.runs);
});

it("an agent may go on after its answer: waiting for a job it left running, or at work again", () => {
  const answered = run("r1", "ask1", "claude-opus-5-6");
  expect([goesOn(answered), isLive(answered)]).toEqual([false, false]);
  for (const phase of ["waiting", "thinking", "writing", "tool"] as const) {
    expect([goesOn({ ...answered, phase }), isLive({ ...answered, phase })]).toEqual([true, true]);
  }
  const running = { ...answered, status: "running" as const, phase: "tool" as const };
  expect([goesOn(running), isLive(running)]).toEqual([false, true]);
});

it("an ask runs with what the answer it follows ran with, its MCP servers too", () => {
  // Runs from before servers could be chosen say none (null): what the ask then gets is the default's (`withServers`).
  expect(choiceAt(tree, "ans2")).toEqual({ model: "claude-sonnet-5-5", effort: "high", servers: null, read_only: false });
  expect(choiceAt(tree, "ans1")).toEqual({ model: "claude-opus-5-6", effort: "high", servers: null, read_only: false }); // a branch from step one
  expect(choiceAt(tree, "ask1")).toEqual({ model: "claude-opus-5-6", effort: "high", servers: null, read_only: false }); // its own ask, answered or not
  const mail = { servers: ["claude.ai Gmail"], read_only: true };
  const withMail = { ...tree, runs: tree.runs!.map((r) => (r.id === "r2" ? { ...r, ...mail } : r)) };
  expect(choiceAt(withMail, "ans2")).toMatchObject(mail); // and still only to read with
  expect(choiceAt({ ...tree, runs: [] }, "ans2")).toBeNull(); // nothing asked of an agent above it
  const ran = { model: "claude-haiku-5-5", effort: "low" as const, servers: ["garmin"], read_only: true };
  const origin = { page: "p", thread: "t0", comment: "c0", run: "r0", ...ran };
  expect(choiceAt({ ...tree, runs: [], origin }, "ans2")).toEqual(ran); // where it goes on from
});

it("an answer can be continued elsewhere if its run answered with a conversation", () => {
  expect(runOfAnswer(tree, "ans2")?.id).toBe("r2");
  expect(runOfAnswer(tree, "ask2")).toBeNull(); // not an agent's
  expect(runOfAnswer({ ...tree, runs: tree.runs.map((r) => ({ ...r, session: null })) }, "ans2")).toBeNull();
  const before = { ...tree, comments: tree.comments.map((x) => ({ ...x, run: null })) }; // answers that didn't name their run
  expect(runOfAnswer(before, "ans3")?.id).toBe("r3");
});

it("a reply that reached an agent at work says which run, and whether it was taken in", () => {
  const [r1, r2] = tree.runs!;
  const working = { ...r2, status: "running" as const, steers: [{ comment: "ans2", taken: null }] };
  const thread = { ...tree, runs: [{ ...r1, steers: [{ comment: "ask2", taken: at(4) }] }, working] };
  expect(steerOf(thread, "ask2")).toEqual({ run: thread.runs[0], taken: at(4) });
  expect(steerOf(thread, "ans2")).toEqual({ run: working, taken: null });
  expect(steerOf(thread, "ask1")).toBeNull();
  expect([atWork(working), atWork(r1), atWork({ ...r1, status: "queued" }), atWork({ ...r1, status: "waiting" })]).toEqual([
    true,
    false,
    true,
    false,
  ]);
});

it("of two asks at work on one branch, the latest is the one a reply reaches", () => {
  const runs = tree.runs!.map((r) => ({ ...r, status: "running" as const }));
  const path = ["ask1", "ans1", "ask2"].map((id) => tree.comments.find((x) => x.id === id)!);
  expect(besideAsk({ ...tree, runs }, path)?.ask.id).toBe("ask2");
});

it("one agent per branch: once it has answered, a reply still reaches it while it goes on, and asks nothing beside it", () => {
  const path = ["ask1", "ans1", "ask2", "ans2"].map((id) => tree.comments.find((x) => x.id === id)!);
  const [r1, r2] = tree.runs!;
  const goingOn = { ...r2, phase: "waiting" as const, listens: true }; // answered, a job of its own left running
  const ended = { ...r2, phase: "waiting" as const, listens: false }; // its input ended (before this was built, say)
  expect([reachable(goingOn), reachable(ended), reachable({ ...r2, status: "running" as const }), reachable(r1)]).toEqual([
    true,
    false,
    true,
    false,
  ]);
  expect(besideAsk({ ...tree, runs: [r1, goingOn] }, path, true)).toEqual({ ask: path[2], after: path[1], answered: true });
  expect(besideAsk({ ...tree, runs: [r1, goingOn] }, path)).toBeNull(); // a program that takes no messages: nothing to reach
  expect(besideAsk({ ...tree, runs: [r1, ended] }, path, true)).toBeNull(); // a later ask is a run of its own
  // What it was asked last on the branch: its ask, or the latest reply that reached it.
  expect(latestAsk(goingOn, path)?.id).toBe("ask2");
  expect(latestAsk({ ...goingOn, steers: [{ comment: "ans2", taken: null }] }, path)?.id).toBe("ans2");
  expect(latestAsk({ ...goingOn, steers: [{ comment: "ask3", taken: null }] }, path)?.id).toBe("ask2"); // on another branch
  const before = { ...goingOn, status: "running" as const, steers: [{ comment: "ans2", taken: null }] }; // not answered yet
  expect(latestAsk(before, path)?.id).toBe("ask2"); // still on its ask, which the reply only adds to
});
