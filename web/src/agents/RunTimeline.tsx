import {
  BookOpen,
  Bot,
  Brain,
  ChevronRight,
  CircleDot,
  CircleX,
  Cpu,
  FileText,
  Globe,
  Hourglass,
  Mail,
  MessageSquareText,
  PenLine,
  TerminalSquare,
  Timer,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getRunNow, getRunSteps, problemOf, type AgentRun, type RunNote, type RunNow, type RunStep, type RunSteps } from "@/api";
import { useNow } from "@/hooks/use-now";
import { excerpt, inboxPath } from "@/inbox/inbox";
import { cn } from "@/lib/utils";
import { PageLink } from "@/router";
import { bytesOf, clockOf, groupOf, minutesOf, rowsOf, SLOW, startOf, totalsOf, withNow, WRITING_SHOWN, type Row } from "./run-timeline";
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
 * bar for when it ran), under the notes it wrote as it went (each opens to what it did after it); while
 * it runs, refreshed, its latest note open, with what its unit runs now.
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
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set()); // groups opened
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map()); // sections opened or closed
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
  const fold = (key: string, opened: boolean) => setChosen((was) => new Map(was).set(key, opened));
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
        className="@container grid max-h-96 grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-md border bg-muted/30 px-2 py-1"
        onScroll={(event) => {
          const el = event.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {rowsOf(shown, end, open, { live, chosen }).map((row) => (
          <TimelineRow
            key={keyOf(row)}
            row={row}
            end={end}
            place={place}
            open={row.type === "group" && open.has(row.key)}
            toggle={toggle}
            fold={fold}
          />
        ))}
      </ol>
      {running && (running.processes.length > 0 || running.jobs.length > 0) && <RunningNow now={running} />}
    </div>
  );
}

const keyOf = (row: Row) => (row.type === "note" ? row.section.key : row.type === "group" ? row.key : `${row.step.id}@${row.depth}`);

const STEP_IN = 14; // px: a helper's steps, and a group's calls, under it

/** A row's indent, with a line down each level it's in (under the icon of the row it belongs to). */
function indentOf(depth: number): React.CSSProperties {
  if (!depth) return {};
  return {
    paddingLeft: depth * STEP_IN,
    backgroundImage: `repeating-linear-gradient(to right, var(--color-border) 0 1px, transparent 1px ${STEP_IN}px)`,
    backgroundSize: `${depth * STEP_IN}px 100%`,
    backgroundPosition: "6px 0",
    backgroundRepeat: "no-repeat",
  };
}

function TimelineRow({
  row,
  end,
  place,
  open,
  toggle,
  fold,
}: {
  row: Row;
  end: number;
  place: (start: number, until: number) => { left: string; width: string };
  open: boolean;
  toggle: (key: string) => void;
  fold: (key: string, open: boolean) => void;
}) {
  const indent = indentOf(row.depth);
  if (row.type === "note") return <NoteRow row={row} indent={indent} place={place} fold={fold} />;
  const step = row.type === "step" ? row.step : null;
  const group = row.type === "group" ? groupOf(row.steps) : null;
  const [start, from, until, kind, going] =
    row.type === "group"
      ? [row.start, row.start, row.end, row.kind, false]
      : [row.step.start, startOf(row.step), row.step.end ?? end, row.step.kind, row.step.end === null];
  const look = KINDS[kind];
  const seconds = until - start;
  const writing = start - from; // the model writing the call, just before it ran
  const slow = going && seconds > SLOW;
  const failed = group ? group.failed : step?.failed ? 1 : 0;
  const text = (
    <>
      {group ? (
        <>
          <span className={cn("shrink-0 font-medium", look.text)}>
            {look.word} · {group.calls} calls
          </span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground" title={group.first}>
            {group.first}
          </span>
        </>
      ) : (
        step && (
          <span className="min-w-0 flex-1 truncate" title={step.label}>
            {step.label}
            {step.tokens ? <span className="text-muted-foreground"> · ~{Math.round(step.tokens / 100) / 10}k tokens</span> : null}
          </span>
        )
      )}
      {failed > 0 && (
        <span
          className="flex shrink-0 items-center gap-0.5 text-muted-foreground"
          title={group ? `${failed} of these calls failed: their result was an error` : "Its result was an error"}
        >
          <CircleX className="size-3" aria-hidden />
          {group ? (
            <>
              {failed}
              <span className="sr-only @2xs:not-sr-only"> failed</span>
            </>
          ) : (
            "failed"
          )}
        </span>
      )}
      {writing >= WRITING_SHOWN && (
        <span
          className="shrink-0 text-muted-foreground tabular-nums"
          title={`The model wrote this call for ${clockOf(writing)} before it ran`}
        >
          {clockOf(writing)} writing ·
        </span>
      )}
      <span
        className={cn(
          "flex shrink-0 items-center gap-1 tabular-nums",
          slow ? "text-status-warning" : going ? look.text : "text-muted-foreground",
        )}
      >
        {slow && <TriangleAlert className="size-3" aria-hidden />}
        {clockOf(seconds)}
        {going && " so far"}
      </span>
    </>
  );
  return (
    <li style={indent} className="grid grid-cols-[minmax(0,1fr)] gap-1 py-1">
      {row.type === "group" ? (
        <button
          type="button"
          className="-mx-1 flex items-center gap-1.5 rounded-sm px-1 text-left text-xs hover:bg-muted"
          aria-expanded={open}
          title={open ? "Hide these calls" : "Show these calls"}
          onClick={() => toggle(row.key)}
        >
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden />
          {text}
        </button>
      ) : (
        <div className="flex items-center gap-1.5 text-xs">
          <look.icon className={cn("size-3.5 shrink-0", look.text)} aria-label={look.word} />
          {text}
        </div>
      )}
      <div className="relative h-0.5 overflow-hidden rounded-full bg-border/60" aria-hidden>
        {writing > 0 && <div className={cn("absolute inset-y-0 rounded-full opacity-35", look.bar)} style={place(from, start)} />}
        <div className={cn("absolute inset-y-0 rounded-full", look.bar, going && "animate-pulse")} style={place(start, until)} />
      </div>
    </li>
  );
}

