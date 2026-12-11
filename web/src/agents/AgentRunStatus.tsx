import {
  Ban,
  Bot,
  Brain,
  ChartGantt,
  Check,
  CircleAlert,
  Clock,
  Hourglass,
  Loader2,
  MessageSquarePlus,
  PenLine,
  Play,
  RotateCcw,
  Snowflake,
  Square,
  TerminalSquare,
  Timer,
  TriangleAlert,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { AgentRun, Comment, RunAction } from "@/api";
import { NOT_A_MENU } from "@/components/comments/Clamped";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useNow } from "@/hooks/use-now";
import { excerpt } from "@/inbox/inbox";
import { useMe } from "@/me";
import { describeChoice, useAgentSettings } from "./asking";
import { clockOf, minutesOf, SLOW } from "./run-timeline";
import { RunTimeline } from "./RunTimeline";
import { goesOn } from "./thread-runs";

type Look = { icon: LucideIcon; word: string; spin?: boolean; tone?: string };

/** How each status shows: an icon and a word (a tone for one that went wrong). */
export const LOOK: Record<AgentRun["status"], Look> = {
  waiting: { icon: Hourglass, word: "Waiting for an OK" },
  cold: { icon: Snowflake, word: "Cache gone cold" },
  queued: { icon: Clock, word: "Queued" },
  running: { icon: Loader2, word: "Working", spin: true },
  answered: { icon: Check, word: "Answered" },
  failed: { icon: CircleAlert, word: "Failed", tone: "text-status-critical" },
  stopped: { icon: Square, word: "Stopped" },
  declined: { icon: Ban, word: "Declined" },
};

/** One that goes on after its answer: under its ask, and at the thread's end. */
const GOES_ON: Record<"ask" | "end", Look> = {
  ask: { icon: Check, word: "Answered, still working" },
  end: { icon: Loader2, word: "Still working", spin: true },
};

interface Props {
  run: AgentRun;
  onAction: (run: string, action: RunAction) => void;
  // The branch's end, where its next message comes: for one that goes on after its answer, or at work with more after its
  // ask (replies that reached it); its ask, if more was written since
  atEnd?: { ask: Comment | null };
}

/**
 * How far an @agent in a comment has got — icon and word, what it's doing — and, for the person,
 * what they can do about it: approve a guest's ask, stop it, try it again; and for a follow-up whose
 * conversation's cache has expired, go on with it anyway or start a new one pointed at it.
 *
 * What an agent does now shows where its next message comes: under its ask until it answers, then, if it
 * goes on (a job it left running, what it does after that), at the thread's end (`atEnd`).
 */
export function AgentRunStatus({ run, onAction, atEnd }: Props) {
  const { guest } = useMe();
  const [open, setOpen] = useState(false); // its steps, on a clock
  const look = goesOn(run) ? GOES_ON[atEnd ? "end" : "ask"] : LOOK[run.status];
  const Icon = look.icon;
  const word = run.status === "waiting" ? (guest ? "Waiting for the owner's OK" : `${run.asker} asks the agent`) : look.word;
  const act = (action: RunAction) => (event: React.MouseEvent) => {
    event.stopPropagation();
    onAction(run.id, action);
  };
  const took = run.started && run.finished && run.status !== "running" ? (Date.parse(run.finished) - Date.parse(run.started)) / 1000 : 0;
  const asked = atEnd?.ask && excerpt(atEnd.ask.body.replace(/@agent\b[,:]?/i, ""), 80);
  const hasSteps = !guest && ["running", "answered", "failed", "stopped"].includes(run.status);
  return (
    <div
      className="ml-8 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-dashed px-2 py-1 text-xs"
      aria-label={`Agent: ${word}`}
    >
      <div className="flex min-h-6 min-w-0 flex-1 basis-40 items-center gap-1.5">
        <Bot className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <Icon className={cn("size-3.5 shrink-0", look.spin && "animate-spin", look.tone)} aria-hidden />
        <span className={cn("shrink-0 font-medium", look.tone)}>{word}</span>
        {atEnd ? (
          asked && (
            <span className="truncate text-muted-foreground" title={`It goes on with what “${asked}” asked`}>
              · on “{asked}”
            </span>
          )
        ) : (run.model && run.effort) || took ? (
          <span className="truncate text-muted-foreground" title="How long it took, and the model and effort it ran with">
            {took ? ` · ${minutesOf(took)}` : ""}
            {run.model && run.effort && ` · ${describeChoice({ model: run.model, effort: run.effort })}`}
          </span>
        ) : null}
        {run.activity && run.status !== "cold" && !run.phase && (
          <span className="truncate text-muted-foreground" title={run.activity}>
            · {run.activity}
          </span>
        )}
      </div>
      {run.status === "cold" && run.activity && <p className="w-full pl-5 text-muted-foreground">{run.activity}.</p>}
      {!guest && (
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {hasSteps && (
            <Button
              variant="ghost"
              size="xs"
              aria-expanded={open}
              title="What it did, step by step, and how long each took"
              className={NOT_A_MENU}
              onClick={(event) => {
                event.stopPropagation();
                setOpen(!open);
              }}
            >
              <ChartGantt /> Steps
            </Button>
          )}
          {!guest && <Actions run={run} act={act} atEnd={!!atEnd} />}
        </div>
      )}
      {run.phase && run.since && (run.status === "running" || atEnd) && <Phase run={run} />}
      {open && (
        <div className="w-full">
          <RunTimeline run={run} />
        </div>
      )}
    </div>
  );
}

