import type { AgentRun, RunNote, RunStep, RunSteps } from "@/api";

// An ask's steps on a clock (`pagefellow.agents.steps`), made into rows to read: a step a row (a helper's steps
// under it), quick steps one after another together in one row (opened, they show), the agent's notes
// between them. A call's row says how long it ran; how long the model wrote it shows when it's long.

const QUICK = 10; // s: steps shorter than this, one after another, share a row
export const SLOW = 120; // s: a step going on longer than this is called out
export const WRITING_SHOWN = 5; // s: writing a call or a note for this long is said on its row

const MODELS: RunStep["kind"][] = ["thinking", "model", "writing"]; // the model's own time, not a call
const isCall = (step: RunStep) => !MODELS.includes(step.kind) && step.kind !== "background";

export type Row =
  | { type: "step"; step: RunStep; depth: number }
  | { type: "quick"; key: string; steps: RunStep[]; start: number; end: number; depth: number }
  | { type: "note"; note: RunNote; depth: number };

/** When a step began, the model writing it included. */
export const startOf = (step: RunStep) => step.start - (step.writing ?? 0);
const ranFor = (step: RunStep, now: number) => (step.end ?? now) - step.start;
const lengthOf = (step: RunStep, now: number) => (step.end ?? now) - startOf(step);

/** The rows to show, in the order things happened; `open` quick rows (by key) show their steps under them. */
export function rowsOf(data: RunSteps, now: number, open: ReadonlySet<string> = new Set()): Row[] {
  const under = (parent: string | null, depth: number): Row[] => {
    const items = [
      ...data.notes.filter((n) => n.parent === parent).map((note) => ({ at: note.at - (note.writing ?? 0), note })),
      ...data.steps.filter((s) => s.parent === parent).map((step) => ({ at: startOf(step), step })),
    ].sort((a, b) => a.at - b.at); // a note before the call it was written just before
    const rows: Row[] = [];
    let quick: RunStep[] = [];
    const flush = () => {
      const real = quick.filter((q) => q.kind !== "model"); // short waits for the model: only in the totals
      if (real.length === 1) rows.push({ type: "step", step: real[0], depth });
      else if (real.length > 1) {
        const key = `quick-${quick[0].id}`;
        const end = Math.max(...quick.map((q) => q.end ?? now));
        rows.push({ type: "quick", key, steps: quick, start: startOf(quick[0]), end, depth });
        if (open.has(key)) rows.push(...quick.map((step) => ({ type: "step" as const, step, depth: depth + 1 })));
      }
      quick = [];
    };
    for (const item of items) {
      if ("note" in item) {
        flush();
        rows.push({ type: "note", note: item.note, depth });
        continue;
      }
      const step = item.step;
      if (step.end !== null && lengthOf(step, now) < QUICK && step.kind !== "helper") {
        quick.push(step);
        continue;
      }
      flush();
      rows.push({ type: "step", step, depth });
      if (step.kind === "helper") rows.push(...under(step.id, depth + 1));
    }
    flush();
    return rows;
  };
  return under(null, 0);
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What a row of quick steps did, in a few words: its calls first. */
export function quickLabel(steps: RunStep[]): string {
  const calls = steps.filter(isCall);
  const thinks = steps.filter((s) => s.kind === "thinking").length;
  const labels = [...new Set(calls.map((s) => s.label))];
  const what = labels.slice(0, 2).join(", ") + (labels.length > 2 ? ", …" : "");
  if (!calls.length) return thinks ? counted(thinks, "short think", "short thinks") : "Waiting for the model";
  return `${counted(calls.length, "call", "calls")}${thinks ? `, ${counted(thinks, "think", "thinks")}` : ""}: ${what}`;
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
  if (main.some((s) => past(s.end)) || data.notes.some((n) => n.parent === null && n.at > start + 1)) return data;
  const label = run.phase === "thinking" ? "Thinking" : "Writing";
  const now: RunStep = { id: "now", kind: run.phase, label, start, end: null, parent: null, tokens: run.tokens ?? null, writing: null };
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
