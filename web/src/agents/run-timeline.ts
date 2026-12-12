import type { AgentRun, RunNote, RunStep, RunSteps } from "@/api";

// An ask's steps on a clock (`pagefellow.agents.steps`), made into rows to read: a step a row (a helper's steps
// under it), quick calls of one kind one after another together in one row ("Shell · 8 calls"; opened,
// they show). The agent's notes ("Now the tests.") are headings: what it did after one folds up under it,
// so read down, they tell how it got on. A call's row says how long it ran; how long the model wrote it
// shows when it's long.

const QUICK = 10; // s: calls shorter than this, of one kind one after another, share a row
export const SLOW = 120; // s: a step going on longer than this is called out
export const WRITING_SHOWN = 5; // s: writing a call or a note for this long is said on its row

const MODELS: RunStep["kind"][] = ["thinking", "model", "writing"]; // the model's own time, not a call
const isCall = (step: RunStep) => !MODELS.includes(step.kind) && step.kind !== "background";

/** What a note heads: the steps after it, up to the next note. */
export type Section = {
  key: string;
  open: boolean; // its rows show, and its note whole
  rows: number; // rows under it, when open
  calls: number;
  failed: number;
  start: number; // from the model writing the note…
  end: number; // …to the next note, or its last step
  before: boolean; // what came before its first note: headed by `BEFORE`, not by a note
};

export const BEFORE = "Before its first note";

export type Row =
  | { type: "step"; step: RunStep; depth: number }
  | { type: "group"; key: string; kind: RunStep["kind"]; steps: RunStep[]; start: number; end: number; depth: number }
  | { type: "note"; note: RunNote; depth: number; section: Section };

/** How the sections are folded: closed, but for the latest while the run is at work, unless the person chose. */
export type Folding = { live?: boolean; chosen?: ReadonlyMap<string, boolean> };

/** When a step began, the model writing it included. */
export const startOf = (step: RunStep) => step.start - (step.writing ?? 0);
const ranFor = (step: RunStep, now: number) => (step.end ?? now) - step.start;
const lengthOf = (step: RunStep, now: number) => (step.end ?? now) - startOf(step);

/**
 * The rows to show, in the order things happened; `open` quick rows (by key) show their steps under them, and
 * an open section (`folding`) its rows.
 */
export function rowsOf(data: RunSteps, now: number, open: ReadonlySet<string> = new Set(), folding: Folding = {}): Row[] {
  const { live = false, chosen = new Map<string, boolean>() } = folding;
  const under = (parent: string | null, depth: number): Row[] => {
    const items = [
      ...data.notes.filter((n) => n.parent === parent).map((note) => ({ at: note.at - (note.writing ?? 0), note })),
      ...data.steps.filter((s) => s.parent === parent).map((step) => ({ at: startOf(step), step })),
    ].sort((a, b) => a.at - b.at); // a note before the call it was written just before
    // What came before its first note is a section too (its first look around, often long), headed by no note.
    const sections: { note: RunNote | null; steps: RunStep[]; rows: Row[] }[] = [{ note: null, steps: [], rows: [] }];
    const current = () => sections.at(-1)!;
    const at = depth + 1; // a section's rows are under its note
    let quick: RunStep[] = [];
    const flush = () => {
      for (const steps of byKind(quick)) {
        if (steps.length === 1) {
          current().rows.push({ type: "step", step: steps[0], depth: at });
          continue;
        }
        const key = `group-${steps[0].id}`;
        const end = Math.max(...steps.map((q) => q.end ?? now));
        current().rows.push({ type: "group", key, kind: steps[0].kind, steps, start: startOf(steps[0]), end, depth: at });
        if (open.has(key)) current().rows.push(...steps.map((step) => ({ type: "step" as const, step, depth: at + 1 })));
      }
      quick = [];
    };
    for (const item of items) {
      if ("note" in item) {
        flush();
        sections.push({ note: item.note, steps: [], rows: [] });
        continue;
      }
      const step = item.step;
      current().steps.push(step);
      if (step.end !== null && lengthOf(step, now) < QUICK && step.kind !== "helper") {
        quick.push(step);
        continue;
      }
      flush();
      current().rows.push({ type: "step", step, depth: at });
      if (step.kind === "helper") current().rows.push(...under(step.id, at + 1));
    }
    flush();
    // No notes: nothing to head, the steps as they are.
    if (sections.length === 1) return sections[0].rows.map((row) => ({ ...row, depth: row.depth - 1 }));
    const startOfNote = (note: RunNote) => note.at - (note.writing ?? 0);
    const rows: Row[] = [];
    sections.forEach(({ note, steps, rows: inside }, i) => {
      if (!note && !inside.length) return; // it wrote first
      const next = sections[i + 1];
      const start = note ? startOfNote(note) : (items[0]?.at ?? now);
      const end = next?.note ? startOfNote(next.note) : Math.max(note?.at ?? start, ...steps.map((s) => s.end ?? now));
      const key = `section-${parent ?? ""}-${note ? note.at : "before"}`;
      const isOpen = chosen.get(key) ?? (live && !next);
      const calls = steps.filter(isCall);
      const failed = calls.filter((s) => s.failed).length;
      const section = { key, open: isOpen, rows: inside.length, calls: calls.length, failed, start, end, before: !note };
      rows.push({ type: "note", note: note ?? { at: start, text: BEFORE, parent, writing: null }, depth, section });
      if (isOpen) rows.push(...inside);
    });
    return rows;
  };
  return under(null, 0);
}

