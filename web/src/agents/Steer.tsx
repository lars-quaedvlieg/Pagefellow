import { Bot, Check, CircleAlert, Clock, GitBranch, MessageSquareReply, type LucideIcon } from "lucide-react";
import type { AgentRun, Comment } from "@/api";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { excerpt } from "@/inbox/inbox";
import { reachable } from "./thread-runs";

// A reply asking @agent while an ask above it on its branch still waits for its answer reaches that ask's
// agent (where its program takes messages): it takes it in at its next step, says what it'll do about
// it, and answers both at the end of the branch.

/** Above the reply box, before it's sent: where a reply asking @agent goes. `onApart`: ask beside it instead. */
export function SteerNote({ ask, onApart }: { ask: Comment; onApart: (() => void) | null }) {
  return (
    <div role="status" className="flex items-center gap-1.5 rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground">
      <MessageSquareReply className="size-3.5 shrink-0" aria-hidden />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span>The agent is still at work here: this reaches it at its next step.</span>
        <span className="truncate">It's working on “{excerpt(ask.body.replace(/@agent\b[,:]?/i, ""), 80)}”</span>
      </span>
      {onApart && (
        <Button
          variant="ghost"
          size="xs"
          title="A question of its own, on a branch beside the one at work"
          onClick={(event) => {
            event.stopPropagation();
            onApart();
          }}
        >
          <GitBranch /> Ask separately
        </Button>
      )}
    </div>
  );
}

/** Under a reply that reached an agent at work: whether it has read it yet. */
export function SteerStatus({ run, taken }: { run: AgentRun; taken: string | null }) {
  const [Icon, word]: [LucideIcon, string] = taken
    ? [Check, "Read by the agent"]
    : reachable(run)
      ? [Clock, "On its way to the agent"]
      : [CircleAlert, `Not read: the agent had ${run.status === "answered" ? "finished" : "stopped"}`];
  return (
    <div
      aria-label={`Agent: ${word}`}
      title={taken ? `Taken in ${formatDateTime(taken)}` : reachable(run) ? "It takes it in once the step it's on ends" : undefined}
      className="ml-8 flex items-center gap-1.5 text-xs text-muted-foreground"
    >
      <Bot className="size-3.5 shrink-0" aria-hidden />
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span>{word}</span>
    </div>
  );
}
