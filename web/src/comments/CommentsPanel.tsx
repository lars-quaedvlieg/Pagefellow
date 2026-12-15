import { ChevronsDownUp, ChevronsUpDown, MessageSquarePlus, X } from "lucide-react";
import { useState } from "react";
import type { Comment, Thread } from "@/api";
import { Button } from "@/components/ui/button";
import type { Anchor } from "@/editor/anchors";
import type { Comments } from "@/comments/use-comments";
import { ContinuesFrom } from "./BranchParts";
import { CommentBox } from "./CommentBox";
import { continueFrom, useContinuing } from "./continuing";
import { isFolded, setFolded, useFolds } from "./folded";
import { ThreadCard } from "./ThreadCard";

/** A new thread being written: on a passage, or on the whole page (anchor null). */
export type Draft = { anchor: Anchor | null };

interface Props {
  page: string; // its path (threads are folded per page)
  comments: Comments;
  positions: ReadonlyMap<string, number | null>; // where each thread's text is in the page now (null: gone)
  active: string | null;
  onActivate: (thread: string | null) => void;
  draft: Draft | null;
  onDraft: (draft: Draft | null) => void;
  onClose?: () => void; // a close button (a sheet has its own)
  onContinue?: (thread: Thread, answer: Comment) => void; // "Continue in a new thread" from an answer
  canComment: boolean; // start threads and reply (a guest: where a share allows it)
  canAsk: boolean; // ask @agent in a comment (a guest: where a share allows it)
  canSteer?: boolean; // a reply asking @agent may reach an agent at work (a guest: where their asks run without an OK)
  canResolve: boolean; // resolve threads (a guest: the ones they started, where a share allows it)
}

/** The comments beside a page: a new thread being written, then the threads in the order of the text. */
export function CommentsPanel({
  page,
  comments,
  positions,
  active,
  onActivate,
  draft,
  onDraft,
  onClose,
  onContinue,
  canComment,
  canAsk,
  canSteer = true,
  canResolve,
}: Props) {
  const [showResolved, setShowResolved] = useState(false);
  const folds = useFolds();
  const continuing = useContinuing(); // a new thread being written goes on from that answer
  const resolved = comments.threads.filter((t) => t.resolved).length;
  // On the whole page first, then by where their text is; threads whose text is gone last.
  const where = (id: string, anchored: boolean) => (anchored ? (positions.get(id) ?? Infinity) : -1);
  const threads = comments.threads
    .filter((t) => showResolved || !t.resolved)
    .sort((a, b) => where(a.id, a.anchor !== null) - where(b.id, b.anchor !== null));
  const anyOpen = threads.some((t) => !isFolded(folds, page, t));
  // Folded, a thread isn't the one selected: selecting it again (its text clicked) unfolds it.
  const fold = (these: Thread[], folded: boolean) => {
    setFolded(page, these, folded);
    if (folded && these.some((t) => t.id === active)) onActivate(null);
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex items-center gap-1">
        <h2 className="mr-auto text-sm font-semibold">Comments</h2>
        {threads.length > 1 && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={anyOpen ? "Collapse all" : "Expand all"}
            title={anyOpen ? "Collapse all" : "Expand all"}
            onClick={() => fold(threads, anyOpen)}
            className="text-muted-foreground"
          >
            {anyOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
          </Button>
        )}
        {canComment && (
          <Button variant="ghost" size="sm" onClick={() => onDraft({ anchor: null })} className="text-muted-foreground">
            <MessageSquarePlus /> On the page
          </Button>
        )}
        {onClose && (
          <Button variant="ghost" size="icon-sm" aria-label="Close comments" onClick={onClose}>
            <X />
          </Button>
        )}
      </div>

      {draft && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2 rounded-lg border bg-card p-3">
          {continuing && <ContinuesFrom origin={continuing} here={continuing.page === page} onCancel={() => continueFrom(null)} />}
          {draft.anchor ? (
            <blockquote className="line-clamp-3 border-l-2 border-amber-400 pl-2 text-xs text-muted-foreground">
              {draft.anchor.quote}
            </blockquote>
          ) : (
            <p className="text-xs text-muted-foreground">On the whole page</p>
          )}
          <CommentBox
            label="Comment"
            submitLabel="Comment"
            canAsk={canAsk}
            autoFocus
            thread={continuing?.model && continuing.effort ? { model: continuing.model, effort: continuing.effort } : null}
            onCancel={() => {
              onDraft(null);
              continueFrom(null);
            }}
            onSubmit={async (body, agent) => {
              const thread = await comments.start(body, draft.anchor, agent, continuing);
              if (!thread) return false;
              continueFrom(null);
              onDraft(null);
              onActivate(thread.id);
              return true;
            }}
          />
        </div>
      )}

      {threads.map((thread) => (
        <ThreadCard
          key={thread.id}
          thread={thread}
          gone={thread.anchor !== null && positions.get(thread.id) === null}
          active={thread.id === active}
          folded={isFolded(folds, page, thread)}
          onFold={(folded) => fold([thread], folded)}
          onSelect={() => onActivate(thread.id)}
          onContinue={onContinue && ((answer) => onContinue(thread, answer))}
          comments={comments}
          canReply={canComment}
          canAsk={canAsk}
          canSteer={canSteer}
          canResolve={canResolve}
        />
      ))}

      {!draft && threads.length === 0 && (
        <p className="py-6 text-center text-sm text-muted-foreground">
          No {resolved ? "open " : ""}comments. Select text in the page and choose Comment.
        </p>
      )}
      {resolved > 0 && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setShowResolved((show) => !show)}
          className="justify-self-start text-muted-foreground"
        >
          {showResolved ? "Hide" : "Show"} resolved ({resolved})
        </Button>
      )}
    </div>
  );
}
