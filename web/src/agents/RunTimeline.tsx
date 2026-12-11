import {
  BookOpen,
  Bot,
  Brain,
  ChevronRight,
  CircleDot,
  Cpu,
  FileText,
  Globe,
  Hourglass,
  Layers,
  MessageSquareText,
  PenLine,
  TerminalSquare,
  Timer,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getRunNow, getRunSteps, problemOf, type AgentRun, type RunNow, type RunStep, type RunSteps } from "@/api";
import { useNow } from "@/hooks/use-now";
import { cn } from "@/lib/utils";
import { bytesOf, clockOf, minutesOf, quickLabel, rowsOf, SLOW, startOf, totalsOf, withNow, WRITING_SHOWN, type Row } from "./run-timeline";
import { isLive } from "./thread-runs";

const REFRESH_MS = 5000; // while it runs

/** Each kind of step: its icon and its colour (the icon and the label say it too, never colour alone). */
export const KINDS: Record<RunStep["kind"], { icon: LucideIcon; word: string; bar: string; text: string }> = {
  thinking: { icon: Brain, word: "Thinking", bar: "bg-violet-500", text: "text-violet-600 dark:text-violet-400" },
  model: { icon: Hourglass, word: "Waiting for the model", bar: "bg-zinc-300 dark:bg-zinc-600", text: "text-muted-foreground" },
  writing: { icon: PenLine, word: "Writing", bar: "bg-slate-400", text: "text-slate-500 dark:text-slate-400" },
  shell: { icon: TerminalSquare, word: "Shell", bar: "bg-amber-500", text: "text-amber-600 dark:text-amber-400" },
  web: { icon: Globe, word: "Web", bar: "bg-sky-500", text: "text-sky-600 dark:text-sky-400" },
  pages: { icon: BookOpen, word: "Pages", bar: "bg-emerald-500", text: "text-emerald-600 dark:text-emerald-400" },
  files: { icon: FileText, word: "Files", bar: "bg-teal-500", text: "text-teal-600 dark:text-teal-400" },
  helper: { icon: Bot, word: "Helper", bar: "bg-pink-500", text: "text-pink-600 dark:text-pink-400" },
  background: { icon: Timer, word: "In the background", bar: "bg-orange-400", text: "text-orange-600 dark:text-orange-400" },
  other: { icon: Wrench, word: "Tool", bar: "bg-zinc-400", text: "text-zinc-500 dark:text-zinc-400" },
};

/**
 * What an ask's agent did, step by step on a clock: where its time went, a row for each step (a
 * bar for when it ran), its notes between them; while it runs, refreshed, with what its unit runs now.
 */