/**
 * A note the agent wrote as it went, heading what it did after it: closed, its first two lines and what's
 * under it (how many calls, how many failed, how long); open, all of it, and its steps under it. What it did
 * before its first note has a heading of the same kind, which says so instead of a note.
 */
function NoteRow({
  row,
  indent,
  place,
  fold,
}: {
  row: Extract<Row, { type: "note" }>;
  indent: React.CSSProperties;
  place: (start: number, until: number) => { left: string; width: string };
  fold: (key: string, open: boolean) => void;
}) {
  const { note, section } = row;
  const writing = note.writing ?? 0;
  const seconds = section.end - section.start;
  const what = section.open
    ? "Show less"
    : section.before
      ? "Show what it did before its first note"
      : section.rows
        ? "Show what it did after this"
        : "Show all of it";
  const summary =
    section.calls > 0 ? (
      <span className="flex shrink-0 items-center gap-1 text-muted-foreground tabular-nums">
        {section.calls === 1 ? "1 call" : `${section.calls} calls`}
        {section.failed > 0 && (
          <span className="flex items-center gap-0.5" title={`${section.failed} of these calls failed: their result was an error`}>
            <CircleX className="size-3" aria-hidden />
            {section.failed} failed
          </span>
        )}
        {` · ${clockOf(seconds)}`}
      </span>
    ) : section.rows > 0 ? (
      <span className="shrink-0 text-muted-foreground tabular-nums">{clockOf(seconds)}</span>
    ) : writing >= WRITING_SHOWN ? (
      <span className="shrink-0 text-muted-foreground tabular-nums" title={`The model wrote this for ${clockOf(writing)}`}>
        {clockOf(writing)} writing
      </span>
    ) : null;
  return (
    <li style={indent} className="grid grid-cols-[minmax(0,1fr)] gap-1 py-1 text-xs">
      <button
        type="button"
        className="-mx-1 flex items-start gap-1.5 rounded-sm px-1 text-left hover:bg-muted"
        aria-expanded={section.open}
        title={what}
        onClick={() => fold(section.key, !section.open)}
      >
        <ChevronRight
          className={cn(
            "mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform",
            section.open && "rotate-90",
            !section.rows && "invisible",
          )}
          aria-hidden
        />
        {section.before ? (
          <>
            <span className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 text-[0.8125rem] leading-snug text-muted-foreground italic">{note.text}</span>
          </>
        ) : (
          <>
            {note.sender ? (
              // A message another agent sent it: not in the thread, so here, with what it said back (the notes after it).
              <Mail className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-label="A message from another agent" />
            ) : (
              <MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-label="The agent wrote" />
            )}
            <span
              className={cn(
                "min-w-0 flex-1 text-[0.8125rem] leading-snug break-words whitespace-pre-wrap",
                !section.open && "line-clamp-2",
              )}
            >
              {note.text}
            </span>
          </>
        )}
      </button>
      {note.sender && <SentBy note={note} />}
      {summary && (
        // Under the note, not beside it: the note gets the width, on a phone too. What it heads: a bar for when, how many calls.
        <div className="ml-10 flex items-center gap-2">
          {section.rows > 0 && (
            <div className="relative h-0.5 flex-1 overflow-hidden rounded-full bg-border/60" aria-hidden>
              <div className="absolute inset-y-0 rounded-full bg-foreground/30" style={place(section.start, section.end)} />
            </div>
          )}
          {summary}
        </div>
      )}
    </li>
  );
}

/**
 * Who a message is from, under it, as a note's figures are (the message gets the two lines a folded note shows): the
 * agent by what it was asked, a link to its thread, where its session's name says its run (`sent_by`); else that name.
 */
function SentBy({ note }: { note: RunNote }) {
  const by = note.sent_by;
  if (!by) return <p className="ml-10 line-clamp-2 text-muted-foreground">From another session: {note.sender}</p>;
  const ask = excerpt(by.ask.replace(/@agent\b[,:]?/i, ""), 80) || "its ask";
  return (
    <p className="ml-10 line-clamp-2 text-muted-foreground" title={`From the agent asked “${ask}” on ${by.title}`}>
      From the agent asked{" "}
      <PageLink to={inboxPath({ page: by.path, thread: by.thread })} className="text-foreground underline-offset-2 hover:underline">
        “{ask}”
      </PageLink>{" "}
      on {by.title}
    </p>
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
