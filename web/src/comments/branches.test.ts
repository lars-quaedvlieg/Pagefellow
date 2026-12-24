import { describe, expect, it } from "vitest";
import type { AgentRun, Comment, Thread } from "@/api";
import { branchCount, childrenOf, forksOn, latestUnder, pathTo, tipOf } from "./branches";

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
const ids = (comments: Comment[]) => comments.map((x) => x.id);

describe("a thread as a tree", () => {
  it("old comments, without a parent, follow the one before them: one branch", () => {
    const old: Thread = { ...tree, comments: [c("a", 1), c("b", 2), c("c", 3)], runs: [] };
    expect(ids(pathTo(old, "c"))).toEqual(["a", "b", "c"]);
    expect(branchCount(old)).toBe(1);
  });

  it("a branch is the path to its last comment; the newest reply leads at each step", () => {
    expect(ids(pathTo(tree, "ans2"))).toEqual(["ask1", "ans1", "ask2", "ans2"]);
    expect(tipOf(tree, "ask1")).toBe("ans3"); // ask3 is ans1's newest reply
    expect(tipOf(tree, "ask2")).toBe("ans2");
    expect(branchCount(tree)).toBe(2);
    expect(ids(childrenOf(tree).get("ans1")!)).toEqual(["ask2", "ask3"]);
  });

  it("where a branch splits: the alternatives, and which one it is", () => {
    const [fork] = forksOn(tree, pathTo(tree, "ans2"));
    expect({ at: fork.at, siblings: ids(fork.siblings), index: fork.index }).toEqual({ at: 2, siblings: ["ask2", "ask3"], index: 0 });
    expect(latestUnder(tree, "ask3")).toBeGreaterThan(latestUnder(tree, "ask2")); // the other branch is newer
  });
});