export function RunTimeline({ run }: { run: AgentRun }) {
  const live = isLive(run);
  const [data, setData] = useState<RunSteps | null>(null);
  const [running, setRunning] = useState<RunNow | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    const load = () => {
      getRunSteps(run.id).then(
        (steps) => !gone && setData(steps),
        (error) => !gone && setProblem(problemOf(error)),
      );
      if (live)
        getRunNow(run.id).then(
          (now) => !gone && setRunning(now),
          () => {},
        );
    };
    load();
    const timer = live ? setInterval(load, REFRESH_MS) : undefined;
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [run.id, live]);
  const now = useNow(live ? 1000 : 60_000) / 1000;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set()); // quick rows opened
  const list = useRef<HTMLOListElement>(null);
  const atEnd = useRef(live); // while it runs, the list keeps its newest step in view (unless scrolled up)
  useLayoutEffect(() => {
    if (live && atEnd.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  });

  if (problem && !data) return <p className="text-xs text-muted-foreground">Its steps couldn't be read: {problem}</p>;
  if (!data) return <p className="text-xs text-muted-foreground">Reading its steps…</p>;
  const shown = live ? withNow(data, run) : data;
  if (shown.began === null || shown.steps.length === 0) return <p className="text-xs text-muted-foreground">No steps yet.</p>;
  const end = live ? Math.max(now, shown.last ?? now) : (shown.last ?? now);
  const totals = totalsOf(shown, end);
  const span = Math.max(1, end - shown.began);
  const place = (start: number, until: number) => ({
    left: `${((start - shown.began!) / span) * 100}%`,
    width: `${Math.max(0.6, ((until - start) / span) * 100)}%`,
  });
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const parts = [
    `thinking ${minutesOf(totals.thinking)}`,
    `tools ${minutesOf(totals.tools)}`,
    totals.writing >= 5 && `writing ${minutesOf(totals.writing)}`,
    totals.waiting >= 5 && `waiting for the model ${minutesOf(totals.waiting)}`,
    totals.idle >= 30 && `idle ${minutesOf(totals.idle)}`,
  ].filter(Boolean);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 pt-1" onClick={(event) => event.stopPropagation()}>
      <p className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{minutesOf(totals.total)}</span>: {parts.join(", ")}
        {totals.longest && ` · longest: ${totals.longest.label} (${clockOf(totals.longest.seconds)})`}
      </p>
      <ol
        ref={list}
        aria-label="Steps"
        className="grid max-h-96 grid-cols-[minmax(0,1fr)] gap-1.5 overflow-y-auto pr-1"
        onScroll={(event) => {
          const el = event.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {rowsOf(shown, end, open).map((row) => (
          <TimelineRow
            key={keyOf(row)}
            row={row}
            end={end}
            place={place}
            open={row.type === "quick" && open.has(row.key)}
            toggle={toggle}
          />
        ))}
      </ol>
      {running && (running.processes.length > 0 || running.jobs.length > 0) && <RunningNow now={running} />}
    </div>
  );
}

const keyOf = (row: Row) => (row.type === "note" ? `note-${row.note.at}` : row.type === "quick" ? row.key : `${row.step.id}@${row.depth}`);

function TimelineRow({
  row,
  end,
  place,
  open,
  toggle,
}: {
  row: Row;
  end: number;
  place: (start: number, until: number) => { left: string; width: string };
  open: boolean;
  toggle: (key: string) => void;
}) {
  const indent = { paddingLeft: `${row.depth * 14}px` };
  if (row.type === "note") {
    const writing = row.note.writing ?? 0;
    return (
      <li style={indent} className="flex gap-1.5 text-xs text-muted-foreground">
        <MessageSquareText className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span className="line-clamp-2 flex-1 italic">“{row.note.text}”</span>
        {writing >= WRITING_SHOWN && (
          <span className="flex shrink-0 items-center gap-0.5 tabular-nums" title={`The model wrote this for ${clockOf(writing)}`}>
            <PenLine className="size-3" aria-label="Writing it" />
            {clockOf(writing)}
          </span>
        )}
      </li>
    );
  }
  const [start, from, until, label, kind, going] =
    row.type === "quick"
      ? [row.start, row.start, row.end, quickLabel(row.steps), null, false]
      : [row.step.start, startOf(row.step), row.step.end ?? end, row.step.label, row.step.kind, row.step.end === null];
  const look = kind ? KINDS[kind] : { icon: Layers, word: "Quick steps", bar: "bg-muted-foreground/50", text: "text-muted-foreground" };
  const seconds = until - start;
  const writing = start - from; // the model writing the call, just before it ran
  const slow = going && seconds > SLOW;
  const tokens = row.type === "step" && row.step.tokens ? ` · ~${Math.round(row.step.tokens / 100) / 10}k tokens` : "";
  const text = (
    <>
      <span className="min-w-0 flex-1 truncate" title={label}>
        {label}
        {tokens && <span className="text-muted-foreground">{tokens}</span>}
      </span>
      {writing >= WRITING_SHOWN && (
        <span
          className="flex shrink-0 items-center gap-0.5 text-muted-foreground tabular-nums"
          title={`The model wrote this call for ${clockOf(writing)} before it ran`}
        >
          <PenLine className="size-3" aria-label="Writing it" />
          {clockOf(writing)} ·
        </span>
      )}
      <span className={cn("flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground", slow && "text-status-warning")}>
        {slow && <TriangleAlert className="size-3" aria-hidden />}
        {clockOf(seconds)}
        {going && " so far"}
      </span>
    </>
  );
  return (
    <li style={indent} className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
      {row.type === "quick" ? (
        <button
          type="button"
          className="flex items-center gap-1.5 rounded-sm text-left text-xs hover:bg-muted/60"
          aria-expanded={open}
          title={open ? "Hide these steps" : "Show these steps"}
          onClick={() => toggle(row.key)}
        >
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden />
          <look.icon className={cn("size-3.5 shrink-0", look.text)} aria-label={look.word} />
          {text}
        </button>
      ) : (
        <div className="flex items-center gap-1.5 text-xs">
          <look.icon className={cn("size-3.5 shrink-0", look.text)} aria-label={look.word} />
          {text}
        </div>
      )}
      <div className="relative h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
        {writing > 0 && <div className={cn("absolute inset-y-0 rounded-full opacity-35", look.bar)} style={place(from, start)} />}
        <div className={cn("absolute inset-y-0 rounded-full", look.bar, going && "animate-pulse")} style={place(start, until)} />
      </div>
    </li>
  );
}

/** What the agent's commands run now (a shell command's output reaches the log only when it ends), and its jobs' output. */
function RunningNow({ now }: { now: RunNow }) {
  const shown = now.processes.slice(0, 8); // the latest started first: most likely what it waits on
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5 border-t pt-2">
      {shown.length > 0 && (
        <>
          <p className="text-xs font-medium">Running now</p>
          <ul aria-label="Processes" className="grid grid-cols-[minmax(0,1fr)] gap-1">
            {shown.map((p) => (
              <li key={p.pid} className="grid grid-cols-[minmax(0,1fr)] gap-0.5 text-xs">
                <code className="truncate font-mono text-[0.6875rem]" title={p.command}>
                  {p.command}
                </code>
                <span className="flex items-start gap-1 text-muted-foreground tabular-nums">
                  <Cpu className="mt-0.5 size-3 shrink-0" aria-hidden />
                  <span>
                    {Math.round(p.cpu)}% CPU · {bytesOf(p.memory)} · for {clockOf(p.seconds)}
                    {(p.count ?? 1) > 1 && ` · ${p.count} processes`}
                    {p.left && (
                      <span className="text-status-warning" title="Started by a command that has ended: still running">
                        {" · "}
                        <CircleDot className="inline size-3 align-[-2px]" aria-hidden /> left running
                      </span>
                    )}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-[0.6875rem] text-muted-foreground">
            What its commands run (not the agent itself or its MCP servers). About 0% CPU for minutes: waiting (the network, a lock). 100%
            or more: computing (100% is one core).
          </p>
        </>
      )}
      {now.jobs.map((job) => (
        <div key={job.label} className="grid grid-cols-[minmax(0,1fr)] gap-1 text-xs">
          <p className="flex items-center gap-1">
            <Timer className="size-3.5 shrink-0 text-orange-600 dark:text-orange-400" aria-hidden />
            <span className="truncate">In the background: {job.label}</span>
            <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{clockOf(job.seconds)}</span>
          </p>
          {job.output && (
            <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-[0.6875rem] whitespace-pre-wrap">
              {job.output}
            </pre>
          )}
        </div>
      ))}
    </div>
  );
}
