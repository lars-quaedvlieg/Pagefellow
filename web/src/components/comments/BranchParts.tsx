import { ChevronDown, ChevronLeft, ChevronRight, CornerDownRight, GitBranch, MessageSquareShare, X } from "lucide-react";
import type { Comment, Continuation, ThreadOrigin } from "@/api";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useNow } from "@/hooks/use-now";
import { timeAgo } from "@/lib/format";
import { excerpt } from "@/inbox/inbox";
import { urlOf, useNavigate } from "@/router";
import type { ShownFork } from "./use-branch";

/** Above a comment with alternatives: which of them shows, the others a click away, and a list of them all. */
export function BranchSwitcher({ fork, onShow }: { fork: ShownFork; onShow: (comment: string) => void }) {
  const now = useNow(60_000);
  const stop = (event: React.MouseEvent) => event.stopPropagation(); // not a click on the card it's in
  const go = (step: number) => (event: React.MouseEvent) => {
    stop(event);
    onShow(fork.siblings[fork.index + step].id);
  };
  const newest = fork.latest.indexOf(Math.max(...fork.latest));
  return (
    <div
      role="group"
      aria-label={`Branch ${fork.index + 1} of ${fork.siblings.length}`}
      className="flex items-center gap-0.5 text-xs text-muted-foreground"
    >
      <GitBranch className="mr-1 size-3.5" aria-hidden />
      <Button variant="ghost" size="icon-xs" aria-label="Previous branch" disabled={fork.index === 0} onClick={go(-1)}>
        <ChevronLeft />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="h-6 px-1.5 tabular-nums"
            aria-label="Choose a branch"
            title="Choose a branch"
            onClick={stop}
          >
            {fork.index + 1} / {fork.siblings.length}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-80 max-w-[calc(100vw-2rem)]" onClick={stop}>
          <DropdownMenuLabel>Branches from here</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={fork.siblings[fork.index].id} onValueChange={onShow}>
            {fork.siblings.map((sibling, i) => (
              <DropdownMenuRadioItem key={sibling.id} value={sibling.id} className="items-start">
                <span className="grid min-w-0 gap-0.5">
                  <span className="line-clamp-2">{excerpt(sibling.body, 120)}</span>
                  <span className="text-xs text-muted-foreground">
                    {sibling.author.name} · updated {timeAgo(new Date(fork.latest[i]), now)}
                    {i === newest && fork.siblings.length > 1 && " · the newest"}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button variant="ghost" size="icon-xs" aria-label="Next branch" disabled={fork.index === fork.siblings.length - 1} onClick={go(1)}>
        <ChevronRight />
      </Button>
      {fork.newer && (
        <span className="ml-1 flex items-center gap-1">
          <span aria-hidden className="size-1.5 rounded-full bg-primary" />
          Newer in another branch
        </span>
      )}
    </div>
  );
}

/**
 * On an agent's answer, labelled and always shown (as two icons they were easy to mix up): ask again
 * after it in this thread, a branch beside the replies after it; or take it to a new thread of its own.
 */
export function BranchMenu({
  onBranch,
  onContinue,
  latest,
}: {
  onBranch: (() => void) | null; // null: the latest answer of its branch (a reply goes on from it), or resolved
  onContinue: (() => void) | null; // null: a guest's, or an answer with no conversation to go on from
  latest: boolean; // the latest answer of the branch shown, in an open thread
}) {
  const stop = (event: React.MouseEvent) => event.stopPropagation(); // not a click on the card it's in
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          title="Branch from this answer: in this thread, or in a new one"
          className="-ml-1.5 h-6 gap-1 px-1.5 text-muted-foreground"
          onClick={stop}
        >
          <GitBranch />
          Branch
          <ChevronDown className="size-3" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72 max-w-[calc(100vw-2rem)]" onClick={stop}>
        {onBranch ? (
          <DropdownMenuItem className="items-start" onSelect={onBranch}>
            <GitBranch className="mt-0.5" />
            <Choice title="Branch here, in this thread" detail="Ask again after this answer. The replies after it stay, a click away." />
          </DropdownMenuItem>
        ) : (
          latest && (
            <p className="flex items-start gap-1.5 px-1.5 py-1 text-xs text-muted-foreground">
              <GitBranch className="mt-0.5 size-4 shrink-0" aria-hidden />
              This is the latest answer: a reply in this thread goes on from it.
            </p>
          )
        )}
        {onContinue && (
          <DropdownMenuItem className="items-start" onSelect={onContinue}>
            <MessageSquareShare className="mt-0.5" />
            <Choice title="Continue in a new thread" detail="A thread of its own, on this page or another, that starts from this answer." />
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Choice({ title, detail }: { title: string; detail: string }) {
  return (
    <span className="grid min-w-0 gap-0.5">
      <span>{title}</span>
      <span className="text-xs text-muted-foreground">{detail}</span>
    </span>
  );
}

/** Above the reply box when the reply starts a new branch: why (if they didn't choose it), from where, and a way back to the end. */
export function BranchFrom({ comment, why, onCancel }: { comment: Comment; why?: string; onCancel: (() => void) | null }) {
  return (
    <div role="status" className="flex items-center gap-1.5 rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground">
      <GitBranch className="size-3.5 shrink-0" aria-hidden />
      <span className="grid min-w-0 flex-1 gap-0.5">
        {why && <span>{why}</span>}
        <span className="truncate">
          A new branch after {comment.author.name}: “{excerpt(comment.body, 80)}”
        </span>
      </span>
      {onCancel && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Reply at the end instead"
          title="Reply at the end instead"
          onClick={(event) => {
            event.stopPropagation();
            onCancel();
          }}
        >
          <X />
        </Button>
      )}
    </div>
  );
}

/** A link to a thread: opens its page with the thread selected and its text shown. */
export function ThreadLink({ page, thread, children }: { page: string; thread: string; children: React.ReactNode }) {
  const navigate = useNavigate();
  return (
    <a
      href={`${urlOf(page)}#thread-${thread}`}
      onClick={(event) => {
        event.stopPropagation(); // not a click on the card it's in
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(page, { thread });
      }}
      className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
    >
      {children}
    </a>
  );
}

/** At the top of a thread that goes on from an answer in another: which, and a link to it. */
export function OriginLine({ origin }: { origin: ThreadOrigin }) {
  return (
    <ThreadLink page={origin.page} thread={origin.thread}>
      <CornerDownRight className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">
        Continues from an answer on {origin.title ?? origin.page}
        {origin.said ? `: “${excerpt(origin.said, 80)}”` : ""}
      </span>
    </ThreadLink>
  );
}

/** Under an answer: the threads that go on from it. */
export function ContinuedIn({ threads }: { threads: Continuation[] }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-0.5 pl-8">
      {threads.map((t) => (
        <ThreadLink key={t.thread} page={t.page} thread={t.thread}>
          <MessageSquareShare className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            Continued in a thread on {t.title}: “{excerpt(t.said, 80)}”
          </span>
        </ThreadLink>
      ))}
    </div>
  );
}

/** Above a new thread being written that goes on from an answer: which, and a way to drop it. */
export function ContinuesFrom({ origin, here, onCancel }: { origin: ThreadOrigin; here: boolean; onCancel: () => void }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1 rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground">
      <div className="flex items-center gap-1.5">
        <MessageSquareShare className="size-3.5 shrink-0" aria-hidden />
        <span className="line-clamp-2 min-w-0 flex-1">
          Continues from the answer{here ? "" : ` on ${origin.title ?? origin.page}`}: “{excerpt(origin.said ?? "", 80)}”
        </span>
        <Button variant="ghost" size="icon-xs" aria-label="Don't continue from it" title="Don't continue from it" onClick={onCancel}>
          <X />
        </Button>
      </div>
      <p>Its own conversation, from that answer. Select text in this page or another to put it there.</p>
    </div>
  );
}
