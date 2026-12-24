import { Check, ChevronDown, ChevronRight, GitBranch, RotateCcw, Trash2, X } from "lucide-react";
import { Fragment, useEffect, useEffectEvent } from "react";
import type { AgentRun, Comment, Continuation, RunAction, Thread } from "@/api";
import { AgentRunStatus, LOOK } from "@/agents/AgentRunStatus";
import { useAgentSettings } from "@/agents/asking";
import { SteerStatus } from "@/agents/Steer";
import { TaskByline, useTaskName } from "@/agents/TaskByline";
import { atWork, goesOn, latestAsk, runOfAnswer, steerOf } from "@/agents/thread-runs";
import { Byline } from "@/components/Byline";
import { RenderedMarkdown } from "@/components/RenderedMarkdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Comments } from "@/comments/use-comments";
import { useNow } from "@/hooks/use-now";
import { excerpt } from "@/inbox/inbox";
import { formatDateTime, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { sharedEdges } from "@/editor/comments";
import { useMe } from "@/me";
import { AttachmentStrip } from "./AttachmentStrip";
import { splitAttachments } from "./attachments";
import { BranchMenu, BranchSwitcher, ContinuedIn, OriginLine } from "./BranchParts";
import { branchCount } from "./branches";
import { Clamped, NOT_A_MENU } from "./Clamped";
import { ReplyBox } from "./ReplyBox";
import { type Branch, useBranch } from "./use-branch";

interface Props {
  thread: Thread;
  gone: boolean; // the text it was on isn't in the page anymore
  active: boolean;
  folded: boolean; // shows as a line: folded, and nothing written in it since
  onFold: (folded: boolean) => void;
  onSelect: () => void;
  onContinue?: (comment: Comment) => void; // "Continue in a new thread" from one of its answers
  comments: Comments;
  canReply: boolean;
  canAsk: boolean; // may ask @agent here
  canSteer?: boolean; // a reply asking @agent may reach an agent at work (a guest's: where their asks run without an OK)
  canResolve: boolean; // may resolve threads here (a guest: only the ones they started)
}

/** Whether `email` (a guest's) started the thread. */
const startedBy = (thread: Thread, email: string | null) => {
  const { author } = thread.comments[0];
  return author.guest && author.name === email;
};

/**
 * A thread: the text it's on (or the change it suggests), its comments, and (when it's the one
 * selected) a reply box. Not selected, a long one shows its first and latest comments; folded, a line.
 */
export function ThreadCard({
  thread,
  gone,
  active,
  folded,
  onFold,
  onSelect,
  onContinue,
  comments,
  canReply,
  canAsk,
  canSteer = true,
  canResolve,
}: Props) {
  const suggestion = thread.suggestion;
  // A guest comments and replies, and may resolve their own threads; deleting and deciding are the person's.
  const { guest, email, agents } = useMe();
  const mayResolve = canResolve && (!guest || startedBy(thread, email));
  const steers = !!useAgentSettings(agents)?.steers; // its agent program takes messages while it works
  const branch = useBranch(thread, canSteer && steers);
  // Selected from the page (its text clicked, a link to it), a folded thread unfolds.
  const unfold = useEffectEvent(() => folded && onFold(false));
  useEffect(() => {
    if (active) unfold();
  }, [active]); // only as it becomes the one selected: folding the selected one deselects it
  return (
    <article
      aria-label={`${suggestion ? "Suggestion" : "Comment"} by ${thread.comments[0].author.name}`}
      aria-current={active || undefined}
      onClick={() => {
        if (folded) onFold(false);
        onSelect();
      }}
      className={cn(
        "grid cursor-pointer gap-3 rounded-lg border bg-card p-3 text-sm transition-shadow",
        active && !folded && "cursor-default ring-2 ring-ring/50",
        thread.resolved && "opacity-70",
      )}
    >
      <div className="flex items-start gap-1">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={folded ? "Expand thread" : "Collapse thread"}
          aria-expanded={!folded}
          title={folded ? "Expand thread" : "Collapse thread"}
          onClick={(event) => {
            event.stopPropagation();
            onFold(!folded);
          }}
          className={cn("-my-1 -ml-1.5 shrink-0 text-muted-foreground", NOT_A_MENU)}
        >
          {folded ? <ChevronRight /> : <ChevronDown />}
        </Button>
        <div className="grid min-w-0 flex-1 gap-1">
          {folded ? <Folded thread={thread} gone={gone} /> : <Subject thread={thread} gone={gone} />}
        </div>
      </div>
      {!folded && (
        <>
          <ThreadComments
            thread={thread}
            branch={branch}
            comments={comments}
            canDelete={!guest}
            onBranch={onSelect}
            onContinue={guest ? undefined : onContinue}
            compact={!active}
          />
          {!mayResolve ? (
            thread.resolved && (
              <Badge variant="secondary" className="gap-1 justify-self-start">
                <Check /> Resolved
              </Badge>
            )
          ) : suggestion ? (
            <SuggestionActions thread={thread.id} outcome={suggestion.outcome ?? null} canAccept={!gone} comments={comments} />
          ) : (
            <div className="flex items-center justify-between gap-2">
              {thread.resolved ? (
                <Badge variant="secondary" className="gap-1">
                  <Check /> Resolved
                </Badge>
              ) : (
                <span />
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={(event) => {
                  event.stopPropagation();
                  comments.resolve(thread.id, !thread.resolved);
                }}
              >
                {thread.resolved ? <RotateCcw /> : <Check />}
                {thread.resolved ? "Reopen" : "Resolve"}
              </Button>
            </div>
          )}
          {active && !thread.resolved && canReply && <ReplyBox thread={thread} branch={branch} comments={comments} canAsk={canAsk} />}
        </>
      )}
    </article>
  );
}

/** What a thread is on: the change it suggests, the text it's on, or the whole page. */
function Subject({ thread, gone }: { thread: Thread; gone: boolean }) {
  const suggestion = thread.suggestion;
  return (
    <>
      {thread.origin && <OriginLine origin={thread.origin} />}
      {suggestion ? (
        <SuggestedChange suggestion={suggestion} />
      ) : thread.anchor ? (
        <blockquote
          className={cn(
            "line-clamp-2 border-l-2 pl-2 text-xs text-muted-foreground",
            gone ? "border-muted-foreground/40 line-through" : "border-amber-400",
          )}
        >
          {thread.anchor.quote}
        </blockquote>
      ) : (
        <p className="py-0.5 text-xs text-muted-foreground">On the whole page</p>
      )}
      {gone && !suggestion?.outcome && (
        <p className="text-xs text-muted-foreground">
          {suggestion ? "The text it changes was edited since, so it can't be accepted." : "The text it was on is gone."}
        </p>
      )}
    </>
  );
}

/** A folded thread in a few lines: what it's on, how it starts, how many replies, how its ask is going. */
function Folded({ thread, gone }: { thread: Thread; gone: boolean }) {
  const [first] = thread.comments;
  const replies = thread.comments.length - 1;
  const branches = branchCount(thread);
  const runs = [...(thread.runs ?? [])].sort((a, b) => a.created.localeCompare(b.created));
  const latest = runs.at(-1);
  const look = latest && latest.status !== "answered" ? LOOK[latest.status] : runs.some(goesOn) ? LOOK.running : null;
  const task = useTaskName(first.schedule);
  return (
    <>
      <p
        className={cn(
          "truncate py-0.5 text-xs text-muted-foreground",
          (thread.anchor || thread.suggestion) && "border-l-2 pl-2",
          gone ? "border-muted-foreground/40 line-through" : "border-amber-400",
        )}
      >
        {thread.suggestion ? "A suggested change" : (thread.anchor?.quote ?? "On the whole page")}
      </p>
      <p className="truncate">
        <span className="font-medium">{first.schedule ? (task ?? "A scheduled task") : first.author.name}:</span> {excerpt(first.body, 140)}
      </p>
      {(replies > 0 || look || thread.resolved) && (
        <p className="flex flex-wrap items-center gap-x-2.5 text-xs text-muted-foreground">
          {replies > 0 && (
            <span>
              {replies} {replies === 1 ? "reply" : "replies"}
            </span>
          )}
          {branches > 1 && (
            <span className="flex items-center gap-1">
              <GitBranch className="size-3" aria-hidden /> {branches} branches
            </span>
          )}
          {look && (
            <span className={cn("flex items-center gap-1", look.tone)}>
              <look.icon className={cn("size-3", look.spin && "animate-spin")} aria-hidden /> {look.word}
            </span>
          )}
          {thread.resolved && (
            <span className="flex items-center gap-1">
              <Check className="size-3" aria-hidden /> Resolved
            </span>
          )}
        </p>
      )}
    </>
  );
}

/**
 * The branch shown of a thread: its comments, each with its asks' status; where it splits, which branch;
 * and at its end, where their next message comes, the asks on it whose agent goes on after its answer, or
 * is still at work with comments after its ask (replies that reached it, what it said to them).
 */
export function ThreadComments({
  thread,
  branch,
  comments,
  canDelete,
  onBranch,
  onContinue,
  wide = false,
  compact = false,
  isNew,
  page,
}: {
  thread: Thread;
  branch: Branch;
  comments: Comments;
  canDelete: boolean;
  onBranch?: () => void; // also when "Branch from here" is chosen (the card: select it, for its reply box)
  onContinue?: (comment: Comment) => void; // "Continue in a new thread" from an answer (the person's)
  wide?: boolean;
  compact?: boolean; // a long branch: its first comment and latest two, and how many between
  isNew?: (comment: Comment) => boolean;
  page?: string;
}) {
  const { agents } = useMe(); // branching is for asking again: where Pagefellow has agents to ask
  const runs = thread.runs ?? [];
  const between = compact && branch.path.length >= COMPACT_FROM ? branch.path.length - 3 : 0;
  const askAt = (run: AgentRun) => branch.path.findIndex((comment) => comment.id === run.comment);
  // An ask at work with more on the branch after it: its status at the end, under the latest.
  const atEnd = (run: AgentRun) => goesOn(run) || (atWork(run) && askAt(run) !== -1 && askAt(run) < branch.path.length - 1);
  return (
    <ul className={cn("grid grid-cols-[minmax(0,1fr)]", wide ? "gap-5" : "gap-3")}>
      {branch.path.map((comment, i) => {
        if (i > 0 && i <= between) return null;
        const fork = branch.forks.get(comment.id);
        return (
          // Deleting the first comment deletes the thread.
          <Fragment key={comment.id}>
            <CommentItem
              comment={comment}
              runs={runs.filter((run) => run.comment === comment.id && !(atWork(run) && atEnd(run)))}
              steer={steerOf(thread, comment.id)}
              onRun={comments.run}
              onDelete={canDelete ? () => comments.remove(thread.id, i === 0 ? undefined : comment.id) : null}
              wide={wide}
              isNew={isNew?.(comment)}
              page={page}
              before={fork && <BranchSwitcher fork={fork} onShow={branch.show} />}
              onBranch={
                agents && comment.author.agent && comment.id !== branch.tip && !thread.resolved
                  ? () => {
                      branch.branchFrom(comment.id);
                      onBranch?.();
                    }
                  : null
              }
              latest={comment.author.agent && comment.id === branch.tip && !thread.resolved}
              branching={branch.from?.id === comment.id}
              onContinue={onContinue && runOfAnswer(thread, comment.id) ? () => onContinue(comment) : null}
              continued={(thread.continued ?? []).filter((c) => c.comment === comment.id)}
            />
            {i === 0 && between > 0 && (
              <li>
                {/* A click selects the card (it bubbles up to it): selected, a thread shows whole. */}
                <Button variant="ghost" size="xs" aria-expanded={false} className="ml-6 text-muted-foreground">
                  {between} earlier {between === 1 ? "reply" : "replies"}
                </Button>
              </li>
            )}
          </Fragment>
        );
      })}
      {runs.filter(atEnd).map((run) => {
        const at = askAt(run);
        if (at === -1) return null; // asked on another branch
        const more = atWork(run) || branch.path.slice(at + 1).some((comment) => !comment.author.agent);
        return (
          <li key={run.id}>
            <AgentRunStatus run={run} onAction={comments.run} atEnd={{ ask: more ? latestAsk(run, branch.path) : null }} />
          </li>
        );
      })}
    </ul>
  );
}

const COMPACT_FROM = 5; // comments on a branch from which, not selected, it shows only its ends

/** One comment: who and when, what it says, and how its asks of @agent are going. */
function CommentItem({
  comment,
  runs,
  steer = null,
  onRun,
  onDelete,
  wide = false,
  isNew = false,
  page,
  before,
  onBranch = null,
  latest = false,
  branching = false,
  onContinue = null,
  continued = [],
}: {
  comment: Comment;
  runs: AgentRun[]; // its asks of @agent (a retried one stays one)
  steer?: { run: AgentRun; taken: string | null } | null; // it reached an agent at work, instead of asking one of its own
  onRun: (run: string, action: RunAction) => void;
  onDelete: (() => void) | null;
  wide?: boolean; // the whole width to read in (the inbox): page-sized text
  isNew?: boolean; // came since the person last read the thread
  page?: string; // the page it's on, where that isn't the one open (relative links go from there)
  before?: React.ReactNode; // above it: which branch this is, where the thread branches here
  onBranch?: (() => void) | null; // ask again from here: a reply that starts a new branch after it
  latest?: boolean; // an agent's answer that ends the branch shown (a reply goes on from it)
  branching?: boolean; // the reply being written starts a branch from it
  onContinue?: (() => void) | null; // take the conversation from this answer to a new thread of its own
  continued?: Continuation[]; // threads that go on from it
}) {
  const now = useNow(60_000);
  const { author } = comment;
  // What a person attached shows small, under their words. In an agent's answer a picture is part of what it says.
  const { words, files } = author.agent ? { words: comment.body, files: [] } : splitAttachments(comment.body);
  return (
    <li
      className={cn(
        "group/comment grid grid-cols-[minmax(0,1fr)] gap-1",
        branching && "-mx-1.5 rounded-md px-1.5 py-1 ring-1 ring-primary/40",
      )}
      data-comment={comment.id}
    >
      {before}
      <div className="flex items-center gap-2 text-xs">
        {comment.schedule ? <TaskByline task={comment.schedule} /> : <Byline author={author} />}
        <time dateTime={comment.created} title={formatDateTime(comment.created)} className="text-muted-foreground">
          {timeAgo(comment.created, now)}
        </time>
        {isNew && (
          <Badge variant="secondary" className="h-4 gap-1 px-1.5 text-[0.625rem]">
            <span aria-hidden className="size-1.5 rounded-full bg-primary" /> New
          </Badge>
        )}
        {onDelete && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Delete comment"
            onClick={(event) => {
              event.stopPropagation();
              onDelete?.();
            }}
            className={cn(
              "size-6 text-muted-foreground md:opacity-0 md:group-hover/comment:opacity-100 md:focus-visible:opacity-100",
              "ml-auto",
            )}
          >
            <Trash2 />
          </Button>
        )}
      </div>
      {words && (
        <Clamped off={wide}>
          <RenderedMarkdown text={words} className={cn("comment-text pl-8", wide ? "text-[0.9375rem]" : "prose-sm")} page={page} />
        </Clamped>
      )}
      {files.length > 0 && (
        <div className="pt-1 pl-8">
          <AttachmentStrip files={files} />
        </div>
      )}
      {(onBranch || onContinue) && (
        // Under the answer, where one looks after reading it (and not crowding the line above).
        <div className="pl-8">
          <BranchMenu onBranch={onBranch} onContinue={onContinue} latest={latest} />
        </div>
      )}
      {continued.length > 0 && <ContinuedIn threads={continued} />}
      {steer && <SteerStatus run={steer.run} taken={steer.taken} />}
      {runs.map((run) => (
        <AgentRunStatus key={run.id} run={run} onAction={onRun} />
      ))}
    </li>
  );
}

/** What a suggestion changes (as in the page, only the words it changes): what goes, struck through, then what comes. */
export function SuggestedChange({ suggestion }: { suggestion: NonNullable<Thread["suggestion"]> }) {
  const { original, replacement } = suggestion;
  const { start, end } = sharedEdges(original, replacement);
  const goes = original.slice(start, original.length - end).trim();
  const comes = replacement.slice(start, replacement.length - end).trim();
  return (
    <div className="grid gap-1 rounded-md border bg-muted/40 p-2 text-xs">
      <span className="font-medium text-muted-foreground">
        {goes && comes ? "Suggested change" : goes ? "Suggests removing" : "Suggests adding"}
      </span>
      {goes && (
        <del className="line-clamp-3 whitespace-pre-wrap text-muted-foreground decoration-status-critical decoration-[1.5px]">{goes}</del>
      )}
      {comes && <ins className="line-clamp-6 rounded-sm bg-status-good/15 whitespace-pre-wrap no-underline">{comes}</ins>}
    </div>
  );
}

/** Accept or reject a suggestion; once decided, which it was. */
export function SuggestionActions({
  thread,
  outcome,
  canAccept,
  comments,
}: {
  thread: string;
  outcome: "accepted" | "rejected" | null;
  canAccept: boolean;
  comments: Comments;
}) {
  if (outcome)
    return (
      <Badge variant="secondary" className="gap-1 justify-self-start">
        {outcome === "accepted" ? <Check /> : <X />}
        {outcome === "accepted" ? "Accepted" : "Rejected"}
      </Badge>
    );
  const decide = (accept: boolean) => (event: React.MouseEvent) => {
    event.stopPropagation();
    comments.decide(thread, accept);
  };
  return (
    <div className="flex items-center justify-end gap-2">
      <Button variant="ghost" size="sm" onClick={decide(false)}>
        <X />
        Reject
      </Button>
      <Button size="sm" onClick={decide(true)} disabled={!canAccept}>
        <Check />
        Accept
      </Button>
    </div>
  );
}
