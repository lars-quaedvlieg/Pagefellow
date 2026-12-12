import { describe, expect, it } from "vitest";
import type { RunStep, RunSteps } from "@/api";
import { BEFORE, clockOf, groupOf, minutesOf, rowsOf, totalsOf, withNow } from "./run-timeline";

const step = (
  id: string,
  kind: RunStep["kind"],
  start: number,
  end: number | null,
  parent: string | null = null,
  writing: number | null = null,
  failed = false,
): RunStep => ({ id, kind, label: id, start, end, parent, tokens: null, writing, failed });

// 0–30 thinking; three quick reads (two of files, then a page); a note; a helper (40–100) with two steps of its own; a 10-minute
// install (100–700); a call at the same time as it (110–130); a job left in the background; still going.
const data: RunSteps = {
  began: 0,
  last: 700,
  steps: [
    step("think", "thinking", 0, 30),
    step("r1", "files", 30, 30.5),
    step("r2", "files", 31, 31.4, null, null, true),
    step("r3", "pages", 32, 32.1),
    step("helper", "helper", 40, 100),
    step("h1", "web", 41, 60, "helper"),
    step("h2", "web", 61, 62, "helper"),
    step("install", "shell", 100, 700),
    step("page", "pages", 110, 130),
    step("job", "background", 690, null),
  ],
  notes: [{ at: 35, text: "Reading the paper first.", parent: null }],
};