const PHASES: Record<NonNullable<AgentRun["phase"]>, { icon: LucideIcon; word: string }> = {
  thinking: { icon: Brain, word: "Thinking" },
  writing: { icon: PenLine, word: "Writing" },
  tool: { icon: Wrench, word: "Using a tool" },
  waiting: { icon: Timer, word: "Waiting on a job in the background" },
};

/** What a running agent is doing now, on a clock from when it began (amber past two minutes), and its latest note. */
function Phase({ run }: { run: AgentRun }) {
  const now = useNow(1000);
  const look = PHASES[run.phase!];
  const seconds = (now - Date.parse(run.since!)) / 1000;
  const slow = seconds > SLOW && run.phase !== "waiting";
  const label = run.phase === "tool" || run.phase === "waiting" ? run.activity || look.word : look.word;
  return (
    <div className="grid w-full grid-cols-[minmax(0,1fr)] gap-0.5 pl-5" aria-label="Now">
      <p className="flex min-w-0 items-center gap-1.5">
        <look.icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate" title={label}>
          {label}
          {run.more ? ` (and ${run.more} more)` : ""}
        </span>
        <span
          className={cn("flex shrink-0 items-center gap-1 tabular-nums", slow ? "text-status-warning" : "text-muted-foreground")}
          title={slow ? "This step has gone on for over two minutes" : "How long this step has gone on"}
        >
          {slow && <TriangleAlert className="size-3" aria-hidden />}
          {clockOf(seconds)}
        </span>
        {run.phase === "thinking" && run.tokens ? (
          <span className="shrink-0 text-muted-foreground">· ~{(run.tokens / 1000).toFixed(1)}k tokens</span>
        ) : null}
      </p>
      {run.note && <p className="line-clamp-2 text-muted-foreground italic">“{run.note}”</p>}
    </div>
  );
}

function Actions({ run, act, atEnd }: { run: AgentRun; act: (action: RunAction) => (event: React.MouseEvent) => void; atEnd: boolean }) {
  const stop = (
    <div className="ml-auto flex">
      <Button variant="ghost" size="xs" onClick={act("stop")}>
        <Square /> Stop
      </Button>
    </div>
  );
  switch (run.status) {
    case "waiting":
      return (
        <div className="ml-auto flex gap-1">
          <Button variant="ghost" size="xs" onClick={act("decline")}>
            <X /> Decline
          </Button>
          <Button size="xs" onClick={act("approve")}>
            <Check /> Approve
          </Button>
        </div>
      );
    case "cold":
      return (
        <div className="ml-auto flex justify-end gap-1">
          <Button variant="ghost" size="icon-xs" onClick={act("stop")} aria-label="Cancel" title="Cancel this ask">
            <X />
          </Button>
          <Button variant="outline" size="xs" onClick={act("resume")} title="Go on with the same conversation: all of it is cached again">
            <Play /> Resume
          </Button>
          <Button
            size="xs"
            onClick={act("fresh")}
            title="A new conversation answers, given this thread and where the old one's transcript is"
          >
            <MessageSquarePlus /> Start fresh
          </Button>
        </div>
      );
    case "queued":
    case "running":
      return stop;
    case "failed":
    case "stopped":
      return (
        <div className="ml-auto flex">
          <Button variant="ghost" size="xs" onClick={act("retry")}>
            <RotateCcw /> Try again
          </Button>
        </div>
      );
    case "answered":
      if (goesOn(run)) return atEnd ? stop : null; // in a terminal, two would write to its conversation
      return run.session && !run.guest ? <ContinueInTerminal session={run.session} /> : null;
    default:
      return null;
  }
}

/** The agent's conversation goes on in a terminal on Pagefellow's computer, where the program that ran it can do that. */
function ContinueInTerminal({ session }: { session: string }) {
  const command = useAgentSettings()?.terminal?.replace("{session}", session);
  if (!command) return null;
  return (
    <div className="ml-auto flex">
      <Button
        variant="ghost"
        size="xs"
        title={command}
        onClick={(event) => {
          event.stopPropagation();
          navigator.clipboard.writeText(command).then(
            () => toast.success("Copied: paste it in a terminal on Pagefellow's computer to go on with the agent"),
            () => toast.error("Couldn't copy it"),
          );
        }}
        className="text-muted-foreground"
      >
        <TerminalSquare /> Continue in a terminal
      </Button>
    </div>
  );
}
