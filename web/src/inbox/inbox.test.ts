import { describe, expect, it } from "vitest";
import type { AgentRun, Comment, InboxThread } from "@/api";
import { canMarkUnread, excerpt, grouped, inboxOf, inboxPath, lastActivity, samePage, sort } from "./inbox";

const ME = { name: "Sam", agent: false, guest: false };
const AGENT = { name: "agent", agent: true, guest: false };
const ADA = { name: "ada@example.com", agent: false, guest: true };

const at = (minute: number) => `2026-12-08T10:${String(minute).padStart(2, "0")}:00+00:00`;
const comment = (id: string, author: Comment["author"], minute: number, body = "…"): Comment => ({ id, author, created: at(minute), body });
const run = (status: AgentRun["status"], minute: number, extra: Partial<AgentRun> = {}): AgentRun => ({
  id: `r${minute}`,
  comment: "c1",
  asker: "Sam",
  guest: false,
  status,
  activity: "",
  fresh: false,
  read_only: false,
  model: null,
  effort: null,
  session: null,
  created: at(minute),
  started: null,
  finished: null,
  steers: [],
  helpers: 0,
  listens: false,
  ...extra,
});
const item = (
  comments: Comment[],
  { runs = [] as AgentRun[], read = null as string | null, resolved = false, page = "notes/a" } = {},
): InboxThread => ({
  page,
  title: "A",
  icon: null,
  read,
  version: "v1",
  thread: { id: "t1", anchor: null, resolved, comments, runs, continued: [] },
});

describe("where a thread goes", () => {
  it("an agent's answer needs the person until they read it", () => {
    const answered = item([comment("c1", ME, 1, "@agent go"), comment("c2", AGENT, 3)], {
      runs: [run("answered", 1, { finished: at(3) })],
    });
    expect(sort(answered)).toMatchObject({ group: "needs-you", reason: { kind: "answered", by: "agent", goesOn: false }, unread: true });
    expect(sort({ ...answered, read: at(3) })).toMatchObject({ group: "open", unread: false });
  });

  it("an agent that goes on after its answer: the answer needs the person, then it's at work", () => {
    const building = { finished: at(3), phase: "tool" as const, since: at(4), activity: "Running: Build the app" };
    const goingOn = item([comment("c1", ME, 1, "@agent go"), comment("c2", AGENT, 3)], { runs: [run("answered", 1, building)] });
    expect(sort(goingOn)).toMatchObject({ group: "needs-you", reason: { kind: "answered", goesOn: true }, unread: true });
    expect(sort({ ...goingOn, read: at(3) })).toMatchObject({
      group: "working",
      reason: { kind: "running", doing: "Running: Build the app" },
      unread: false,
    });
    const later = [...goingOn.thread.comments, comment("c3", ME, 5, "@agent and?"), comment("c4", AGENT, 6)];
    const runs = [...goingOn.thread.runs, run("answered", 5, { finished: at(6) })]; // a later ask's, done
    expect(sort(item(later, { runs, read: at(6) })).group).toBe("working");
  });

  it("the person's own reply counts as having read what came before it", () => {
    const replied = item([comment("c1", AGENT, 1), comment("c2", ME, 2)]);
    expect(sort(replied)).toMatchObject({ group: "open", unread: false });
  });

  it("a guest's comment, and a guest's ask held for an OK", () => {
    expect(sort(item([comment("c1", ADA, 1)])).reason).toEqual({ kind: "wrote", by: "ada@example.com" });
    const held = item([comment("c1", ADA, 1, "@agent explain")], {
      runs: [run("waiting", 1, { asker: "ada@example.com", guest: true })],
      read: at(5),
    });
    expect(sort(held)).toMatchObject({ group: "needs-you", reason: { kind: "asks", asker: "ada@example.com", guest: true } });
  });

  it("an ask heard in the person's recording, held for their OK", () => {
    const heard = item([comment("c1", ME, 1, "@agent look it up")], { runs: [run("waiting", 1)], read: at(5) });
    expect(sort(heard)).toMatchObject({ group: "needs-you", reason: { kind: "asks", guest: false } });
  });

  it("a run the usage limit stopped is still at work", () => {
    const limited = run("limited", 1, { resumes: "2026-12-08T13:50:00+00:00" });
    expect(sort(item([comment("c1", ME, 1, "@agent go")], { runs: [limited], read: at(5) }))).toMatchObject({
      group: "working",
      reason: { kind: "limited", resumes: "2026-12-08T13:50:00+00:00" },
    });
  });

  it("an agent at work, then failed (until it's seen)", () => {
    const asked = [comment("c1", ME, 1, "@agent go")];
    expect(sort(item(asked, { runs: [run("running", 1, { activity: "Reading the page" })] }))).toMatchObject({
      group: "working",
      reason: { kind: "running", doing: "Reading the page" },
    });
    const failed = item(asked, { runs: [run("failed", 1, { finished: at(4) })] });
    expect(sort(failed)).toMatchObject({ group: "needs-you", reason: { kind: "failed" } });
    expect(sort({ ...failed, read: at(4) }).group).toBe("open");
  });

  it("a suggestion waits for a decision; resolved threads are done", () => {
    const suggested = item([comment("c1", AGENT, 1)], { read: at(9) });
    suggested.thread.suggestion = { original: "a", replacement: "b", outcome: null };
    expect(sort(suggested).reason).toEqual({ kind: "suggestion" });
    expect(sort(item([comment("c1", AGENT, 1)], { resolved: true })).group).toBe("resolved");
  });

  it("each group with its latest activity first", () => {
    const older = item([comment("c1", AGENT, 1)], { page: "old" });
    const newer = item([comment("c1", AGENT, 7)], { page: "new" });
    expect(grouped([older, newer])["needs-you"].map((s) => s.item.page)).toEqual(["new", "old"]);
  });
});

