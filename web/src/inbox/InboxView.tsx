import { ArrowDown, ArrowLeft, Check, ExternalLink, GitBranch, Inbox, MailOpen, MessagesSquare, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import type { Comment, InboxThread, Thread } from "@/api";
import { mayAsk, useAgentSettings } from "@/agents/asking";
import { OriginLine } from "@/components/comments/BranchParts";
import { continueFrom, originOf } from "@/components/comments/continuing";
import { ReplyBox } from "@/components/comments/ReplyBox";
import { SuggestedChange, SuggestionActions, ThreadComments } from "@/components/comments/ThreadCard";
import { useBranch } from "@/components/comments/use-branch";
import { PageIcon } from "@/components/PageIcon";
import { RenderedMarkdown } from "@/components/RenderedMarkdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useComments } from "@/hooks/use-comments";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { useMe } from "@/me";
import { PageLink, useNavigate } from "@/router";
import { canMarkUnread, INBOX, isMine, keyOf, type Opened, samePage, seenUpTo } from "./inbox";
import { InboxList } from "./InboxList";
import { setRead, useInbox, useReading } from "./store";
import { NeedsYouDot } from "./NeedsYouDot";
import { useAtEnd } from "./use-at-end";

const NO_THREAD: Thread = { id: "", anchor: null, resolved: false, comments: [], runs: [], continued: [] }; // until it has loaded

// A thread was opened from the list in this tab: its Back goes back to the list (else, opened from
// a link, Back opens the list in its place).
let fromList = false;

/**
 * The inbox: the threads of every page in one place. Beside each other where there's room (the
 * list, and the thread open at a readable width); on a phone, the list, and a thread fills the
 * screen when opened.
 */
export function InboxView({ open }: { open: Opened }) {
  const phone = useIsMobile();
  const items = useInbox();
  const item = open ? items?.find((i) => i.thread.id === open.thread && samePage(i.page, open.page)) : undefined;
  const key = open ? keyOf(item?.page ?? open.page, open.thread) : null;
  const list = <InboxList open={key} onOpen={() => (fromList = true)} />;
  const thread = open && <ThreadPane key={key} open={open} item={item} phone={phone} />;
  if (phone)
    return (
      <>
        {!open && <Bar title="Inbox" />}
        {thread || list}
      </>
    );
  return (
    <>
      <Bar title="Inbox" />
      <div className="flex h-[calc(100svh-3rem)]">
        <nav aria-label="Threads" className="w-80 shrink-0 overflow-y-auto border-r lg:w-96">
          {list}
        </nav>
        <div className="min-w-0 flex-1">
          {thread || (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground">
              <MessagesSquare className="size-8" aria-hidden />
              Choose a thread to read it here, at full width.
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function Bar({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70">
      <span className="relative">
        <SidebarTrigger className="-ml-1" />
        <NeedsYouDot />
      </span>
      <Separator orientation="vertical" className="mr-1 data-vertical:h-4 data-vertical:self-center" />
      <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
        <Inbox className="size-4 shrink-0" aria-hidden />
        <span className="truncate">{title}</span>
      </h1>
      {children}
    </header>
  );
}

/** One thread, at a width to read: its page, the text it's on, every comment, and a box to reply. */
function ThreadPane({ open, item, phone }: { open: { page: string; thread: string }; item: InboxThread | undefined; phone: boolean }) {
  const navigate = useNavigate();
  const me = useMe();
  const page = item?.page ?? open.page;
  const comments = useComments(page);
  const thread: Thread | undefined = comments.threads.find((t) => t.id === open.thread) ?? item?.thread;
  const branch = useBranch(thread ?? NO_THREAD, !!useAgentSettings(me.agents)?.steers); // the inbox is the person's
  // What was new when it opened stays marked while it's open (reading it marks it read at once).
  const [since, setSince] = useState<number | null>(item ? seenUpTo(item) : null);
  if (since === null && item) setSince(seenUpTo(item)); // the inbox came after it opened: as it's drawn, not a render later
  useReading(since === null ? null : page, thread);
  const isNew = (comment: Comment) => since !== null && !isMine(comment) && Date.parse(comment.created) > since;
  // What they wrote here themselves, they wrote having seen what's above it.
  const sinceMine = branch.path.slice(branch.path.map(isMine).lastIndexOf(true) + 1);
  const pane = useRef<HTMLDivElement>(null);
  const end = useAtEnd(
    pane,
    phone,
    sinceMine.filter(isNew).map((comment) => comment.id),
  );
  // The branch shown stays the one the person chose, so something new may be in another: the newest there
  // they haven't had on the screen while the thread is open.
  const [viewed, setViewed] = useState<ReadonlySet<string>>(new Set());
  const unviewed = branch.path.filter((comment) => !viewed.has(comment.id));
  if (unviewed.length) setViewed(new Set([...viewed, ...unviewed.map((comment) => comment.id)]));
  const elsewhere =
    thread?.comments.filter((comment) => isNew(comment) && !viewed.has(comment.id) && !branch.path.includes(comment)).at(-1) ?? null;
  const toElsewhere = () => {
    if (!elsewhere) return;
    branch.show(elsewhere.id);
    requestAnimationFrame(end.toEnd); // drawn: from its first new comment
  };

  const back = () => (fromList ? window.history.back() : navigate(INBOX));
  const markUnread = () => {
    setRead(page, open.thread, null);
    back();
  };
  const title = item?.title ?? page;
  const header = (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <PageLink to={page} className="flex min-w-0 items-center gap-1.5 text-sm font-medium hover:underline">
        <PageIcon icon={item?.icon} />
        <span className="truncate">{title}</span>
      </PageLink>
      <div className="ml-auto flex items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate(page, { thread: open.thread })}
          title="The page, with this thread on its text"
        >
          <ExternalLink /> In the page
        </Button>
        {thread && !thread.suggestion && (
          <Button variant="ghost" size="sm" onClick={() => comments.resolve(thread.id, !thread.resolved)}>
            {thread.resolved ? <RotateCcw /> : <Check />}
            {thread.resolved ? "Reopen" : "Resolve"}
          </Button>
        )}
        {thread && canMarkUnread(thread) && (
          <Button variant="ghost" size="icon-sm" onClick={markUnread} aria-label="Mark unread" title="Mark unread">
            <MailOpen />
          </Button>
        )}
      </div>
    </div>
  );

  return (
    <article aria-label={`Thread on ${title}`} className="min-w-0 md:flex md:h-full md:flex-col">
      {phone && (
        <Bar title={title}>
          <Button variant="ghost" size="sm" onClick={back} className="ml-auto">
            <ArrowLeft /> Inbox
          </Button>
        </Bar>
      )}
      <div ref={pane} className="md:min-h-0 md:flex-1 md:overflow-y-auto">
        {/* One column that never grows past the screen: wide math or code scrolls in its own box. */}
        <div className="mx-auto grid max-w-2xl grid-cols-[minmax(0,1fr)] gap-5 px-4 py-5 sm:px-8 md:py-8">
          {header}
          {!thread ? (
            comments.threads.length === 0 && !item ? (
              <div className="grid gap-2" aria-label="Loading">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4 w-full" />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">This thread isn't there anymore: it was deleted.</p>
            )
          ) : (
            <>
              {thread.origin && <OriginLine origin={thread.origin} />}
              {thread.suggestion ? (
                <SuggestedChange suggestion={thread.suggestion} />
              ) : thread.anchor ? (
                <blockquote aria-label="The text it's on" className="border-l-2 border-amber-400 pl-3 text-muted-foreground">
                  {/* As the page shows it: math, emphasis, links. */}
                  <RenderedMarkdown text={thread.anchor.quote} page={page} className="prose-sm" />
                </blockquote>
              ) : (
                <p className="text-xs text-muted-foreground">On the whole page</p>
              )}
              <ThreadComments
                thread={thread}
                branch={branch}
                comments={comments}
                canDelete
                onContinue={(answer) => {
                  continueFrom(originOf(page, title, thread, answer));
                  navigate(page); // its page, where the new thread waits to be written
                }}
                wide
                isNew={isNew}
                page={page}
              />
              {thread.suggestion && (
                <SuggestionActions thread={thread.id} outcome={thread.suggestion.outcome ?? null} canAccept comments={comments} />
              )}
              {thread.resolved && !thread.suggestion && (
                <Badge variant="secondary" className="gap-1 justify-self-start">
                  <Check /> Resolved
                </Badge>
              )}
            </>
          )}
        </div>
      </div>
      {thread && !thread.resolved && (
        <div className={cn("border-t bg-background", phone ? "sticky bottom-0" : "relative")} data-docked={phone ? "bottom" : undefined}>
          {end.newBelow && (
            <Button
              variant="secondary"
              size="sm"
              onClick={end.toNew}
              className="absolute bottom-full left-1/2 mb-3 -translate-x-1/2 rounded-full border-border shadow-md"
            >
              <ArrowDown /> New below
            </Button>
          )}
          <div className="mx-auto max-w-2xl px-4 py-3 sm:px-8">
            {elsewhere && (
              <button
                type="button"
                onClick={toElsewhere}
                className="mb-2 flex w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-xs text-muted-foreground hover:text-foreground"
              >
                <GitBranch className="size-3.5 shrink-0" aria-hidden />
                <span className="shrink-0 font-medium text-foreground">New in another branch</span>
                <span className="min-w-0 truncate">
                  · {elsewhere.author.name}: {elsewhere.body}
                </span>
              </button>
            )}
            <ReplyBox thread={thread} branch={branch} comments={comments} canAsk={mayAsk(me, null)} onSent={end.toEnd} />
          </div>
        </div>
      )}
    </article>
  );
}