describe("an ask's steps as rows", () => {
  it("a step a row, quick calls of one kind together, a note heading what came after it, a helper's steps under it", () => {
    const shown = (rows: ReturnType<typeof rowsOf>) =>
      rows.map((r) =>
        r.type === "note"
          ? `note:${r.note.text}`
          : r.type === "group"
            ? `${r.kind}:${r.steps.map((s) => s.id)}@${r.depth}`
            : `${r.step.id}@${r.depth}`,
      );
    // Closed: what came before its first note folds up under a heading of its own, and what came after the note under it.
    expect(shown(rowsOf(data, 720))).toEqual([`note:${BEFORE}`, "note:Reading the paper first."]);
    const opening = rowsOf(data, 720)[0];
    expect(opening.type === "note" && opening.section).toMatchObject({ before: true, rows: 3, calls: 3, failed: 1, start: 0, end: 35 });
    const chosen = new Map([[opening.type === "note" ? opening.section.key : "", true]]);
    expect(shown(rowsOf(data, 720, new Set(), { chosen }))).toEqual([
      `note:${BEFORE}`,
      "think@1",
      "files:r1,r2@1",
      "r3@1", // a quick call of another kind: a row of its own
      "note:Reading the paper first.",
    ]);
    // At work, its latest note is open: what it did since, under the note.
    expect(shown(rowsOf(data, 720, new Set(), { live: true }))).toEqual([
      `note:${BEFORE}`,
      "note:Reading the paper first.",
      "helper@1",
      "h1@2",
      "h2@2", // one quick step alone is just a step
      "install@1",
      "page@1",
      "job@1",
    ]);
    const note = rowsOf(data, 720).at(-1)!;
    // Under it: the helper, the install and the page call (not the helper's own, nor the job), from the note to now.
    expect(note.type === "note" && note.section).toMatchObject({ open: false, rows: 6, calls: 3, failed: 0, start: 35, end: 720 });
    expect(note.type === "note" && note.section.before).toBe(false);
    // Without notes, nothing to head: the steps as they are.
    expect(shown(rowsOf({ ...data, notes: [] }, 720)).slice(0, 4)).toEqual(["think@0", "files:r1,r2@0", "r3@0", "helper@0"]);
    expect(groupOf(data.steps.slice(1, 3))).toEqual({ calls: 2, first: "r1", failed: 1 });
  });

  it("notes fold: closed but the latest while it works, and as the person chose", () => {
    const run: RunSteps = {
      began: 0,
      last: 60,
      steps: [step("a", "shell", 1, 20), step("b", "shell", 21, 22, null, null, true), step("c", "web", 31, 50)],
      notes: [
        { at: 0.5, text: "First the build.", parent: null },
        { at: 30, text: "Now the docs.", parent: null, writing: 2 },
      ],
    };
    const heads = (rows: ReturnType<typeof rowsOf>) =>
      rows.filter((r) => r.type === "note").map((r) => (r.type === "note" ? [r.note.text, r.section.open, r.section.rows] : null));
    expect(heads(rowsOf(run, 60, new Set(), { live: true }))).toEqual([
      ["First the build.", false, 2],
      ["Now the docs.", true, 1],
    ]);
    const first = rowsOf(run, 60)[0]; // it wrote before it did anything: no heading for that
    expect(first.type === "note" && first.section).toMatchObject({ calls: 2, failed: 1, start: 0.5, end: 28 }); // to the next note's writing
    const key = first.type === "note" ? first.section.key : "";
    const chosen = new Map([[key, true]]);
    expect(rowsOf(run, 60, new Set(), { chosen }).map((r) => (r.type === "step" ? `${r.step.id}@${r.depth}` : r.type))).toEqual([
      "note",
      "a@1",
      "b@1",
      "note",
    ]);
    // Closed by the person, the latest stays closed while it works.
    const last = rowsOf(run, 60).at(-1)!;
    const closed = new Map([[last.type === "note" ? last.section.key : "", false]]);
    expect(heads(rowsOf(run, 60, new Set(), { live: true, chosen: closed }))).toEqual([
      ["First the build.", false, 2],
      ["Now the docs.", false, 1],
    ]);
  });

  it("where the time went: calls at the same time count once; the longest step", () => {
    const totals = totalsOf(data, 720);
    expect(totals.total).toBe(720);
    expect(totals.thinking).toBe(30);
    expect(totals.tools).toBeCloseTo(0.5 + 0.4 + 0.1 + 60 + 600); // the page call ran during the install
    expect(totals.longest).toEqual({ label: "install", seconds: 600 });
  });

  it("the model's writing goes with what it wrote; a short think between calls of one kind joins them, opened on a click", () => {
    const run: RunSteps = {
      began: 0,
      last: 120,
      steps: [
        step("wait", "model", 0, 2), // from the ask to its first token
        step("think", "thinking", 2, 6),
        step("read", "files", 7, 7.2, null, 1), // written in 1 s, ran 0.2 s
        step("wait2", "model", 7.2, 8),
        step("think2", "thinking", 8, 9),
        step("read2", "files", 9.5, 9.7),
        step("run", "shell", 10, 10.5),
        step("edit", "pages", 70, 71, null, 55), // a page written for most of a minute, saved in a second
        step("wait3", "model", 71, 72), // alone, short: only in the totals
      ],
      notes: [{ at: 110, text: "Done.", parent: null, writing: 38 }],
    };
    const names = (rows: ReturnType<typeof rowsOf>) =>
      rows.map((r) => (r.type === "note" ? "note" : r.type === "group" ? `group:${r.steps.map((s) => s.id)}` : `${r.step.id}@${r.depth}`));
    const opening = rowsOf(run, 120)[0];
    const chosen = new Map([[opening.type === "note" ? opening.section.key : "", true]]);
    expect(names(rowsOf(run, 120, new Set(), { chosen }))).toEqual([
      "note",
      "think@1",
      "group:read,think2,read2",
      "run@1",
      "edit@1",
      "note",
    ]);
    const group = rowsOf(run, 120, new Set(), { chosen })[2];
    expect(group.type === "group" && [group.kind, group.start, group.end]).toEqual(["files", 6, 9.7]); // from writing the first
    const key = group.type === "group" ? group.key : "";
    expect(names(rowsOf(run, 120, new Set([key]), { chosen }))).toEqual([
      "note",
      "think@1",
      "group:read,think2,read2",
      "read@2",
      "think2@2",
      "read2@2",
      "run@1",
      "edit@1",
      "note",
    ]);

    const totals = totalsOf(run, 120);
    expect([totals.thinking, totals.waiting, totals.writing]).toEqual([5, 3.8, 94]); // 1 + 55 + 38 written
    expect(totals.tools).toBeCloseTo(1.9);
    expect(totals.idle).toBeCloseTo(0.5 + 0.3 + 4.5 + 10); // between calls, before writing the edit, and after its answer
    expect(totals.total).toBe(120);
  });

  it("a think going on now is a step of its own until its log has it", () => {
    const run: RunSteps = { began: 0, last: 100, steps: [step("read", "files", 90, 100)], notes: [] };
    const since = new Date(100_000).toISOString();
    const now = withNow(run, { phase: "thinking", since, tokens: 4200 });
    expect(now.steps.at(-1)).toMatchObject({ id: "now", kind: "thinking", start: 100, end: null, tokens: 4200 });
    expect(totalsOf(now, 160).thinking).toBe(60);
    expect(withNow(run, { phase: "tool", since, tokens: null })).toBe(run); // a call shows as its own step
    const later = { ...run, steps: [...run.steps, step("think", "thinking", 100, 130)] };
    expect(withNow(later, { phase: "thinking", since, tokens: null })).toBe(later); // its steps went past it
    // A message another agent sent it isn't a step of its own past it: it's thinking about that message.
    const told = { ...run, notes: [{ at: 101, text: "Hold on.", parent: null, sender: "Pagefellow: Home" }] };
    expect(withNow(told, { phase: "thinking", since, tokens: null }).steps.at(-1)?.id).toBe("now");
  });

  it("times as people read them", () => {
    expect([clockOf(42), clockOf(460), clockOf(3725)]).toEqual(["42 s", "7:40", "1:02:05"]);
    expect([minutesOf(40), minutesOf(372), minutesOf(5400)]).toEqual(["40 s", "6 min", "1.5 h"]);
  });
});