it("marking unread is offered only where others wrote after the person's last word", () => {
  expect(canMarkUnread(item([comment("c1", ME, 1), comment("c2", AGENT, 2)]).thread)).toBe(true);
  expect(canMarkUnread(item([comment("c1", AGENT, 1), comment("c2", ME, 2)]).thread)).toBe(false);
});

it("a thread's latest activity is its last comment or a run that moved later", () => {
  const thread = item([comment("c1", ME, 1)], {
    runs: [run("failed", 1, { started: at(2), finished: "2026-12-08T10:05:30.250+00:00" })],
  }).thread;
  expect(lastActivity(thread)).toBe("2026-12-08T10:05:30.250+00:00");
});

it("a comment as one line of plain text", () => {
  expect(excerpt("**Fixed** the [sign](/notes/a).\n\n```py\nx = 1\n```\n- and `this`")).toBe("Fixed the sign. and this");
  expect(excerpt("Like this?\n\n![hers](/.files/hers-1a.png)\n![Sizes \\[EU\\].pdf](/.files/sizes-2b.pdf)")).toBe(
    "Like this? hers Sizes [EU].pdf",
  );
  expect(excerpt("a".repeat(200), 10)).toBe(`${"a".repeat(9)}…`);
  expect(excerpt("past *latent* frames, $z_t$")).toBe("past latent frames, $z_t$");
});

it("the inbox's addresses", () => {
  expect(inboxOf(".inbox")).toEqual({ open: null });
  expect(inboxOf(".inbox/Ab_3-x/notes/fourier")).toEqual({ open: { thread: "Ab_3-x", page: "notes/fourier" } });
  expect(inboxOf(".inbox/Ab_3-x")).toEqual({ open: { thread: "Ab_3-x", page: "index" } });
  expect(inboxOf("notes/.inbox")).toBeNull();
  expect(inboxPath({ thread: "t", page: "notes/a" })).toBe(".inbox/t/notes/a");
  expect(samePage("notes/index", "notes")).toBe(true);
  expect(samePage("notes/a", "notes")).toBe(false);
});