/**
 * Quick steps one after another, as rows: calls of one kind together, with the short thinks between
 * them (Claude thinks between most calls); any other step alone. Short waits for the model: only in the totals.
 */
function byKind(quick: RunStep[]): RunStep[][] {
  const groups: RunStep[][] = [];
  let calls: RunStep[] | null = null; // the group the next call of its kind joins
  let between: RunStep[] = []; // steps since that group's last call
  for (const step of quick) {
    if (step.kind === "model") continue;
    if (!isCall(step)) between.push(step);
    else if (calls && calls[0].kind === step.kind) {
      calls.push(...between, step);
      between = [];
    } else {
      groups.push(...between.map((s) => [s]));
      between = [];
      calls = [step];
      groups.push(calls);
    }
  }
  groups.push(...between.map((s) => [s]));
  return groups;
}

/** What a group of calls did: how many, the first, how many failed. */
export function groupOf(steps: RunStep[]) {
  const calls = steps.filter(isCall);
  return { calls: calls.length, first: calls[0]?.label ?? "", failed: calls.filter((s) => s.failed).length };
}

/**
 * The run with what it's doing now as a step of its own, still going: a think or the writing of what
 * comes of it isn't in its log until it ends. Not when the steps already went past it (the run's
 * phase reached the page before its steps did, or after).
 */
export function withNow(data: RunSteps, run: Pick<AgentRun, "phase" | "since" | "tokens">): RunSteps {
  if ((run.phase !== "thinking" && run.phase !== "writing") || !run.since) return data;
  const start = Date.parse(run.since) / 1000; // to the second
  const past = (at: number | null) => at === null || at > start + 1;
  const main = data.steps.filter((s) => s.parent === null && s.kind !== "background");
  const mine = data.notes.filter((n) => n.parent === null && !n.sender); // what it wrote, not a message it got
  if (main.some((s) => past(s.end)) || mine.some((n) => n.at > start + 1)) return data;
  const label = run.phase === "thinking" ? "Thinking" : "Writing";
  const now: RunStep = {
    id: "now",
    kind: run.phase,
    label,
    start,
    end: null,
    parent: null,
    tokens: run.tokens ?? null,
    writing: null,
    failed: false,
  };
  return { ...data, steps: [...data.steps, now] };
}

/** Time covered by spans, overlapping ones counted once. */
function covered(spans: (readonly [number, number])[]): number {
  let total = 0;
  let reached = -Infinity;
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (end > reached) total += end - Math.max(start, reached);
    reached = Math.max(reached, end);
  }
  return total;
}

/**
 * Where the time went: thinking; in tools (calls at the same time counted once); writing (calls,
 * notes, the answer); waiting for the model (from asking it to its first token); idle (none of
 * these: between turns); and the longest step.
 */
export function totalsOf(data: RunSteps, now: number) {
  const main = data.steps.filter((s) => s.parent === null && s.kind !== "background");
  const notes = data.notes.filter((n) => n.parent === null);
  const sum = (kind: RunStep["kind"]) => main.filter((s) => s.kind === kind).reduce((total, s) => total + ranFor(s, now), 0);
  const calls = main.filter(isCall);
  const writing = sum("writing") + calls.reduce((t, s) => t + (s.writing ?? 0), 0) + notes.reduce((t, n) => t + (n.writing ?? 0), 0);
  const total = data.began === null ? 0 : now - data.began;
  const busy = covered([
    ...main.map((s) => [startOf(s), s.end ?? now] as const),
    ...notes.map((n) => [n.at - (n.writing ?? 0), n.at] as const),
  ]);
  const longest = main.reduce<RunStep | null>((best, s) => (!best || ranFor(s, now) > ranFor(best, now) ? s : best), null);
  return {
    total,
    thinking: sum("thinking"),
    waiting: sum("model"),
    writing,
    tools: covered(calls.map((s) => [s.start, s.end ?? now] as const)),
    idle: Math.max(0, total - busy),
    longest: longest && { label: longest.label, seconds: ranFor(longest, now) },
  };
}

/** A clock: "42 s", "7:40", "1:02:05". */
export function clockOf(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** A length of time in words: "40 s", "6 min", "1.5 h". */
export function minutesOf(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
}

/** Bytes as people say them: "240 MB", "1.2 GB". */
export function bytesOf(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.round(bytes / 1e3)} kB`;
}
